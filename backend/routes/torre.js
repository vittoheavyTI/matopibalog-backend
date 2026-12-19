'use strict';

// Lote 6 / Torre lote 3 — motor de alertas: ciência, assumir, adiar,
// escalonamento e regras (só super-admin edita regra). Cliente age só no
// próprio escopo; super-admin vê todas e a fila de escalados para ele.
// Sem a migration 108, responde 503 honesto (a Torre de leitura não cai).

const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { verifyToken, isSuperAdmin } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { requirePermission } = require('../middlewares/requirePermission');
const { carregarCommandCenter } = require('../services/commandCenterService');
const {
  resolverEscopoOperacional, escopoPleno, precisaRecorteUnidade, podeAcessarUnidadeNoRecorte,
} = require('../services/operationalScopeService');
const { criarParaEmpresa } = require('../services/notificacaoService');
const {
  REGRAS_PADRAO, avaliarEscalonamento, validarAdiamento, validarRegra, simularRegra, chaveDedupeAlerta,
} = require('../services/torreAlertService');

function tabelaAusente(error) {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  return /torre_alert/i.test(error.message || '') && /does not exist|schema cache|relation/i.test(error.message || '');
}

// Frente D (D2): alerta não tem unidade própria; o recorte vem do frete
// (entidade_id). Sem frete/unidade, vale include_legacy_unscoped do escopo.
async function unidadesDosFretes(empresaId, freteIds) {
  const ids = [...new Set((freteIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const { data, error } = await supabase.from('fretes')
    .select('id, unidade_operacional_id').eq('empresa_id', empresaId).in('id', ids);
  if (error) throw error;
  return new Map((data || []).map((f) => [String(f.id), f.unidade_operacional_id || null]));
}

async function filtrarAlertasPorEscopo(alertas, empresaId, scope) {
  if (!precisaRecorteUnidade(scope)) return alertas;
  const unidades = await unidadesDosFretes(empresaId,
    alertas.filter((a) => a.entidade_tipo === 'frete').map((a) => a.entidade_id));
  return alertas.filter((a) => podeAcessarUnidadeNoRecorte(
    scope, a.entidade_tipo === 'frete' ? (unidades.get(String(a.entidade_id)) ?? null) : null,
  ));
}

function empresaAlvo(req) {
  return req.user.is_super_admin === true ? (req.query.empresa_id || req.body?.empresa_id || null) : req.empresa_id;
}

async function carregarRegras() {
  const { data, error } = await supabase.from('torre_alert_rules').select('*');
  if (error) {
    if (tabelaAusente(error)) return { regras: REGRAS_PADRAO, provisionado: false };
    throw error;
  }
  const porRegra = new Map((data || []).map((r) => [r.regra, r]));
  return {
    regras: REGRAS_PADRAO.map((padrao) => ({ ...padrao, ...(porRegra.get(padrao.regra) || {}) })),
    provisionado: true,
  };
}

// GET /torre/alertas — abertos do escopo (super: empresa_id ou escalados p/ ele)
router.get('/alertas', verifyToken, verificarEmpresa, requirePermission('reports.operational.view'), async (req, res) => {
  try {
    const alvo = empresaAlvo(req);
    let query = supabase.from('torre_alert_states').select('*')
      .is('resolved_at', null).order('first_seen_at', { ascending: true }).limit(500);
    if (alvo) query = query.eq('empresa_id', alvo);
    else if (req.user.is_super_admin !== true) return res.status(400).json({ message: 'Empresa não identificada.' });
    if (String(req.query.escalados_super || '') === '1') {
      if (req.user.is_super_admin !== true) return res.status(403).json({ message: 'Fila de escalados é do super-admin.' });
      query = query.gte('escalation_level', 3);
    }
    const { data, error } = await query;
    if (error) {
      if (tabelaAusente(error)) return res.json({ disponivel: false, aviso: 'Motor de alertas ainda não provisionado (migration 108 pendente).', alertas: [] });
      throw error;
    }
    let alertas = data || [];
    // D2: escopo restrito (filial/regional) só vê alerta da própria unidade.
    if (alvo && String(req.query.escalados_super || '') !== '1') {
      const scope = await resolverEscopoOperacional(req, { empresaId: alvo });
      if (scope.mode === 'NO_ACCESS' || scope.mode === 'NO_COMPANY') {
        return res.status(403).json({ message: 'Escopo operacional não autorizado.' });
      }
      alertas = await filtrarAlertasPorEscopo(alertas, alvo, scope);
    }
    return res.json({ disponivel: true, alertas });
  } catch (err) {
    console.error('[torre/alertas]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar alertas da Torre.' });
  }
});

// POST /torre/alertas/sincronizar — deriva estados dos alertas atuais da
// empresa (fonte única commandCenter), resolve os que sumiram e notifica
// S1/S2 novos (dedupe por janela; autor excluído).
router.post('/alertas/sincronizar', verifyToken, verificarEmpresa, requirePermission('reports.operational.view'), async (req, res) => {
  try {
    const alvo = empresaAlvo(req);
    if (!alvo) return res.status(400).json({ message: 'Empresa não identificada.' });
    const operationalScope = await resolverEscopoOperacional(req, { empresaId: alvo });
    if (operationalScope.mode === 'NO_ACCESS' || operationalScope.mode === 'NO_COMPANY') return res.status(403).json({ message: 'Escopo operacional não autorizado.' });
    const cc = await carregarCommandCenter(supabase, {
      empresaAlvo: alvo, operationalScope,
      filtros: { modo: 'agora', tamanho: 200 }, financialVisibility: false, limite: 1000,
    });
    const { regras, provisionado } = await carregarRegras();
    if (!provisionado) return res.status(503).json({ message: 'Motor de alertas ainda não provisionado (migration 108 pendente).' });
    const regraPorNome = new Map(regras.map((r) => [r.regra, r]));
    // D4: unidade do frete para recortar destinatários da notificação S1/S2.
    const unidadesFretes = await unidadesDosFretes(alvo, cc.itens.map((item) => item.frete_id));
    const agora = new Date().toISOString();
    const chavesVivas = new Set();
    let criados = 0;
    for (const item of cc.itens) {
      for (const alerta of item.alertas || []) {
        const regra = regraPorNome.get(alerta.regra);
        if (regra && regra.ativo === false) continue;
        chavesVivas.add(alerta.chave);
        const { data: existente } = await supabase.from('torre_alert_states')
          .select('id, ack_at, escalation_level').eq('empresa_id', alvo).eq('alert_key', alerta.chave).maybeSingle();
        if (!existente) {
          const { error } = await supabase.from('torre_alert_states').insert({
            empresa_id: alvo, alert_key: alerta.chave, regra: alerta.regra,
            severidade: alerta.severidade, entidade_tipo: 'frete', entidade_id: item.frete_id,
            titulo: alerta.titulo, estado: 'notificado', first_seen_at: alerta.desde || agora,
            last_seen_at: agora, last_notified_at: agora,
          });
          if (!error) {
            criados += 1;
            if (['S1', 'S2'].includes(alerta.severidade)) {
              criarParaEmpresa(alvo, {
                tipo: 'torre_alerta', titulo: `${alerta.severidade} · ${alerta.titulo}`,
                mensagem: alerta.motivo, entidade_tipo: 'frete', entidade_id: item.frete_id,
                severity: alerta.severidade, alert_key: alerta.chave, requires_ack: true,
                metadata: { link: '/relatorios/torre-controle', modulo: 'torre', severidade: alerta.severidade },
                dedupe_key: chaveDedupeAlerta({ alert_key: alerta.chave, severidade: alerta.severidade }, 0),
              }, { permissao: 'reports.operational.view', excluir_usuario_id: req.user.uid, unidade_operacional_id: unidadesFretes.get(String(item.frete_id)) || null }).catch(() => {});
            }
          }
        } else {
          await supabase.from('torre_alert_states')
            .update({ last_seen_at: agora, severidade: alerta.severidade, titulo: alerta.titulo })
            .eq('id', existente.id);
        }
      }
    }
    // Ausente da derivação atual = resolvido pela ação do domínio.
    // D1: só escopo pleno resolve — derivação de filial/regional (ou com
    // unidade selecionada) é parcial e resolveria alerta vivo de outra
    // filial. Escopo restrito cria/atualiza os seus e não resolve nada.
    let resolvidos = 0;
    const { data: abertos } = escopoPleno(operationalScope)
      ? await supabase.from('torre_alert_states')
        .select('id, alert_key').eq('empresa_id', alvo).is('resolved_at', null)
      : { data: [] };
    for (const aberto of abertos || []) {
      if (!chavesVivas.has(aberto.alert_key)) {
        await supabase.from('torre_alert_states')
          .update({ resolved_at: agora, estado: 'resolvido' }).eq('id', aberto.id);
        resolvidos += 1;
      }
    }
    return res.json({ ok: true, criados, resolvidos, alertas_vivos: chavesVivas.size });
  } catch (err) {
    console.error('[torre/sincronizar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao sincronizar alertas da Torre.' });
  }
});

async function carregarAlertaDoEscopo(req, res) {
  const { data, error } = await supabase.from('torre_alert_states')
    .select('*').eq('id', req.params.id).maybeSingle();
  if (error) {
    if (tabelaAusente(error)) { res.status(503).json({ message: 'Motor de alertas ainda não provisionado (migration 108 pendente).' }); return null; }
    throw error;
  }
  if (!data) { res.status(404).json({ message: 'Alerta não encontrado.' }); return null; }
  if (req.user.is_super_admin !== true && data.empresa_id !== req.empresa_id) {
    res.status(403).json({ message: 'Alerta fora do seu escopo.' });
    return null;
  }
  // D2: ciência/assumir/adiar exigem a unidade do frete dentro do escopo.
  if (req.user.is_super_admin !== true) {
    const scope = await resolverEscopoOperacional(req, { empresaId: data.empresa_id });
    if (precisaRecorteUnidade(scope)) {
      const unidades = data.entidade_tipo === 'frete'
        ? await unidadesDosFretes(data.empresa_id, [data.entidade_id])
        : new Map();
      const unidade = data.entidade_tipo === 'frete'
        ? (unidades.get(String(data.entidade_id)) ?? null) : null;
      if (!podeAcessarUnidadeNoRecorte(scope, unidade)) {
        res.status(403).json({ message: 'Alerta fora do seu escopo.' });
        return null;
      }
    }
  }
  return data;
}

async function registrarEvento(alerta, tipo, autorId, detalhe = null) {
  await supabase.from('torre_alert_events').insert({
    alert_state_id: alerta.id, empresa_id: alerta.empresa_id, tipo,
    autor_id: autorId || null, detalhe,
  }).then(() => {}, () => {});
}

// Ciência: por pessoa, para a repetição; NÃO resolve e NÃO é "marcar lida".
router.post('/alertas/:id/ciencia', verifyToken, verificarEmpresa, requirePermission('reports.operational.view'), async (req, res) => {
  try {
    const alerta = await carregarAlertaDoEscopo(req, res);
    if (!alerta) return undefined;
    if (alerta.resolved_at) return res.status(409).json({ message: 'Alerta já resolvido.' });
    const agora = new Date().toISOString();
    const { data, error } = await supabase.from('torre_alert_states')
      .update({ ack_by: req.user.uid, ack_at: agora, estado: 'ciente' })
      .eq('id', alerta.id).select('*').single();
    if (error) throw error;
    await registrarEvento(alerta, 'acknowledged', req.user.uid);
    req.auditContext = { entityType: 'torre_alerta', entityId: alerta.id, empresaId: alerta.empresa_id, action: 'update', before: { estado: alerta.estado }, after: { estado: 'ciente', ack_at: agora } };
    return res.json(data);
  } catch (err) {
    console.error('[torre/ciencia]', err.message || err);
    return res.status(500).json({ message: 'Erro ao registrar ciência.' });
  }
});

router.post('/alertas/:id/assumir', verifyToken, verificarEmpresa, requirePermission('reports.operational.view'), async (req, res) => {
  try {
    const alerta = await carregarAlertaDoEscopo(req, res);
    if (!alerta) return undefined;
    if (alerta.resolved_at) return res.status(409).json({ message: 'Alerta já resolvido.' });
    const agora = new Date().toISOString();
    const { data, error } = await supabase.from('torre_alert_states')
      .update({ responsavel_id: req.user.uid, ack_by: req.user.uid, ack_at: alerta.ack_at || agora, estado: 'em_tratamento' })
      .eq('id', alerta.id).select('*').single();
    if (error) throw error;
    await registrarEvento(alerta, 'assumido', req.user.uid, { responsavel_anterior: alerta.responsavel_id });
    req.auditContext = { entityType: 'torre_alerta', entityId: alerta.id, empresaId: alerta.empresa_id, action: 'update', before: { responsavel_id: alerta.responsavel_id }, after: { responsavel_id: req.user.uid, estado: 'em_tratamento' } };
    return res.json(data);
  } catch (err) {
    console.error('[torre/assumir]', err.message || err);
    return res.status(500).json({ message: 'Erro ao assumir alerta.' });
  }
});

router.post('/alertas/:id/adiar', verifyToken, verificarEmpresa, requirePermission('reports.operational.view'), async (req, res) => {
  try {
    const alerta = await carregarAlertaDoEscopo(req, res);
    if (!alerta) return undefined;
    const { regras } = await carregarRegras();
    const regra = regras.find((r) => r.regra === alerta.regra);
    const validacao = validarAdiamento({
      severidade: alerta.severidade, minutos: Number(req.body?.minutos),
      motivo: req.body?.motivo, regra,
    });
    if (!validacao.ok) return res.status(422).json({ message: validacao.message });
    const { data, error } = await supabase.from('torre_alert_states')
      .update({ adiado_ate: validacao.adiado_ate, adiado_motivo: String(req.body.motivo).trim(), estado: 'adiado' })
      .eq('id', alerta.id).select('*').single();
    if (error) throw error;
    await registrarEvento(alerta, 'adiado', req.user.uid, { minutos: Number(req.body.minutos), motivo: req.body.motivo });
    req.auditContext = { entityType: 'torre_alerta', entityId: alerta.id, empresaId: alerta.empresa_id, action: 'update', reason: req.body.motivo, after: { adiado_ate: validacao.adiado_ate } };
    return res.json(data);
  } catch (err) {
    console.error('[torre/adiar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao adiar alerta.' });
  }
});

