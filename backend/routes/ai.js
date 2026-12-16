'use strict';

// Rotas do AI Copilot V1 (read-only) + estrutura IA app/plataforma.
//   GET  /ai/capabilities            — estado seguro + estrutura {chat,voz,gate_motivo,quotas}
//   POST /ai/chat                    — assistente tool-mediated, autenticado, tenant/escopo do servidor
//   POST /ai/voice/session           — abre sessão de voz (gate fechado = 403 ia_indisponivel)
//   POST /ai/voice/session/:id/end   — encerra a sessão (idempotente)
//   GET  /ai/admin/controle          — super-admin: config + consumo do mês
//   PUT  /ai/admin/controle          — super-admin: edita gates/teto/quotas/preços
//   POST /ai/admin/controle/reservas/:id/reconciliar — super-admin: reconcilia reserva incerta
//
// Gates em services/ai/estruturaConfig.js: padrão tudo fechado (kill-switch,
// teto mensal 0, voz desligada). Nunca expõe API key, prompt interno, teto,
// allowlist ou token de provedor. Sem escrita de negócio, sem chamada externa.

const express = require('express');
const { z } = require('zod');
const router = express.Router();

const supabase = require('../config/supabase');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { ensureEffective } = require('../middlewares/requirePermission');
const { resolverEscopoOperacional } = require('../services/operationalScopeService');

const { LIMITS, resolveMode, isEnabled, providerAvailable } = require('../services/ai/config');
const { avaliarGateIA, resumoEstruturaIA } = require('../services/ai/estruturaConfig');
const custo = require('../services/ai/custoControle');
const registry = require('../services/ai/toolRegistry');
const { registerAllTools } = require('../services/ai/tools');
const { runChat } = require('../services/ai/chatOrchestrator');

registerAllTools(); // idempotente

// Todas as rotas exigem sessão válida + tenant. Sem chat anônimo (§10).
// verificarPlano: POST /chat consome operação/custo — conta suspensa ou
// pré-ativação não usa; GET /capabilities e super-admin passam.
router.use(verifyToken, verificarEmpresa, verificarPlano);

// Contexto de autoridade do servidor (tenant/user/permissões/escopo do servidor,
// NUNCA do cliente/modelo).
async function buildCtx(req) {
  const eff = await ensureEffective(req).catch(() => ({ permissions: {}, entitlements: {} }));
  let operationalScope = null;
  try { operationalScope = await resolverEscopoOperacional(req, { empresaId: req.empresa_id }); } catch { operationalScope = null; }
  return {
    supabase,
    empresaId: req.empresa_id,
    user: req.user,
    isSuperAdmin: req.user?.is_super_admin === true,
    effectivePermissions: eff?.permissions || {},
    // Segunda barreira das tools (ex.: operation_campaign): entitlement do
    // plano resolvido no servidor, independente da permissão do usuário.
    hasEntitlement: (codigo) => eff?.entitlements?.[codigo] === true,
    operationalScope,
    correlationId: req.correlation?.correlation_id || null,
  };
}

function toolsAutorizadas(ctx) {
  return registry.listTools()
    .filter((t) => registry.hasPermission(ctx, t.requiredPermission) && registry.hasEntitlement(ctx, t.requiredEntitlement))
    .map((t) => ({ name: t.name, description: t.description }));
}

function gateDaRequisicao(req, superficie, cfg) {
  return avaliarGateIA({
    empresaId: req.empresa_id ?? null,
    superficie,
    isSuperAdmin: req.user?.is_super_admin === true,
    cfg,
  });
}

