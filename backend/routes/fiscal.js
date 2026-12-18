const express = require('express');
const router = express.Router();
const reformaTributariaController = require('../controllers/reformaTributariaController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { ensureEffective, requireAnyPermission: requireAny } = require('../middlewares/requirePermission');
const fiscalDocs = require('../services/fiscal/documentos');
const fiscalOp = require('../services/fiscal/operacional');
const notificacaoService = require('../services/notificacaoService');
const fiscalPacote = require('../services/fiscal/pacoteMotorista');
const emailService = require('../services/emailService');
const cryptoHelper = require('../utils/integrationsCrypto');
const { responderErroSchema, comDominioSchema } = require('../utils/schemaErro');
const { normalizarLinhaEmpresa } = require('../services/integracoes/catalogoEmpresa');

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
  // Tabela ausente = migration pendente; coluna/assinatura divergente =
  // schema aplicado em outro formato. Ver utils/schemaErro. O domínio pode
  // vir marcado no erro (ex.: configFiscal é da 123, mesmo em rota da 124).
  if (responderErroSchema(res, err, 'fiscal_documentos', 'documentos fiscais')) return true;
  if (/chave_idempotencia_reutilizada/.test(err?.message || '')) {
    res.status(409).json({ message: 'Chave de idempotência já usada com dados diferentes.' }); return true;
  }
  return false;
}
async function configFiscal(supabase, empresaId, tipo) {
  const servico = tipo === 'nfse' ? 'nfse_nacional' : 'fiscal_transporte';
  // Sem engolir erro: schema divergente vira 503 honesto da 123, não
  // "não configurado" silencioso. select por empresa enxerga também a linha
  // legada (provedor/ambiente/segredo_hash) antes da reconciliação 128;
  // segredo só-hash marca requer_reentrada_segredo e nunca é usado.
  const { data, error } = await supabase.from('empresa_integracoes_api').select('*')
    .eq('empresa_id', empresaId);
  if (error) throw comDominioSchema(error, 'integracoes');
  const bruta = (data || []).find((l) => l.servico === servico || (!l.servico && l.provedor === servico)) || null;
  const linha = normalizarLinhaEmpresa(null, bruta);
  return { servico, linha, config: linha?.config || {} };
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
  if (error) throw comDominioSchema(error, 'fiscal_documentos');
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
    if (error) throw comDominioSchema(error, 'fiscal_documentos');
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
    let pacote = null;
    if (atualizado.status === 'autorizado' && atualizado.frete_id) {
      try { const frete = await carregarFreteFiscal(supabase, req.empresa_id, atualizado.frete_id);
        if (frete) pacote = await enviarPacoteMotorista(supabase, req, frete, { app: true });
      } catch (_) { /* pacote pode ser enviado manualmente na página fiscal */ }
    }
    return res.json({ documento: atualizado, pacote_motorista: pacote,
      message: atualizado.mensagem || (pacote ? 'Documento autorizado e pacote enviado ao motorista (app/push).'
        : 'Documento processado; confira o status e os eventos.') });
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


// --- Página operacional fiscal ligada ao frete (migration 126) ---
function erro126(res, err) {
  if (responderErroSchema(res, err, 'fiscal_operacional', 'fiscal operacional')) return true;
  return erro124(res, err);
}
async function carregarFreteFiscal(supabase, empresaId, freteId) {
  const { data: frete, error } = await supabase.from('fretes')
    .select('id, empresa_id, motorista_id, placa, origem, destino, valor_frete, status, data, criado_em, motoristas(usuarios(nome))')
    .eq('empresa_id', empresaId).eq('id', freteId).maybeSingle();
  if (error) throw error;
  return frete;
}
async function contextoFiscal(supabase, empresaId, tipo, frete) {
  const { config, linha } = await configFiscal(supabase, empresaId, tipo);
  const { data: empresa } = await supabase.from('empresas').select('id,nome,cnpj,cnpj_cpf').eq('id', empresaId).maybeSingle();
  return { config, linha, empresa, contexto: {
    empresa_cnpj: empresa?.cnpj || empresa?.cnpj_cpf, configurado: !!linha,
    modo: config.modo || 'manual', responsavel_config: config.responsavel,
    codigo_servico_config: config.codigo_servico, placa: frete?.placa,
    motorista_nome: frete?.motoristas?.usuarios?.nome,
  } };
}
function notificarFiscal(req, titulo, mensagem, docId) {
  // Quem precisa agir: finance.tax.view da empresa, excluindo o autor.
  notificacaoService.criarParaEmpresa(req.empresa_id, {
    tipo: 'fiscal_documento', titulo, mensagem,
    entidade_tipo: 'fiscal_documento', entidade_id: docId || null,
    metadata: { link: '/financeiro/fiscal' },
  }, { permissao: 'finance.tax.view', excluir_usuario_id: req.user?.uid || req.user?.id || null }).catch(() => {});
}

router.get('/operacional', verifyToken, verificarEmpresa, podeVerDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    let q = supabase.from('fretes')
      .select('id, placa, origem, destino, valor_frete, status, data, criado_em, motoristas(usuarios(nome))')
      .eq('empresa_id', req.empresa_id).order('data', { ascending: false }).limit(50);
    if (req.query.busca) q = q.or(`origem.ilike.%${String(req.query.busca).slice(0,60)}%,destino.ilike.%${String(req.query.busca).slice(0,60)}%,placa.ilike.%${String(req.query.busca).slice(0,20)}%`);
    const [{ data: fretes, error }, { data: docs, error: erroDocs }, { data: dados, error: erroDados }] = await Promise.all([
      q,
      supabase.from('fiscal_documentos').select('*').eq('empresa_id', req.empresa_id).order('criado_em', { ascending: false }).limit(200),
      supabase.from('frete_fiscal_dados').select('*').eq('empresa_id', req.empresa_id),
    ]);
    if (error) throw error;
    if (erroDocs) throw comDominioSchema(erroDocs, 'fiscal_documentos');
    if (erroDados) throw comDominioSchema(erroDados, 'fiscal_operacional');
    return res.json({ fretes: fretes || [], documentos: docs || [], dados_fiscais: dados || [],
      resumo: fiscalOp.resumoEstados(docs || []),
      emissao_real_habilitada: process.env.FISCAL_EMISSAO_REAL_ENABLED === 'true' });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao carregar a página fiscal operacional.' }); }
});

