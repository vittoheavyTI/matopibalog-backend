const express = require('express');
const router = express.Router();
const reformaTributariaController = require('../controllers/reformaTributariaController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { ensureEffective, requireAnyPermission: requireAny } = require('../middlewares/requirePermission');
const fiscalDocs = require('../services/fiscal/documentos');
const cryptoHelper = require('../utils/integrationsCrypto');

// Reforma Tributária (preparo jan/2027). Permissões próprias
// finance.tax.view/manage (migration 096); fallback pré-migration sem
// lockout: quem já vê o financeiro operacional lê/simula, e quem gerencia
// configurações da empresa salva — sem abrir a tela para perfis sem
// financeiro. Super-admin é authority separada.
function requireAnyPermission(keys) {
  return async function (req, res, next) {
    try {
      if (req.user && req.user.is_super_admin === true) return next();
      const eff = await ensureEffective(req);
      if (eff && eff.permissions && keys.some((k) => eff.permissions[k] === true)) return next();
      return res.status(403).json({ message: 'Permissão insuficiente para esta ação.', permission: keys[0] });
    } catch (err) {
      console.error('[fiscal] erro ao resolver permissão:', err?.message || err);
      return res.status(500).json({ message: 'Erro ao verificar permissão.' });
    }
  };
}

const podeVer = requireAnyPermission(['finance.tax.view', 'finance.operational.view']);
const podeGerenciar = requireAnyPermission(['finance.tax.manage', 'company.settings.manage']);

router.get('/reforma-tributaria', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.obter);
// Só o PUT grava: simular/destaque são cálculo read-only (POST) e seguem
// liberados para consulta mesmo com plano suspenso.
router.put('/reforma-tributaria', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, reformaTributariaController.salvar);
router.post('/reforma-tributaria/simular', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.simular);
router.post('/reforma-tributaria/destaque-documento', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.destaqueDocumento);

// --- Fundação fiscal ERP/emissor/manual (migration 124) ---
// Registro oficial fica no ERP/emissor/órgão; aqui fica espelho, fila e auditoria.
// Produção é bloqueada por gate até homologação e liberação expressa.
const podeVerDocs = requireAny(['finance.tax.view', 'finance.operational.view']);
const podeGerenciarDocs = requireAny(['finance.tax.manage', 'company.settings.manage']);
function erro124(res, err) {
  if (['42P01','PGRST202','PGRST205'].includes(err?.code) || /fiscal_documentos|criar_fiscal_documento|transicionar_fiscal_documento/.test(err?.message || '')) {
    res.status(503).json({ message: 'Documentos fiscais aguardam a migration 124.', codigo: 'migration_124_pendente' }); return true;
  }
  if (/chave_idempotencia_reutilizada/.test(err?.message || '')) {
    res.status(409).json({ message: 'Chave de idempotência já usada com dados diferentes.' }); return true;
  }
  return false;
}
async function configFiscal(supabase, empresaId, tipo) {
  const servico = tipo === 'nfse' ? 'nfse_nacional' : 'fiscal_transporte';
  const { data } = await supabase.from('empresa_integracoes_api').select('*')
    .eq('empresa_id', empresaId).eq('servico', servico).maybeSingle();
  return { servico, linha: data || null, config: data?.config || {} };
}
async function transicionar(supabase, req, doc, status, evento, mensagem, retorno = {}, detalhes = {}) {
  if (!fiscalDocs.podeTransicionar(doc.status, status)) {
    const e = new Error(`Transição fiscal inválida: ${doc.status} → ${status}.`); e.statusCode = 409; throw e;
  }
  const { data, error } = await supabase.rpc('transicionar_fiscal_documento', {
    p_empresa_id: req.empresa_id || doc.empresa_id, p_documento_id: doc.id,
    p_status: status, p_evento: evento, p_mensagem: mensagem,
    p_detalhes: fiscalDocs.objetoSeguro(detalhes), p_usuario_id: req.user?.uid || req.user?.id || null,
    p_retorno: fiscalDocs.objetoSeguro(retorno),
  });
  if (error) throw error;
  return data;
}

router.get('/documentos', verifyToken, verificarEmpresa, podeVerDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    let q = supabase.from('fiscal_documentos').select('*').eq('empresa_id', req.empresa_id)
      .order('criado_em', { ascending: false }).limit(100);
    if (req.query.status) q = q.eq('status', String(req.query.status));
    if (req.query.tipo) q = q.eq('tipo', String(req.query.tipo));
    const { data, error } = await q; if (error) throw error;
    return res.json({ documentos: data || [], emissao_real_habilitada: process.env.FISCAL_EMISSAO_REAL_ENABLED === 'true' });
  } catch (err) { if (!erro124(res, err)) res.status(500).json({ message: 'Erro ao listar documentos fiscais.' }); }
});