// Gate + controle de custos: config efetiva (painel > env) e, com o gate
// aberto, exigência de controle disponível e preços configurados para
// provedor pago. Sem isso, fecha (fail-closed) antes de qualquer gasto.
async function gateComCusto(req, superficie) {
  const { cfg, controleDisponivel } = await custo.carregarConfigEfetiva(supabase);
  const gate = gateDaRequisicao(req, superficie, cfg);
  if (!gate.permitido) return { gate, cfg };
  const mode = resolveMode();
  if (!controleDisponivel) {
    return { gate: { ...gate, permitido: false, codigo: custo.CODIGOS.CONTROLE_INDISPONIVEL, motivo: custo.MENSAGENS[custo.CODIGOS.CONTROLE_INDISPONIVEL] }, cfg };
  }
  if (superficie === 'voz' && !custo.precosVozConfigurados(cfg)) {
    return { gate: { ...gate, permitido: false, codigo: custo.CODIGOS.PRECOS, motivo: custo.MENSAGENS[custo.CODIGOS.PRECOS] }, cfg };
  }
  if (superficie === 'chat' && mode === 'openai' && !custo.precosChatConfigurados(cfg)) {
    return { gate: { ...gate, permitido: false, codigo: custo.CODIGOS.PRECOS, motivo: custo.MENSAGENS[custo.CODIGOS.PRECOS] }, cfg };
  }
  return { gate, cfg };
}

function responderCustoNegado(res, codigo) {
  const quota = codigo.startsWith('quota_');
  return res.status(quota ? 429 : 403).json({
    codigo,
    message: custo.MENSAGENS[codigo] || 'O limite de uso do assistente foi atingido.',
  });
}

function responderGateFechado(res, gate) {
  return res.status(403).json({
    codigo: 'ia_indisponivel',
    gate_codigo: gate.codigo,
    message: gate.motivo || 'O assistente está indisponível no momento.',
  });
}

// GET /ai/capabilities
router.get('/capabilities', async (req, res) => {
  const mode = resolveMode();
  const { cfg, controleDisponivel } = await custo.carregarConfigEfetiva(supabase);
  const estrutura = resumoEstruturaIA({
    empresaId: req.empresa_id ?? null,
    isSuperAdmin: req.user?.is_super_admin === true,
    cfg,
  });
  if (!controleDisponivel && estrutura.chat.permitido) {
    estrutura.chat = { permitido: false, codigo: custo.CODIGOS.CONTROLE_INDISPONIVEL, motivo: custo.MENSAGENS[custo.CODIGOS.CONTROLE_INDISPONIVEL] };
    estrutura.gate_motivo = estrutura.chat.motivo;
  }
  // enabled só é verdadeiro com provider configurado E gate de custo/piloto
  // aberto; o contrato de campos não muda, o estado fica verdadeiro.
  const enabled = isEnabled(mode) && estrutura.chat.permitido;
  const base = {
    enabled,
    provider_available: providerAvailable(mode),
    read_only: true,
    max_tool_steps: LIMITS.MAX_TOOL_STEPS,
    max_message_chars: LIMITS.MAX_MESSAGE_CHARS,
    capabilities: [],
    estrutura,
  };
  if (!enabled) return res.json(base); // não resolve permissões quando inerte
  try {
    const ctx = await buildCtx(req);
    return res.json({ ...base, capabilities: toolsAutorizadas(ctx) });
  } catch {
    return res.json(base);
  }
});

const chatSchema = z.object({
  message: z.string().min(1, 'Mensagem vazia.').max(LIMITS.MAX_MESSAGE_CHARS),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(LIMITS.MAX_MESSAGE_CHARS),
  })).max(LIMITS.MAX_HISTORY_MESSAGES).optional(),
  context_id: z.string().max(120).optional().nullable(),
}).strict();