router.get('/operacional/fretes/:id', verifyToken, verificarEmpresa, podeVerDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const frete = await carregarFreteFiscal(supabase, req.empresa_id, req.params.id);
    if (!frete) return res.status(404).json({ message: 'Frete não encontrado nesta empresa.' });
    const [{ data: dados, error: erroDados }, { data: docs, error: erroDocs }, { data: eventosDados, error: erroEventos }] = await Promise.all([
      supabase.from('frete_fiscal_dados').select('*').eq('empresa_id', req.empresa_id).eq('frete_id', frete.id).maybeSingle(),
      supabase.from('fiscal_documentos').select('*').eq('empresa_id', req.empresa_id).eq('frete_id', frete.id).order('criado_em', { ascending: false }),
      supabase.from('frete_fiscal_dados_eventos').select('*').eq('empresa_id', req.empresa_id).eq('frete_id', frete.id).order('criado_em', { ascending: false }).limit(20),
    ]);
    if (erroDados) throw comDominioSchema(erroDados, 'fiscal_operacional');
    if (erroEventos) throw comDominioSchema(erroEventos, 'fiscal_operacional');
    if (erroDocs) throw comDominioSchema(erroDocs, 'fiscal_documentos');
    const pendencias = {};
    for (const tipo of fiscalDocs.TIPOS) {
      const { contexto } = await contextoFiscal(supabase, req.empresa_id, tipo, frete);
      pendencias[tipo] = fiscalOp.pendenciasPorTipo(tipo, dados || {}, contexto);
    }
    return res.json({ frete, dados: dados || null, documentos: docs || [], eventos_dados: eventosDados || [], pendencias_por_tipo: pendencias });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao carregar o frete fiscal.' }); }
});