router.post('/documentos', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { config, linha } = await configFiscal(supabase, req.empresa_id, req.body?.tipo);
    const { documento, erros } = fiscalDocs.normalizarSolicitacao(req.body || {}, config);
    if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });
    const { data: empresa } = await supabase.from('empresas').select('cnpj,cnpj_cpf').eq('id', req.empresa_id).maybeSingle();
    const pendencias = fiscalDocs.validarProntidao(documento, {
      empresa_cnpj: empresa?.cnpj || empresa?.cnpj_cpf, configurado: !!linha, codigo_servico: config.codigo_servico,
    });
    const { data, error } = await supabase.rpc('criar_fiscal_documento', {
      p_empresa_id: req.empresa_id, p_documento: documento,
      p_usuario_id: req.user.uid || req.user.id || null,
    });
    if (error) throw error;
    if (pendencias.length && JSON.stringify(data.pendencias || []) !== JSON.stringify(pendencias)) {
      await supabase.from('fiscal_documentos').update({ pendencias }).eq('id', data.id).eq('empresa_id', req.empresa_id);
      data.pendencias = pendencias;
    }
    return res.status(201).json({ documento: data, pendencias,
      message: pendencias.length ? 'Documento registrado com pendências para o responsável fiscal.' : 'Documento registrado para conferência do responsável fiscal.' });
  } catch (err) { if (!erro124(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao criar documento fiscal.' }); }
});

router.get('/documentos/:id', verifyToken, verificarEmpresa, podeVerDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    const { data: eventos } = await supabase.from('fiscal_documentos_eventos').select('*')
      .eq('empresa_id', req.empresa_id).eq('documento_id', data.id).order('criado_em');
    return res.json({ documento: data, eventos: eventos || [] });
  } catch (err) { if (!erro124(res, err)) res.status(500).json({ message: 'Erro ao carregar documento fiscal.' }); }
});

router.post('/documentos/:id/enfileirar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    if ((doc.pendencias || []).length) return res.status(409).json({ message: 'Resolva as pendências fiscais antes de enfileirar.', pendencias: doc.pendencias });
    const atualizado = await transicionar(supabase, req, doc, 'na_fila', 'enfileirado', 'Documento enfileirado para o responsável fiscal.');
    return res.json({ documento: atualizado });
  } catch (err) { if (!erro124(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao enfileirar documento fiscal.' }); }
});

router.post('/documentos/:id/processar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    const { config } = await configFiscal(supabase, req.empresa_id, doc.tipo);
    const enviando = await transicionar(supabase, req, doc, 'enviando', 'envio_iniciado', 'Envio iniciado ao adaptador fiscal configurado.');
    let retorno;
    try {
      const segredos = {
        token: config.token ? cryptoHelper.maybeDecryptIntegrationField('token', config.token, true) : null,
        api_key: config.api_key ? cryptoHelper.maybeDecryptIntegrationField('api_key', config.api_key, true) : null,
      };
      retorno = await fiscalDocs.executarAdaptador(enviando, config, segredos);
    } catch (e) {
      retorno = { status: e.definitivo ? 'erro_definitivo' : 'erro_temporario', mensagem: 'Falha de comunicação com o adaptador fiscal; reconciliar antes de reenviar.', retorno: {} };
    }
    const atualizado = await transicionar(supabase, req, enviando, retorno.status, 'retorno_adaptador', retorno.mensagem, retorno);
    return res.json({ documento: atualizado });
  } catch (err) { if (!erro124(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao processar documento fiscal.' }); }
});

router.post('/documentos/:id/cancelamento', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    const atualizado = await transicionar(supabase, req, doc, 'cancelamento_solicitado', 'cancelamento_solicitado',
      String(req.body?.motivo || 'Cancelamento solicitado ao responsável fiscal.').slice(0, 500));
    return res.json({ documento: atualizado, message: 'Cancelamento registrado; execução depende do ERP/emissor/órgão e do responsável fiscal.' });
  } catch (err) { if (!erro124(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao solicitar cancelamento.' }); }
});

router.post('/documentos/:id/retorno-manual', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    const retorno = fiscalDocs.normalizarRetorno(req.body || {});
    const atualizado = await transicionar(supabase, req, doc, retorno.status, 'retorno_manual',
      retorno.mensagem || 'Retorno manual registrado pelo responsável fiscal.', retorno);
    return res.json({ documento: atualizado });
  } catch (err) { if (!erro124(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao registrar retorno manual.' }); }
});

// Webhook ERP/emissor: HMAC SHA-256 do corpo bruto com webhook_secret da empresa.
router.post('/webhooks/:empresaId/:servico', async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    if (!['fiscal_transporte','nfse_nacional','erp_empresa'].includes(req.params.servico)) return res.status(404).json({ message: 'Webhook não encontrado.' });
    const { data: linha } = await supabase.from('empresa_integracoes_api').select('*')
      .eq('empresa_id', req.params.empresaId).eq('servico', req.params.servico).maybeSingle();
    const segredo = linha?.config?.webhook_secret
      ? cryptoHelper.maybeDecryptIntegrationField('webhook_secret', linha.config.webhook_secret, true) : null;
    const assinatura = req.get('x-matopiba-signature') || req.get('x-signature');
    if (!fiscalDocs.verificarWebhook(req.rawBody || Buffer.from(JSON.stringify(req.body || {})), assinatura, segredo)) {
      return res.status(401).json({ message: 'Assinatura do webhook inválida.' });
    }
    const chave = String(req.body?.chave_idempotencia || '');
    const idExterno = String(req.body?.id_externo || req.body?.id || '');
    let q = supabase.from('fiscal_documentos').select('*').eq('empresa_id', req.params.empresaId);
    q = chave ? q.eq('chave_idempotencia', chave) : q.eq('id_externo', idExterno);
    const { data: doc, error } = await q.maybeSingle(); if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado para o webhook.' });
    const retorno = fiscalDocs.normalizarRetorno(req.body || {});
    if (!fiscalDocs.podeTransicionar(doc.status, retorno.status)) return res.json({ ok: true, ignorado: true, status: doc.status });
    const atualizado = await transicionar(supabase, { empresa_id: req.params.empresaId, user: {} }, doc,
      retorno.status, 'webhook', retorno.mensagem || 'Retorno recebido por webhook.', retorno);
    return res.json({ ok: true, documento_id: atualizado.id, status: atualizado.status });
  } catch (err) { if (!erro124(res, err)) res.status(500).json({ message: 'Erro ao processar webhook fiscal.' }); }
});


module.exports = router;