// POST /ai/chat
router.post('/chat', async (req, res) => {
  const parsed = chatSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const primeiro = parsed.error?.issues?.[0];
    return res.status(400).json({ message: primeiro?.message || 'Requisição inválida.' });
  }
  // Kill-switch/teto/piloto antes de qualquer custo: gate fechado não chama
  // o orquestrador nem o provedor.
  const { gate, cfg } = await gateComCusto(req, 'chat');
  if (!gate.permitido) return responderGateFechado(res, gate);
  // Quota diária de mensagens: reserva persistente e atômica (ledger).
  const reservaMensagem = await custo.reservar(supabase, {
    empresaId: req.empresa_id ?? null, usuarioId: req.user?.id ?? null,
    superficie: 'chat', tipo: 'chat_mensagem', custoEstimadoUsd: 0,
    expiraMinutos: 10, correlationId: req.correlation?.correlation_id || null, cfg,
  });
  if (!reservaMensagem.ok) return responderCustoNegado(res, reservaMensagem.codigo);
  try {
    const ctx = await buildCtx(req);
    ctx.maxTokensSaida = cfg.maxTokensSaida;
    ctx.usageGuard = custo.criarGuardaUso({
      supabase, cfg, empresaId: req.empresa_id ?? null, usuarioId: req.user?.id ?? null,
      correlationId: req.correlation?.correlation_id || null,
      pago: resolveMode() === 'openai',
      modelo: process.env.OPENAI_MODEL || null,
    });
    const result = await runChat({ message: parsed.data.message, history: parsed.data.history || [] }, ctx);
    const fimMensagem = await custo.finalizarComRetry(supabase, reservaMensagem.reserva_id, { custoFinalUsd: 0 });
    if (!fimMensagem.ok) {
      await custo.marcarIncerta(supabase, reservaMensagem.reserva_id, 'finalizacao_mensagem_falhou');
    }
    return res.json(result);
  } catch (err) {
    // Erro inesperado pode ter ocorrido após chamada ao provedor: não liberar
    // presumindo custo zero; a reserva fica incerta até reconciliar.
    await custo.marcarIncerta(supabase, reservaMensagem.reserva_id, 'erro_rota_chat').catch(() => {});
    console.error('[ai/chat] falha', { correlation_id: req.correlation?.correlation_id, status: 500 });
    return res.status(500).json({ message: 'Não foi possível processar sua solicitação agora.' });
  }
});

const voiceSessionSchema = z.object({
  // Consentimento explícito do primeiro uso: sem ele, a voz não liga.
  consentimento: z.boolean().optional(),
  consentimento_versao: z.string().max(40).optional().nullable(),
  superficie_origem: z.enum(['app', 'plataforma']).optional(),
}).strict();

// POST /ai/voice/session — contrato de sessão de voz (app/plataforma).
// Gate fechado (padrão): 403 ia_indisponivel + motivo pt-BR, sem custo.
// Gate aberto: valida consentimento e devolve o contrato da sessão.
// NENHUM token de provedor e NENHUMA chamada externa nesta etapa; o token
// curto escopado entra quando a VPS/provedor forem aprovados e ligados.
router.post('/voice/session', async (req, res) => {
  const { gate, cfg } = await gateComCusto(req, 'voz');
  if (!gate.permitido) return responderGateFechado(res, gate);

  const parsed = voiceSessionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ codigo: 'requisicao_invalida', message: 'Requisição inválida.' });
  }
  if (parsed.data.consentimento !== true) {
    return res.status(400).json({
      codigo: 'consentimento_necessario',
      message: 'Para conversar por voz, é preciso aceitar que a conversa seja transcrita para ajudar e registrar o atendimento. Você pode encerrar quando quiser.',
    });
  }

  // Reserva persistente: sessões/dia, minutos/mês e teto mensal em USD
  // (pior caso = duração máxima × preço/minuto) numa única operação atômica.
  const minutos = gate.quotas.voz_duracao_max_minutos;
  const reserva = await custo.reservar(supabase, {
    empresaId: req.empresa_id ?? null, usuarioId: req.user?.id ?? null,
    superficie: 'voz', tipo: 'voz_sessao',
    custoEstimadoUsd: minutos * (cfg.precos.vozUsdMinuto || 0),
    vozMinutos: minutos, expiraMinutos: minutos + 5,
    correlationId: req.correlation?.correlation_id || null, cfg,
  });
  if (!reserva.ok) return responderCustoNegado(res, reserva.codigo);
  await custo.registrarComponentes(supabase, reserva.reserva_id, 'componentes_estimados',
    custo.custoVozComponentesUsd(cfg, minutos));

  return res.status(201).json({
    session_id: reserva.reserva_id,
    expira_em: new Date(Date.now() + minutos * 60 * 1000).toISOString(),
    ws_url: cfg.vozWsUrl,
    heartbeat_segundos: 15,
    quotas: {
      voz_minutos_mes: gate.quotas.voz_minutos_mes,
      voz_sessoes_dia: gate.quotas.voz_sessoes_dia,
      duracao_max_minutos: minutos,
    },
  });
});