router.put('/operacional/fretes/:id/dados', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const frete = await carregarFreteFiscal(supabase, req.empresa_id, req.params.id);
    if (!frete) return res.status(404).json({ message: 'Frete não encontrado nesta empresa.' });
    const dados = fiscalOp.normalizarDados(req.body || {});
    const { data, error } = await supabase.rpc('salvar_frete_fiscal_dados', {
      p_empresa_id: req.empresa_id, p_frete_id: frete.id, p_dados: dados,
      p_usuario_id: req.user.uid || req.user.id || null,
    });
    if (error) throw error;
    const pendencias = {};
    for (const tipo of fiscalDocs.TIPOS) {
      const { contexto } = await contextoFiscal(supabase, req.empresa_id, tipo, frete);
      pendencias[tipo] = fiscalOp.pendenciasPorTipo(tipo, data, contexto);
    }
    return res.json({ dados: data, pendencias_por_tipo: pendencias, message: 'Dados fiscais do frete salvos.' });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao salvar os dados fiscais do frete.' }); }
});

router.post('/operacional/fretes/:id/documentos/:tipo', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const tipo = String(req.params.tipo || '').toLowerCase();
    if (!fiscalDocs.TIPOS.includes(tipo)) return res.status(400).json({ message: 'Tipo deve ser nfe, cte, mdfe ou nfse.' });
    const frete = await carregarFreteFiscal(supabase, req.empresa_id, req.params.id);
    if (!frete) return res.status(404).json({ message: 'Frete não encontrado nesta empresa.' });
    const { data: dados, error: erroDados } = await supabase.from('frete_fiscal_dados').select('*')
      .eq('empresa_id', req.empresa_id).eq('frete_id', frete.id).maybeSingle();
    if (erroDados) throw comDominioSchema(erroDados, 'fiscal_operacional');
    const { config, empresa, contexto } = await contextoFiscal(supabase, req.empresa_id, tipo, frete);
    const payload = fiscalOp.montarPayload(tipo, frete, dados || {}, empresa || {});
    const { documento, erros } = fiscalDocs.normalizarSolicitacao({
      tipo, modo: req.body?.modo || config.modo, ambiente: req.body?.ambiente || config.ambiente || 'homologacao',
      origem_tipo: 'frete', origem_id: frete.id, frete_id: frete.id, payload,
      responsavel: dados?.responsavel || config.responsavel,
      responsavel_usuario_id: dados?.responsavel_usuario_id,
    }, config);
    if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });
    const pendencias = fiscalOp.pendenciasPorTipo(tipo, dados || {}, { ...contexto, modo: documento.modo });
    const { data, error } = await supabase.rpc('criar_fiscal_documento', {
      p_empresa_id: req.empresa_id, p_documento: documento,
      p_usuario_id: req.user.uid || req.user.id || null,
    });
    if (error) throw comDominioSchema(error, 'fiscal_documentos');
    await supabase.from('fiscal_documentos').update({ pendencias }).eq('id', data.id).eq('empresa_id', req.empresa_id);
    data.pendencias = pendencias;
    notificarFiscal(req, `Documento fiscal ${tipo.toUpperCase()} criado`,
      pendencias.length ? `Frete ${frete.origem} → ${frete.destino}: ${pendencias.length} pendência(s) para o responsável fiscal.`
        : `Frete ${frete.origem} → ${frete.destino}: pronto para conferência e fila.`, data.id);
    return res.status(201).json({ documento: data, pendencias,
      message: documento.modo === 'erp_cliente'
        ? 'Documento registrado para emissão no ERP da empresa; aqui fica o espelho.'
        : 'Documento registrado para o emissor configurado. Produção segue bloqueada até homologação e liberação.' });
  } catch (err) { if (!erro126(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao criar documento fiscal do frete.' }); }
});

router.post('/documentos/:id/revalidar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    let pendencias = doc.pendencias || [];
    if (doc.frete_id) {
      const frete = await carregarFreteFiscal(supabase, req.empresa_id, doc.frete_id);
      const { data: dados, error: erroDados } = await supabase.from('frete_fiscal_dados').select('*')
        .eq('empresa_id', req.empresa_id).eq('frete_id', doc.frete_id).maybeSingle();
      if (erroDados) throw comDominioSchema(erroDados, 'fiscal_operacional');
      const { contexto, empresa } = await contextoFiscal(supabase, req.empresa_id, doc.tipo, frete);
      pendencias = fiscalOp.pendenciasPorTipo(doc.tipo, dados || {}, { ...contexto, modo: doc.modo });
      // Revalidar também atualiza o payload: sem isso, corrigir os dados do
      // frete zerava as pendências mas o adaptador recebia o payload antigo.
      // Documento já autorizado/cancelado não muda (espelho do retorno).
      const atualizacao = { pendencias };
      if (!['autorizado', 'cancelado', 'cancelamento_solicitado'].includes(doc.status)) {
        atualizacao.payload = fiscalOp.montarPayload(doc.tipo, frete, dados || {}, empresa || {});
        atualizacao.payload_hash = fiscalDocs.hashCanonico(atualizacao.payload);
        atualizacao.responsavel = dados?.responsavel || doc.responsavel || null;
      }
      await supabase.from('fiscal_documentos').update(atualizacao).eq('id', doc.id).eq('empresa_id', req.empresa_id);
    }
    return res.json({ documento: { ...doc, pendencias }, pendencias,
      message: pendencias.length ? `${pendencias.length} pendência(s) restante(s).` : 'Sem pendências: pode enfileirar.' });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao revalidar documento fiscal.' }); }
});