// ── Regras: SÓ super-admin (ver, simular, editar com antes/depois) ─────────
router.get('/regras', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const { regras, provisionado } = await carregarRegras();
    return res.json({ provisionado, regras });
  } catch (err) {
    console.error('[torre/regras]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar regras da Torre.' });
  }
});

router.post('/regras/simular', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const validacao = validarRegra(req.body || {});
    if (!validacao.ok) return res.status(422).json({ message: validacao.erros[0], erros: validacao.erros });
    const { regras } = await carregarRegras();
    const atual = regras.find((r) => r.regra === req.body.regra);
    const proposta = { ...atual, ...req.body };
    const { data: estados } = await supabase.from('torre_alert_states')
      .select('*').eq('regra', req.body.regra).is('resolved_at', null).limit(1000);
    return res.json(simularRegra({ estados: estados || [], regra: proposta }));
  } catch (err) {
    console.error('[torre/regras/simular]', err.message || err);
    return res.status(500).json({ message: 'Erro ao simular regra da Torre.' });
  }
});

router.put('/regras/:regra', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const body = { ...(req.body || {}), regra: req.params.regra };
    const validacao = validarRegra(body);
    if (!validacao.ok) return res.status(422).json({ message: validacao.erros[0], erros: validacao.erros });
    const { regras, provisionado } = await carregarRegras();
    if (!provisionado) return res.status(503).json({ message: 'Regras ainda não provisionadas (migration 108 pendente).' });
    const antes = regras.find((r) => r.regra === req.params.regra);
    const patch = {
      severidade: body.severidade ?? antes.severidade,
      ativo: body.ativo ?? antes.ativo,
      ciencia_min: body.ciencia_min ?? antes.ciencia_min,
      resolucao_min: body.resolucao_min ?? antes.resolucao_min,
      adiar_max_min: body.adiar_max_min ?? antes.adiar_max_min,
      versao: (antes.versao || 1) + 1,
      atualizado_por: req.user.uid,
      atualizado_em: new Date().toISOString(),
    };
    const { data, error } = await supabase.from('torre_alert_rules')
      .update(patch).eq('regra', req.params.regra).select('*').single();
    if (error) throw error;
    await supabase.from('torre_alert_rule_events').insert({
      regra: req.params.regra, antes, depois: data, autor_id: req.user.uid,
    }).then(() => {}, () => {});
    req.auditContext = { entityType: 'torre_regra', entityId: req.params.regra, action: 'update', before: antes, after: data };
    return res.json(data);
  } catch (err) {
    console.error('[torre/regras/put]', err.message || err);
    return res.status(500).json({ message: 'Erro ao salvar regra da Torre.' });
  }
});

module.exports = router;
module.exports._internos = { tabelaAusente, carregarRegras, avaliarEscalonamento, filtrarAlertasPorEscopo };