const voiceEndSchema = z.object({
  motivo: z.enum(['usuario', 'timeout', 'erro', 'concluido']).optional(),
}).strict();

// POST /ai/voice/session/:id/end — idempotente; encerrar nunca é barrado
// pelo gate (kill-switch não pode prender uma sessão aberta). Minutos reais
// e custo proporcional substituem a reserva no ledger.
router.post('/voice/session/:id/end', async (req, res) => {
  const parsed = voiceEndSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ codigo: 'requisicao_invalida', message: 'Requisição inválida.' });
  }
  const { data: sessao } = await supabase
    .from('ai_usage_reservations')
    .select('id, empresa_id, tipo, status, criada_em, finalizada_em, voz_minutos_reservados')
    .eq('id', req.params.id).maybeSingle();
  if (!sessao || sessao.tipo !== 'voz_sessao') {
    // Idempotente também para sessão desconhecida/expirada (contrato anterior).
    return res.json({ session_id: req.params.id, encerrada: true, ja_encerrada: true, encerrada_em: null });
  }
  if (req.empresa_id != null && String(sessao.empresa_id) !== String(req.empresa_id)) {
    return res.status(404).json({ codigo: 'sessao_nao_encontrada', message: 'Sessão de voz não encontrada.' });
  }
  if (sessao.status === 'incerta') {
    return res.json({ session_id: req.params.id, encerrada: true, ja_encerrada: true, reserva_incerta: true, encerrada_em: sessao.finalizada_em || null });
  }
  if (sessao.status !== 'reservada') {
    return res.json({ session_id: req.params.id, encerrada: true, ja_encerrada: true, encerrada_em: sessao.finalizada_em || null });
  }
  const { cfg } = await custo.carregarConfigEfetiva(supabase);
  const minutosReais = Math.min(
    Number(sessao.voz_minutos_reservados) || 0,
    Math.max(0, (Date.now() - new Date(sessao.criada_em).getTime()) / 60000),
  );
  const fim = await custo.finalizarComRetry(supabase, sessao.id, {
    custoFinalUsd: minutosReais * (cfg.precos.vozUsdMinuto || 0),
    vozMinutosReais: Math.round(minutosReais * 100) / 100,
    detalhe: parsed.data.motivo || 'usuario',
  });
  if (!fim.ok) {
    const marcada = await custo.marcarIncerta(supabase, sessao.id, 'finalizacao_voz_falhou');
    if (!marcada.ok) {
      // Nem finalizou nem marcou: não afirma encerramento; a reserva segue
      // comprometendo teto/minutos como reservada (migration 115).
      return res.status(503).json({
        session_id: req.params.id, encerrada: false, reserva_incerta: true,
        codigo: 'finalizacao_voz_falhou',
        message: 'Não foi possível registrar o fim da sessão de voz. O custo reservado segue contabilizado até reconciliação.',
      });
    }
    return res.json({
      session_id: req.params.id, encerrada: true, ja_encerrada: false,
      reserva_incerta: true, encerrada_em: new Date().toISOString(),
    });
  }
  await custo.registrarComponentes(supabase, sessao.id, 'componentes_finais',
    custo.custoVozComponentesUsd(cfg, minutosReais));
  return res.json({
    session_id: req.params.id,
    encerrada: true,
    ja_encerrada: fim.ja_finalizada === true,
    encerrada_em: fim.finalizada_em || new Date().toISOString(),
  });
});

// ---------- Painel super-admin: controle de custos/quotas da IA ----------

function exigirSuperAdmin(req, res) {
  if (req.user?.is_super_admin === true) return true;
  res.status(403).json({ codigo: 'somente_super_admin', message: 'Controle de IA é exclusivo do super-admin.' });
  return false;
}

function inicioMesSaoPaulo() {
  const agora = new Date();
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(agora);
  return `${partes}-01T03:00:00.000Z`; // meia-noite SP ≈ 03:00 UTC
}