router.post('/documentos/:id/contingencia', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    const atualizado = await transicionar(supabase, req, doc, 'contingencia', 'contingencia',
      String(req.body?.motivo || 'Contingência registrada pelo responsável fiscal.').slice(0, 500));
    notificarFiscal(req, 'Documento fiscal em contingência', atualizado.mensagem, doc.id);
    return res.json({ documento: atualizado, message: 'Contingência registrada. Reenfileire quando o ERP/emissor/órgão voltar.' });
  } catch (err) { if (!erro126(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao registrar contingência.' }); }
});

router.post('/documentos/:id/reenfileirar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: doc, error } = await supabase.from('fiscal_documentos').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!doc) return res.status(404).json({ message: 'Documento fiscal não encontrado.' });
    if ((doc.pendencias || []).length) return res.status(409).json({ message: 'Resolva as pendências fiscais antes de reenfileirar.', pendencias: doc.pendencias });
    const atualizado = await transicionar(supabase, req, doc, 'na_fila', 'reenfileirado', 'Documento reenfileirado pelo responsável fiscal.');
    return res.json({ documento: atualizado });
  } catch (err) { if (!erro126(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao reenfileirar documento fiscal.' }); }
});


// --- Pacote único de documentos ao motorista (app/push, WhatsApp/e-mail opcionais) ---
async function enviarPacoteMotorista(supabase, req, frete, canaisEntrada = {}) {
  const canais = fiscalPacote.normalizarCanais(canaisEntrada);
  const { data: docs } = await supabase.from('fiscal_documentos').select('*')
    .eq('empresa_id', req.empresa_id).eq('frete_id', frete.id).eq('status', 'autorizado');
  const doPacote = fiscalPacote.documentosDoPacote(docs || []);
  if (!doPacote.length) {
    const e = new Error('Nenhum documento autorizado neste frete para enviar ao motorista.'); e.statusCode = 409; throw e;
  }
  if (!frete.motorista_id) { const e = new Error('Frete sem motorista vinculado.'); e.statusCode = 409; throw e; }
  const extras = {};
  if (canais.email) {
    const { data: mot } = await supabase.from('usuarios').select('email,nome').eq('id', frete.motorista_id).maybeSingle();
    if (!mot?.email) extras.email = 'sem_email_motorista';
    else if (!emailService.habilitado()) extras.email = 'email_nao_configurado';
    else {
      const linhas = doPacote.map((d) => `${d.tipo.toUpperCase()} nº ${d.numero || '-'}${d.pdf_url ? ` PDF: ${d.pdf_url}` : ''}${d.xml_url ? ` XML: ${d.xml_url}` : ''}`).join('\n');
      const r = await emailService.enviarEmail({ para: mot.email,
        assunto: `Documentos do frete ${frete.origem} → ${frete.destino}`,
        texto: `Olá, ${mot.nome || 'motorista'}. Seguem os documentos fiscais do seu frete:\n${linhas}\nEles também estão no aplicativo, em Notificações.` });
      extras.email = r.enviado ? 'enviado' : 'falha_envio';
    }
  }
  if (canais.whatsapp) extras.whatsapp = 'pendente_conector_whatsapp_empresa';
  const { data: pacote, error } = await supabase.from('fiscal_pacotes_motorista').insert({
    empresa_id: req.empresa_id, frete_id: frete.id, motorista_id: frete.motorista_id,
    documento_ids: doPacote.map((d) => d.id), canais,
    status_entrega: fiscalPacote.statusInicial(canais, extras),
    criado_por: req.user?.uid || req.user?.id || null,
  }).select('*').single();
  if (error) throw error;
  if (canais.app) {
    await notificacaoService.criarParaUsuario(frete.motorista_id, {
      empresa_id: req.empresa_id, tipo: 'fiscal_pacote',
      titulo: 'Documentos do frete disponíveis',
      mensagem: `${doPacote.length} documento(s) fiscal(is) do frete ${frete.origem} → ${frete.destino}. Toque para ver e confirmar ciência.`,
      entidade_tipo: 'fiscal_pacote', entidade_id: pacote.id,
      metadata: { pacote_id: pacote.id, frete_id: frete.id, documentos: doPacote.map(fiscalPacote.resumoDocumento) },
      dedupe_key: `fiscal_pacote:${pacote.id}`,
    });
  }
  for (const d of doPacote) {
    await supabase.from('fiscal_documentos_eventos').insert({
      empresa_id: req.empresa_id, documento_id: d.id, tipo_evento: 'pacote_motorista',
      status_anterior: d.status, status_novo: d.status,
      mensagem: 'Documento incluído no pacote enviado ao motorista.',
      detalhes: { pacote_id: pacote.id, canais }, usuario_id: req.user?.uid || req.user?.id || null,
    });
  }
  return pacote;
}

router.post('/operacional/fretes/:id/pacote-motorista', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const frete = await carregarFreteFiscal(supabase, req.empresa_id, req.params.id);
    if (!frete) return res.status(404).json({ message: 'Frete não encontrado nesta empresa.' });
    const pacote = await enviarPacoteMotorista(supabase, req, frete, req.body?.canais || {});
    return res.status(201).json({ pacote, message: 'Pacote enviado ao motorista de uma vez (app/push). WhatsApp/e-mail seguem o status de entrega registrado.' });
  } catch (err) { if (!erro126(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao enviar pacote ao motorista.' }); }
});

router.get('/operacional/pacotes', verifyToken, verificarEmpresa, podeVerDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    let q = supabase.from('fiscal_pacotes_motorista').select('*').eq('empresa_id', req.empresa_id)
      .order('criado_em', { ascending: false }).limit(50);
    if (req.query.frete_id) q = q.eq('frete_id', String(req.query.frete_id));
    const { data, error } = await q; if (error) throw error;
    return res.json({ pacotes: data || [] });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao listar pacotes do motorista.' }); }
});

router.post('/operacional/pacotes/:id/reenviar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciarDocs, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const { data: antigo, error } = await supabase.from('fiscal_pacotes_motorista').select('*')
      .eq('empresa_id', req.empresa_id).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!antigo) return res.status(404).json({ message: 'Pacote não encontrado.' });
    const frete = await carregarFreteFiscal(supabase, req.empresa_id, antigo.frete_id);
    const pacote = await enviarPacoteMotorista(supabase, req, frete, req.body?.canais || antigo.canais || {});
    await supabase.from('fiscal_pacotes_motorista')
      .update({ reenvios: (antigo.reenvios || 0) + 1, atualizado_em: new Date().toISOString() })
      .eq('id', antigo.id).eq('empresa_id', req.empresa_id);
    return res.status(201).json({ pacote, message: 'Pacote reenviado ao motorista.' });
  } catch (err) { if (!erro126(res, err)) res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Erro ao reenviar pacote.' }); }
});

