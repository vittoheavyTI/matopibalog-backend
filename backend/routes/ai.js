'use strict';

// Rotas do AI Copilot V1 (read-only) + estrutura IA app/plataforma.
//   GET  /ai/capabilities            — estado seguro + estrutura {chat,voz,gate_motivo,quotas}
//   POST /ai/chat                    — assistente tool-mediated, autenticado, tenant/escopo do servidor
//   POST /ai/voice/session           — abre sessão de voz (gate fechado = 403 ia_indisponivel)
//   POST /ai/voice/session/:id/end   — encerra a sessão (idempotente)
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
const { avaliarGateIA, resumoEstruturaIA, lerConfigEstruturaIA } = require('../services/ai/estruturaConfig');
const { criarSessaoVoz, encerrarSessaoVoz, contarSessoesHoje } = require('../services/ai/voiceSessions');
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

function gateDaRequisicao(req, superficie) {
  return avaliarGateIA({
    empresaId: req.empresa_id ?? null,
    superficie,
    isSuperAdmin: req.user?.is_super_admin === true,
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
  const estrutura = resumoEstruturaIA({
    empresaId: req.empresa_id ?? null,
    isSuperAdmin: req.user?.is_super_admin === true,
  });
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
  const gate = gateDaRequisicao(req, 'chat');
  if (!gate.permitido) return responderGateFechado(res, gate);
  try {
    const ctx = await buildCtx(req);
    const result = await runChat({ message: parsed.data.message, history: parsed.data.history || [] }, ctx);
    return res.json(result);
  } catch (err) {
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
  const gate = gateDaRequisicao(req, 'voz');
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

  const empresaId = req.empresa_id ?? null;
  const usadasHoje = contarSessoesHoje(empresaId);
  if (usadasHoje >= gate.quotas.voz_sessoes_dia) {
    return res.status(429).json({
      codigo: 'quota_sessoes_atingida',
      message: 'O limite de conversas por voz de hoje foi atingido. Tente novamente amanhã ou fale com o suporte.',
    });
  }

  const sessao = criarSessaoVoz({
    empresaId,
    userId: req.user?.id ?? null,
    duracaoMaxMinutos: gate.quotas.voz_duracao_max_minutos,
  });
  const cfg = lerConfigEstruturaIA();
  return res.status(201).json({
    session_id: sessao.session_id,
    expira_em: sessao.expira_em.toISOString(),
    ws_url: cfg.vozWsUrl,
    heartbeat_segundos: 15,
    quotas: {
      voz_minutos_mes: gate.quotas.voz_minutos_mes,
      voz_sessoes_dia: gate.quotas.voz_sessoes_dia,
      sessoes_restantes_dia: Math.max(0, gate.quotas.voz_sessoes_dia - usadasHoje - 1),
      duracao_max_minutos: gate.quotas.voz_duracao_max_minutos,
    },
  });
});

const voiceEndSchema = z.object({
  motivo: z.enum(['usuario', 'timeout', 'erro', 'concluido']).optional(),
}).strict();

// POST /ai/voice/session/:id/end — idempotente; encerrar nunca é barrado
// pelo gate (kill-switch não pode prender uma sessão aberta).
router.post('/voice/session/:id/end', async (req, res) => {
  const parsed = voiceEndSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ codigo: 'requisicao_invalida', message: 'Requisição inválida.' });
  }
  const resultado = encerrarSessaoVoz({
    sessionId: req.params.id,
    empresaId: req.empresa_id ?? null,
    motivo: parsed.data.motivo || 'usuario',
  });
  if (resultado.outro_tenant) {
    return res.status(404).json({ codigo: 'sessao_nao_encontrada', message: 'Sessão de voz não encontrada.' });
  }
  return res.json({
    session_id: req.params.id,
    encerrada: true,
    ja_encerrada: resultado.ja_encerrada,
    encerrada_em: resultado.registro?.encerrada_em?.toISOString() || null,
  });
});

module.exports = router;