async function resumoControleIA() {
  const { cfg, fonte, controleDisponivel, linha } = await custo.carregarConfigEfetiva(supabase);
  const base = {
    disponivel: controleDisponivel,
    fonte,
    aviso: controleDisponivel ? null : 'Controle de custos indisponível: aplique a migration 113 no Supabase. A IA permanece fechada.',
    config: {
      habilitada: cfg.habilitada, teto_mensal_usd: cfg.tetoMensalUsd,
      teto_mensal_empresa_usd: cfg.tetoMensalEmpresaUsd || 0,
      voz_custo_zero_confirmado: cfg.vozCustoZeroConfirmado === true,
      voz_habilitada: cfg.vozHabilitada, voz_ws_url: cfg.vozWsUrl,
      empresas_piloto: cfg.empresasPiloto, quotas: cfg.quotas,
      precos: {
        entrada_usd_1m: cfg.precos.entradaUsd1m, saida_usd_1m: cfg.precos.saidaUsd1m,
        voz_usd_minuto: cfg.precos.vozUsdMinuto,
        voz_legado_usd_minuto: cfg.precos.vozLegadoUsdMinuto || 0,
        voz_componentes: cfg.precos.vozComponentes || { modelo: 0, stt: 0, tts: 0, telefonia: 0, infraestrutura: 0 },
      },
      max_tokens_saida: cfg.maxTokensSaida,
      atualizado_em: linha?.atualizado_em || null,
    },
    mes: null, por_empresa: [], recentes: [], reconciliar: [],
  };
  if (!controleDisponivel) return base;
  const colunasBase = 'id, empresa_id, superficie, tipo, status, custo_estimado_usd, custo_final_usd, tokens_entrada, tokens_saida, modelo, voz_minutos_reservados, voz_minutos_reais, criada_em, expira_em, finalizada_em';
  let consulta = await supabase
    .from('ai_usage_reservations')
    .select(`${colunasBase}, componentes_estimados, componentes_finais`)
    .gte('criada_em', inicioMesSaoPaulo())
    .order('criada_em', { ascending: false })
    .limit(5000);
  if (consulta.error) {
    // Antes da migration 115 as colunas de componentes não existem.
    consulta = await supabase
      .from('ai_usage_reservations')
      .select(colunasBase)
      .gte('criada_em', inicioMesSaoPaulo())
      .order('criada_em', { ascending: false })
      .limit(5000);
  }
  const linhas = consulta.data;
  const { mes, porEmpresa } = custo.resumirLinhasIA(linhas || [], { tetoMensalUsd: cfg.tetoMensalUsd });
  const ids = porEmpresa.map((a) => a.empresa_id).filter(Boolean);
  const nomes = {};
  if (ids.length) {
    const { data: empresas } = await supabase.from('empresas').select('id, nome').in('id', ids);
    for (const e of empresas || []) nomes[e.id] = e.nome;
  }
  base.mes = mes;
  base.por_empresa = porEmpresa
    .map((a) => ({ ...a, empresa_nome: a.empresa_id ? (nomes[a.empresa_id] || a.empresa_id) : 'Plataforma (super-admin)' }))
    .sort((a, b) => (b.consumido_usd + b.reservado_usd + b.incerto_usd) - (a.consumido_usd + a.reservado_usd + a.incerto_usd));
  // Reservas a reconciliar: incertas e reservadas expiradas, de qualquer mês.
  const { data: pendentes } = await supabase
    .from('ai_usage_reservations')
    .select('id, empresa_id, superficie, tipo, status, custo_estimado_usd, detalhe, criada_em, expira_em')
    .in('status', ['incerta', 'reservada'])
    .order('criada_em', { ascending: true })
    .limit(200);
  const idsPendentes = [...new Set((pendentes || []).map((l) => l.empresa_id).filter((id) => id && !nomes[id]))];
  if (idsPendentes.length) {
    const { data: empresasPendentes } = await supabase.from('empresas').select('id, nome').in('id', idsPendentes);
    for (const e of empresasPendentes || []) nomes[e.id] = e.nome;
  }
  const agoraMs = Date.now();
  base.reconciliar = (pendentes || [])
    .filter((l) => l.status === 'incerta' || new Date(l.expira_em).getTime() <= agoraMs)
    .slice(0, 100)
    .map((l) => ({ ...l, empresa_nome: l.empresa_id ? (nomes[l.empresa_id] || l.empresa_id) : 'Plataforma (super-admin)' }));
  const { data: tetosEmpresa } = await supabase
    .from('ai_empresa_controle').select('empresa_id, teto_mensal_usd');
  const overridePorEmpresa = new Map((tetosEmpresa || []).map((t) => [t.empresa_id, t.teto_mensal_usd]));
  for (const agg of base.por_empresa) {
    const override = agg.empresa_id ? overridePorEmpresa.get(agg.empresa_id) : undefined;
    agg.teto_mensal_usd = agg.empresa_id
      ? Number(override ?? cfg.tetoMensalEmpresaUsd ?? 0) || 0
      : 0;
    agg.teto_override_usd = override === undefined || override === null ? null : Number(override);
    agg.comprometido_usd = agg.consumido_usd + agg.reservado_usd + agg.incerto_usd;
    agg.restante_usd = agg.teto_mensal_usd > 0 ? Math.max(0, agg.teto_mensal_usd - agg.comprometido_usd) : null;
  }
  base.recentes = (linhas || []).slice(0, 30);
  return base;
}