// App do motorista: inbox de pacotes + leitura/ciência.
router.get('/motorista/pacotes', verifyToken, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const uid = req.user.uid || req.user.id;
    const { data, error } = await supabase.from('fiscal_pacotes_motorista').select('*')
      .eq('motorista_id', uid).order('criado_em', { ascending: false }).limit(50);
    if (error) throw error;
    const pacotes = [];
    for (const pacote of data || []) {
      const { data: docs } = await supabase.from('fiscal_documentos').select('*')
        .eq('empresa_id', pacote.empresa_id).in('id', pacote.documento_ids || []);
      pacotes.push({ ...pacote, documentos: (docs || []).map(fiscalPacote.resumoDocumento) });
    }
    return res.json({ pacotes });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao carregar seus documentos.' }); }
});

router.post('/motorista/pacotes/:id/ciencia', verifyToken, async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    const uid = req.user.uid || req.user.id;
    const agora = new Date().toISOString();
    const { data, error } = await supabase.from('fiscal_pacotes_motorista')
      .update({ status: 'ciencia', lido_em: agora, ciencia_em: agora, atualizado_em: agora })
      .eq('id', req.params.id).eq('motorista_id', uid).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ message: 'Pacote não encontrado para este motorista.' });
    return res.json({ pacote: data, message: 'Ciência registrada. Boa viagem!' });
  } catch (err) { if (!erro126(res, err)) res.status(500).json({ message: 'Erro ao registrar ciência.' }); }
});

// Webhook ERP/emissor: HMAC SHA-256 do corpo bruto com webhook_secret da empresa.
router.post('/webhooks/:empresaId/:servico', async (req, res) => {
  const supabase = require('../config/supabase');
  try {
    if (!['fiscal_transporte','nfse_nacional','erp_empresa'].includes(req.params.servico)) return res.status(404).json({ message: 'Webhook não encontrado.' });
    const { data: linhas, error: erroLinha } = await supabase.from('empresa_integracoes_api').select('*')
      .eq('empresa_id', req.params.empresaId);
    if (erroLinha) throw comDominioSchema(erroLinha, 'integracoes');
    const bruta = (linhas || []).find((l) => l.servico === req.params.servico
      || (!l.servico && l.provedor === req.params.servico)) || null;
    const linha = normalizarLinhaEmpresa(null, bruta);
    if (bruta?.segredo_hash && !linha?.config?.webhook_secret) {
      return res.status(503).json({
        message: 'Segredo do webhook gravado só como hash não pode validar assinatura. Reinforme o segredo em Integrações de API.',
        codigo: 'segredo_integracao_requer_reentrada',
      });
    }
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