router.get('/admin/controle', async (req, res) => {
  if (!exigirSuperAdmin(req, res)) return;
  try { return res.json(await resumoControleIA()); }
  catch { return res.status(500).json({ message: 'Não foi possível carregar o controle de IA.' }); }
});

const controleSchema = z.object({
  habilitada: z.boolean(),
  teto_mensal_usd: z.number().min(0).max(100000),
  voz_habilitada: z.boolean(),
  voz_ws_url: z.string().max(300).nullable().optional(),
  empresas_piloto: z.array(z.string().uuid()).max(200),
  chat_mensagens_dia: z.number().int().min(0).max(100000),
  voz_minutos_mes: z.number().int().min(0).max(100000),
  voz_sessoes_dia: z.number().int().min(0).max(100000),
  voz_duracao_max_minutos: z.number().int().min(0).max(240),
  preco_entrada_usd_1m: z.number().min(0).max(10000),
  preco_saida_usd_1m: z.number().min(0).max(10000),
  preco_voz_usd_minuto: z.number().min(0).max(100),
  teto_mensal_empresa_usd: z.number().min(0).max(100000).optional(),
  preco_voz_modelo_usd_minuto: z.number().min(0).max(100).optional(),
  preco_voz_stt_usd_minuto: z.number().min(0).max(100).optional(),
  preco_voz_tts_usd_minuto: z.number().min(0).max(100).optional(),
  preco_voz_telefonia_usd_minuto: z.number().min(0).max(100).optional(),
  preco_voz_infraestrutura_usd_minuto: z.number().min(0).max(100).optional(),
  voz_custo_zero_confirmado: z.boolean().optional(),
  max_tokens_saida: z.number().int().min(1).max(32000),
}).strict();

router.put('/admin/controle', async (req, res) => {
  if (!exigirSuperAdmin(req, res)) return;
  const parsed = controleSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: 'Configuração inválida. Confira os valores.' });
  const d = parsed.data;
  if (d.voz_ws_url) {
    try {
      const u = new URL(d.voz_ws_url);
      if (!['ws:', 'wss:'].includes(u.protocol) || u.username || u.password) throw new Error('url');
    } catch { return res.status(400).json({ message: 'URL de voz inválida: use ws:// ou wss:// sem credenciais.' }); }
  }
  const { data: antes } = await supabase.from('ai_controle').select('*').eq('id', 1).maybeSingle();
  const linha = {
    id: 1, ...d, voz_ws_url: d.voz_ws_url || null,
    teto_mensal_empresa_usd: d.teto_mensal_empresa_usd ?? antes?.teto_mensal_empresa_usd ?? 0,
    preco_voz_modelo_usd_minuto: d.preco_voz_modelo_usd_minuto ?? antes?.preco_voz_modelo_usd_minuto ?? 0,
    preco_voz_stt_usd_minuto: d.preco_voz_stt_usd_minuto ?? antes?.preco_voz_stt_usd_minuto ?? 0,
    preco_voz_tts_usd_minuto: d.preco_voz_tts_usd_minuto ?? antes?.preco_voz_tts_usd_minuto ?? 0,
    preco_voz_telefonia_usd_minuto: d.preco_voz_telefonia_usd_minuto ?? antes?.preco_voz_telefonia_usd_minuto ?? 0,
    preco_voz_infraestrutura_usd_minuto: d.preco_voz_infraestrutura_usd_minuto ?? antes?.preco_voz_infraestrutura_usd_minuto ?? 0,
    voz_custo_zero_confirmado: d.voz_custo_zero_confirmado ?? antes?.voz_custo_zero_confirmado ?? false,
    atualizado_por: req.user?.id ?? null, atualizado_em: new Date().toISOString(),
  };
  const { error } = await supabase.from('ai_controle').upsert(linha, { onConflict: 'id' });
  if (error) return res.status(503).json({ message: 'Controle indisponível: aplique as migrations 113 e 115 no Supabase.' });
  await supabase.from('ai_controle_auditoria').insert({ usuario_id: req.user?.id ?? null, antes: antes || null, depois: linha });
  return res.json(await resumoControleIA());
});

const tetoEmpresaSchema = z.object({
  teto_mensal_usd: z.number().min(0).max(100000).nullable(),
}).strict();

router.put('/admin/controle/empresas/:id', async (req, res) => {
  if (!exigirSuperAdmin(req, res)) return;
  const parsed = tetoEmpresaSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: 'Teto da empresa inválido.' });
  const { data: antes } = await supabase.from('ai_empresa_controle')
    .select('*').eq('empresa_id', req.params.id).maybeSingle();
  let error;
  if (parsed.data.teto_mensal_usd === null) {
    ({ error } = await supabase.from('ai_empresa_controle').delete().eq('empresa_id', req.params.id));
  } else {
    ({ error } = await supabase.from('ai_empresa_controle').upsert({
      empresa_id: req.params.id,
      teto_mensal_usd: parsed.data.teto_mensal_usd,
      atualizado_por: req.user?.id ?? null,
      atualizado_em: new Date().toISOString(),
    }, { onConflict: 'empresa_id' }));
  }
  if (error) {
    return res.status(503).json({ message: 'Teto por empresa indisponível: aplique a migration 115 no Supabase.' });
  }
  await supabase.from('ai_controle_auditoria').insert({
    usuario_id: req.user?.id ?? null,
    antes: { teto_empresa: antes || null },
    depois: { teto_empresa: { empresa_id: req.params.id, teto_mensal_usd: parsed.data.teto_mensal_usd } },
  });
  return res.json(await resumoControleIA());
});

const reconciliarSchema = z.object({
  acao: z.enum(['consumida', 'liberada']),
  custo_final_usd: z.number().min(0).max(100000).nullable().optional(),
  motivo: z.string().trim().min(3, 'Informe o motivo da reconciliação.').max(500),
}).strict();

router.post('/admin/controle/reservas/:id/reconciliar', async (req, res) => {
  if (!exigirSuperAdmin(req, res)) return;
  const parsed = reconciliarSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ message: parsed.error?.issues?.[0]?.message || 'Reconciliação inválida.' });
  }
  const { data, error } = await supabase.rpc('ai_reconciliar_reserva', {
    p_reserva_id: req.params.id,
    p_acao: parsed.data.acao,
    p_custo_final_usd: parsed.data.custo_final_usd ?? null,
    p_motivo: parsed.data.motivo,
    p_usuario_id: req.user?.id ?? null,
  });
  if (error) {
    return res.status(503).json({ message: 'Reconciliação indisponível: aplique a migration 115 no Supabase.' });
  }
  if (!data?.ok) {
    return res.status(409).json({ codigo: data?.codigo || 'reconciliacao_recusada', message: 'Esta reserva não pode ser reconciliada neste estado.' });
  }
  return res.json(await resumoControleIA());
});

module.exports = router;
