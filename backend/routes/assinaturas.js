'use strict';
const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { requireAnyPermission } = require('../middlewares/requirePermission');
const central = require('../services/assinaturas/central');
const { enviarEmail, statusEmailAssinaturas } = require('../services/emailService');
const cryptoHelper = require('../utils/integrationsCrypto');

// documents.view NAO basta: esta no baseline do Motorista/Financeiro/analista
// e liberava todos os envelopes da empresa (contratos + PII de signatarios).
// Central de Assinaturas e gestao documental: documents.manage ou admin.
const podeVer = requireAnyPermission(['documents.manage', 'company.settings.manage']);
const podeGerenciar = requireAnyPermission(['documents.manage', 'company.settings.manage']);
const db = () => require('../config/supabase');
const frontend = () => String(process.env.FRONTEND_URL || 'https://matopibalog.com.br').replace(/\/$/, '');
const linkAssinatura = (token) => `${frontend()}/assinar/${encodeURIComponent(token)}`;
const atorId = (req) => req.user?.uid || req.user?.id || null;

function erro125(res, err) {
  if (['42P01', 'PGRST202', 'PGRST205'].includes(err?.code)
    || /assinatura_(modelos|envelopes|signatarios|eventos)/.test(err?.message || '')) {
    res.status(503).json({ message: 'Central de assinaturas aguarda a migration 125.', codigo: 'migration_125_pendente' });
    return true;
  }
  return false;
}
function falhar(res, err, mensagem) {
  if (erro125(res, err)) return;
  console.error('[assinaturas]', err?.message || err);
  res.status(err?.statusCode || 500).json({ message: err?.statusCode ? err.message : mensagem, codigo: err?.codigo || undefined });
}
async function registrarEvento(supabase, envelope, tipo, mensagem, opcoes = {}) {
  const { data: ultimo } = await supabase.from('assinatura_eventos').select('hash_evento')
    .eq('envelope_id', envelope.id).order('criado_em', { ascending: false }).limit(1).maybeSingle();
  const base = {
    empresa_id: envelope.empresa_id, envelope_id: envelope.id,
    signatario_id: opcoes.signatario_id || null, tipo_evento: tipo,
    ator_tipo: opcoes.ator_tipo || 'sistema', ator_id: opcoes.ator_id || null,
    mensagem, detalhes: central.objetoSeguro(opcoes.detalhes || {}),
    provider_event_id: opcoes.provider_event_id || null,
    hash_anterior: ultimo?.hash_evento || null,
  };
  base.hash_evento = central.hashEvento(base.hash_anterior, { ...base, criado_em: new Date().toISOString() });
  const { data, error } = await supabase.from('assinatura_eventos').insert(base).select('*').single();
  if (error) throw error;
  return data;
}
async function carregarEnvelope(supabase, id, empresaId = null) {
  let q = supabase.from('assinatura_envelopes').select('*').eq('id', id);
  if (empresaId) q = q.eq('empresa_id', empresaId);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const [{ data: signatarios, error: e1 }, { data: eventos, error: e2 }] = await Promise.all([
    supabase.from('assinatura_signatarios').select('*').eq('envelope_id', id).order('ordem'),
    supabase.from('assinatura_eventos').select('*').eq('envelope_id', id).order('criado_em'),
  ]);
  if (e1) throw e1; if (e2) throw e2;
  return { envelope: data, signatarios: signatarios || [], eventos: eventos || [] };
}
function publicoSignatario(s, atual) {
  return {
    id: s.id, nome: s.nome, email: s.email, telefone: s.telefone, papel: s.papel,
    ordem: s.ordem, status: s.status, atual: !!atual && atual.id === s.id,
    assinado_em: s.assinado_em, recusado_em: s.recusado_em, motivo_recusa: s.motivo_recusa,
    nome_assinatura: s.nome_assinatura, ultimo_lembrete_em: s.ultimo_lembrete_em,
    lembretes_enviados: s.lembretes_enviados, provider_signing_url: s.provider_signing_url,
  };
}
function resposta(dados) {
  const atual = central.signatarioAtual(dados.signatarios);
  return {
    envelope: { ...dados.envelope, status: central.statusEnvelope(dados.envelope, dados.signatarios) },
    signatarios: dados.signatarios.map((s) => publicoSignatario(s, atual)),
    eventos: dados.eventos,
  };
}
async function enviarLink(signatario, envelope, token, assuntoPrefixo = 'Documento para assinatura') {
  return enviarEmail({
    para: signatario.email, assunto: `${assuntoPrefixo}: ${envelope.titulo}`,
    texto: `Olá, ${signatario.nome}.\n\nVocê tem um documento para revisar e assinar: ${envelope.titulo}.\nAcesse: ${linkAssinatura(token)}\nPrazo: ${new Date(envelope.expira_em).toLocaleString('pt-BR')}.\n\nSe não reconhece este pedido, recuse pelo link ou ignore esta mensagem.`,
  }, { usarSmtpSalvo: true, empresaId: envelope.empresa_id });
}
async function rotacionarToken(supabase, signatario, expiraEm, extras = {}) {
  const token = central.novoToken();
  const campos = { ...central.camposRotacaoToken(signatario, token, expiraEm), ...extras };
  let { error } = await supabase.from('assinatura_signatarios').update(campos).eq('id', signatario.id);
  if (error && /token_hash_anterior|PGRST204|42703/.test(`${error.code || ''} ${error.message || ''}`)) {
    // Migration 127 ainda não aplicada: rotaciona sem preservar o anterior.
    const { token_hash_anterior, ...semAnterior } = campos;
    ({ error } = await supabase.from('assinatura_signatarios').update(semAnterior).eq('id', signatario.id));
  }
  if (error) throw error;
  return token;
}
async function configAssinatura(supabase, empresaId) {
  const { data } = await supabase.from('empresa_integracoes_api').select('*')
    .eq('empresa_id', empresaId).eq('servico', 'assinatura_digital').maybeSingle();
  return data?.config || {};
}
async function tentarDocuSeal(supabase, dados, modelo) {
  const { envelope, signatarios } = dados;
  if (envelope.metodo !== 'docuseal_selfhost') return dados;
  const config = await configAssinatura(supabase, envelope.empresa_id);
  try {
    const token = config.token ? cryptoHelper.maybeDecryptIntegrationField('token', config.token, true) : null;
    const retorno = await central.criarSubmissaoDocuSeal({ config, token, modelo, envelope, signatarios });
    await supabase.from('assinatura_envelopes').update({
      provider: 'docuseal', provider_id: retorno.provider_id || null,
      provider_status: retorno.bruto_status || 'enviado', provider_erro: null,
      status: 'aguardando_assinaturas', atualizado_em: new Date().toISOString(),
    }).eq('id', envelope.id).eq('empresa_id', envelope.empresa_id);
    for (const externo of retorno.submitters) {
      const interno = signatarios.find((s) => s.email === externo.email);
      if (interno) await supabase.from('assinatura_signatarios').update({
        provider_submitter_id: externo.id, provider_signing_url: externo.signing_url,
        atualizado_em: new Date().toISOString(),
      }).eq('id', interno.id).eq('empresa_id', envelope.empresa_id);
    }
    await registrarEvento(supabase, envelope, 'provedor_enviado', 'Submissão criada no DocuSeal self-hosted.', {
      ator_tipo: 'provedor', detalhes: { provider_id: retorno.provider_id },
    });
  } catch (err) {
    await supabase.from('assinatura_envelopes').update({
      provider: 'docuseal', provider_status: 'erro', provider_erro: String(err.message).slice(0, 500),
      status: 'bloqueado_provedor', atualizado_em: new Date().toISOString(),
    }).eq('id', envelope.id).eq('empresa_id', envelope.empresa_id);
    await registrarEvento(supabase, envelope, 'provedor_erro', 'DocuSeal não aceitou a submissão; envelope preservado para correção/reenvio.', {
      ator_tipo: 'provedor', detalhes: { codigo: err.codigo || 'erro_provedor' },
    });
  }
  return carregarEnvelope(supabase, envelope.id, envelope.empresa_id);
}

// Diagnóstico seguro do canal de e-mail (OTP/convites): só booleanos/canal.
// Reutiliza Resend do ambiente/empresa ou SMTP salvo em Integrações.
router.get('/email-status', verifyToken, verificarEmpresa, podeGerenciar, async (req, res) => {
  res.json({ email: await statusEmailAssinaturas({ empresaId: req.empresa_id || null }) });
});
router.get('/modelos', verifyToken, verificarEmpresa, podeVer, async (req, res) => {
  try {
    if (!req.empresa_id) return res.json({ modelos: [], empresa_id: null });
    const { data, error } = await db().from('assinatura_modelos').select('*')
      .eq('empresa_id', req.empresa_id).order('nome').order('versao', { ascending: false });
    if (error) throw error;
    res.json({ modelos: data || [], empresa_id: req.empresa_id });
  } catch (err) { falhar(res, err, 'Erro ao listar modelos de assinatura.'); }
});
router.post('/modelos', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    if (!req.empresa_id) return res.status(400).json({ message: 'Selecione uma empresa.' });
    const { modelo, erros } = central.normalizarModelo(req.body || {});
    if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });
    const { data, error } = await db().from('assinatura_modelos')
      .insert({ ...modelo, empresa_id: req.empresa_id, criado_por: atorId(req) }).select('*').single();
    if (error) throw error;
    res.status(201).json({ modelo: data });
  } catch (err) { falhar(res, err, 'Erro ao criar modelo de assinatura.'); }
});
router.patch('/modelos/:id', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const { modelo, erros } = central.normalizarModelo(req.body || {});
    if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });
    const { data, error } = await db().from('assinatura_modelos')
      .update({ ...modelo, atualizado_em: new Date().toISOString() })
      .eq('id', req.params.id).eq('empresa_id', req.empresa_id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ message: 'Modelo não encontrado.' });
    res.json({ modelo: data });
  } catch (err) { falhar(res, err, 'Erro ao atualizar modelo de assinatura.'); }
});

router.get('/envelopes', verifyToken, verificarEmpresa, podeVer, async (req, res) => {
  try {
    let q = db().from('assinatura_envelopes').select('*').order('criado_em', { ascending: false }).limit(200);
    if (req.empresa_id) q = q.eq('empresa_id', req.empresa_id);
    else if (req.user.is_super_admin !== true) return res.json({ envelopes: [], empresa_id: null });
    if (req.query.status) q = q.eq('status', String(req.query.status));
    const { data, error } = await q;
    if (error) throw error;
    const ids = (data || []).map((e) => e.id);
    const { data: signatarios } = ids.length
      ? await db().from('assinatura_signatarios').select('*').in('envelope_id', ids).order('ordem')
      : { data: [] };
    const porEnvelope = new Map();
    for (const s of signatarios || []) {
      if (!porEnvelope.has(s.envelope_id)) porEnvelope.set(s.envelope_id, []);
      porEnvelope.get(s.envelope_id).push(s);
    }
    res.json({
      empresa_id: req.empresa_id || null,
      envelopes: (data || []).map((e) => resposta({ envelope: e, signatarios: porEnvelope.get(e.id) || [], eventos: [] })),
    });
  } catch (err) { falhar(res, err, 'Erro ao listar envelopes de assinatura.'); }
});

async function criarEnvelope(req, res, corpo) {
  const supabase = db();
  if (!req.empresa_id) return res.status(400).json({ message: 'Selecione uma empresa para criar o envelope.' });
  let modelo = null;
  if (corpo.modelo_id) {
    const { data, error } = await supabase.from('assinatura_modelos').select('*')
      .eq('id', corpo.modelo_id).eq('empresa_id', req.empresa_id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ message: 'Modelo não encontrado nesta empresa.' });
    modelo = data;
  }
  const { envelope, signatarios, erros } = central.normalizarEnvelope(corpo, modelo);
  if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });
  const { data: existente } = await supabase.from('assinatura_envelopes').select('*')
    .eq('empresa_id', req.empresa_id).eq('chave_idempotencia', envelope.chave_idempotencia).maybeSingle();
  if (existente) {
    if (existente.payload_hash !== envelope.payload_hash) {
      return res.status(409).json({ message: 'Chave de idempotência já usada com dados diferentes.' });
    }
    return res.json({ ...resposta(await carregarEnvelope(supabase, existente.id, req.empresa_id)), idempotente: true });
  }
  const { data: criado, error } = await supabase.from('assinatura_envelopes')
    .insert({ ...envelope, empresa_id: req.empresa_id, criado_por: atorId(req) }).select('*').single();
  if (error) throw error;
  const tokens = signatarios.map(() => central.novoToken());
  const linhas = signatarios.map((s, i) => ({
    ...s, empresa_id: req.empresa_id, envelope_id: criado.id,
    token_hash: central.hashSegredo(tokens[i]), token_expira_em: criado.expira_em,
  }));
  const { data: criados, error: erroSignatarios } = await supabase.from('assinatura_signatarios')
    .insert(linhas).select('*').order('ordem');
  if (erroSignatarios) throw erroSignatarios;
  await registrarEvento(supabase, criado, 'criado', 'Envelope criado e aguardando assinaturas na ordem definida.', {
    ator_tipo: 'usuario', ator_id: atorId(req), detalhes: { metodo: criado.metodo, nivel: criado.nivel, ambiente: criado.ambiente },
  });
  let dados = await carregarEnvelope(supabase, criado.id, req.empresa_id);
  dados = await tentarDocuSeal(supabase, dados, modelo);
  const atual = central.signatarioAtual(dados.signatarios);
  let envio = null;
  if (atual) {
    const indice = criados.findIndex((s) => s.id === atual.id);
    envio = await enviarLink(atual, dados.envelope, tokens[indice]);
    await registrarEvento(supabase, dados.envelope, envio.enviado ? 'convite_enviado' : 'convite_manual',
      envio.enviado ? 'Convite enviado ao signatário atual.' : 'Convite pronto para compartilhamento manual (e-mail não enviado).', {
        signatario_id: atual.id, ator_tipo: 'usuario', ator_id: atorId(req), detalhes: { motivo: envio.motivo || null, canal: envio.canal || null },
      });
    dados = await carregarEnvelope(supabase, criado.id, req.empresa_id);
  }
  return res.status(201).json({
    ...resposta(dados),
    links: dados.signatarios.map((s, i) => ({ signatario_id: s.id, nome: s.nome, email: s.email, ordem: s.ordem, link: linkAssinatura(tokens[i]) })),
    envio: central.resumoEnvioEmail(envio),
    message: envio?.enviado
      ? 'Envelope criado e convite enviado ao signatário atual.'
      : 'Envelope criado, mas o e-mail não foi enviado. Compartilhe o link manualmente somente com cada signatário.',
  });
}
router.post('/envelopes', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try { await criarEnvelope(req, res, req.body || {}); }
  catch (err) { falhar(res, err, 'Erro ao criar envelope de assinatura.'); }
});
router.post('/envelopes/teste', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const email = String(req.body?.email || req.user?.email || '').trim().toLowerCase();
    const nome = String(req.body?.nome || req.user?.nome || 'Signatário de teste').trim();
    await criarEnvelope(req, res, {
      titulo: 'Documento de teste — Central de Assinaturas',
      tipo: 'termo', ambiente: 'homologacao', expiracao_dias: 7, lembrete_horas: 24,
      documento_texto: 'DOCUMENTO DE TESTE DESCARTÁVEL\n\nEste documento serve somente para validar o fluxo da Central de Assinaturas do Matopiba Log: leitura, consentimento, código por e-mail, assinatura, testemunha, recusa, expiração, PDF com certificado e linha do tempo.\n\nNão produz efeito comercial, trabalhista ou jurídico real.',
      signatarios: [
        { nome, email, papel: 'signatario', ordem: 1 },
        { nome: `${nome} (testemunha de teste)`, email: email.replace('@', '+testemunha@'), papel: 'testemunha', ordem: 2 },
      ],
      chave_idempotencia: `teste-${req.empresa_id}-${Date.now()}`,
    });
  } catch (err) { falhar(res, err, 'Erro ao criar documento de teste.'); }
});
router.get('/envelopes/:id', verifyToken, verificarEmpresa, podeVer, async (req, res) => {
  try {
    const dados = await carregarEnvelope(db(), req.params.id, req.empresa_id || null);
    if (!dados || (req.user.is_super_admin !== true && dados.envelope.empresa_id !== req.empresa_id)) {
      return res.status(404).json({ message: 'Envelope não encontrado.' });
    }
    res.json(resposta(dados));
  } catch (err) { falhar(res, err, 'Erro ao carregar envelope.'); }
});
router.post('/envelopes/:id/lembrete', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const supabase = db();
    const dados = await carregarEnvelope(supabase, req.params.id, req.empresa_id);
    if (!dados) return res.status(404).json({ message: 'Envelope não encontrado.' });
    const status = central.statusEnvelope(dados.envelope, dados.signatarios);
    if (status !== 'aguardando_assinaturas') return res.status(409).json({ message: `Envelope ${status}; lembrete não aplicável.` });
    const atual = central.signatarioAtual(dados.signatarios);
    const token = await rotacionarToken(supabase, atual, dados.envelope.expira_em, {
      ultimo_lembrete_em: new Date().toISOString(), lembretes_enviados: (atual.lembretes_enviados || 0) + 1,
    });
    const envio = await enviarLink(atual, dados.envelope, token, 'Lembrete de assinatura');
    await registrarEvento(supabase, dados.envelope, 'lembrete', envio.enviado ? 'Lembrete enviado ao signatário atual.' : 'Novo link de lembrete gerado para compartilhamento manual.', {
      signatario_id: atual.id, ator_tipo: 'usuario', ator_id: atorId(req), detalhes: { motivo: envio.motivo || null, canal: envio.canal || null },
    });
    res.json({
      link: linkAssinatura(token), link_signatario: { signatario_id: atual.id, nome: atual.nome, email: atual.email, ordem: atual.ordem, papel: atual.papel, link: linkAssinatura(token) }, envio: central.resumoEnvioEmail(envio),
      message: envio.enviado ? 'Lembrete enviado. O novo link também está visível na central para copiar.' : 'E-mail não enviado. Novo link visível na central para compartilhar manualmente.',
      ...resposta(await carregarEnvelope(supabase, dados.envelope.id, req.empresa_id)),
    });
  } catch (err) { falhar(res, err, 'Erro ao enviar lembrete.'); }
});
router.post('/envelopes/:id/cancelar', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const supabase = db();
    const dados = await carregarEnvelope(supabase, req.params.id, req.empresa_id);
    if (!dados) return res.status(404).json({ message: 'Envelope não encontrado.' });
    if (['concluido', 'recusado', 'cancelado'].includes(dados.envelope.status)) {
      return res.status(409).json({ message: `Envelope já está ${dados.envelope.status}.` });
    }
    const motivo = String(req.body?.motivo || 'Cancelado pelo responsável da empresa.').slice(0, 500);
    await supabase.from('assinatura_envelopes').update({
      status: 'cancelado', cancelado_em: new Date().toISOString(), motivo_cancelamento: motivo,
      atualizado_em: new Date().toISOString(),
    }).eq('id', dados.envelope.id).eq('empresa_id', req.empresa_id);
    await supabase.from('assinatura_signatarios').update({ status: 'cancelado', atualizado_em: new Date().toISOString() })
      .eq('envelope_id', dados.envelope.id).eq('status', 'pendente');
    await registrarEvento(supabase, dados.envelope, 'cancelado', motivo, { ator_tipo: 'usuario', ator_id: atorId(req) });
    res.json(resposta(await carregarEnvelope(supabase, dados.envelope.id, req.empresa_id)));
  } catch (err) { falhar(res, err, 'Erro ao cancelar envelope.'); }
});
router.post('/envelopes/:id/reenviar-provedor', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const supabase = db();
    let dados = await carregarEnvelope(supabase, req.params.id, req.empresa_id);
    if (!dados) return res.status(404).json({ message: 'Envelope não encontrado.' });
    let modelo = null;
    if (dados.envelope.modelo_id) {
      const { data } = await supabase.from('assinatura_modelos').select('*').eq('id', dados.envelope.modelo_id).maybeSingle();
      modelo = data;
    }
    dados = await tentarDocuSeal(supabase, dados, modelo);
    res.json(resposta(dados));
  } catch (err) { falhar(res, err, 'Erro ao reenviar ao provedor.'); }
});
router.post('/processar-prazos', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, async (req, res) => {
  try {
    const supabase = db(); const agora = new Date();
    let q = supabase.from('assinatura_envelopes').select('*').eq('status', 'aguardando_assinaturas').limit(200);
    if (req.empresa_id) q = q.eq('empresa_id', req.empresa_id);
    const { data, error } = await q; if (error) throw error;
    let expirados = 0; let lembretesDevidos = 0;
    for (const envelope of data || []) {
      const dados = await carregarEnvelope(supabase, envelope.id, envelope.empresa_id);
      if (new Date(envelope.expira_em) <= agora) {
        await supabase.from('assinatura_envelopes').update({ status: 'expirado', atualizado_em: agora.toISOString() }).eq('id', envelope.id);
        await supabase.from('assinatura_signatarios').update({ status: 'expirado', atualizado_em: agora.toISOString() })
          .eq('envelope_id', envelope.id).eq('status', 'pendente');
        await registrarEvento(supabase, envelope, 'expirado', 'Envelope expirado sem conclusão.');
        expirados++;
      } else {
        const atual = central.signatarioAtual(dados.signatarios);
        const ultimo = atual?.ultimo_lembrete_em ? new Date(atual.ultimo_lembrete_em) : new Date(envelope.criado_em);
        if (atual && agora - ultimo >= envelope.lembrete_horas * 3600000) lembretesDevidos++;
      }
    }
    res.json({ expirados, lembretes_devidos: lembretesDevidos, message: 'Prazos processados. Lembretes devidos devem ser enviados pela central para gerar novo link seguro.' });
  } catch (err) { falhar(res, err, 'Erro ao processar prazos.'); }
});
router.get('/envelopes/:id/exportacao', verifyToken, verificarEmpresa, podeVer, async (req, res) => {
  try {
    const dados = await carregarEnvelope(db(), req.params.id, req.empresa_id || null);
    if (!dados || (req.user.is_super_admin !== true && dados.envelope.empresa_id !== req.empresa_id)) {
      return res.status(404).json({ message: 'Envelope não encontrado.' });
    }
    await registrarEvento(db(), dados.envelope, 'exportado', 'Pacote probatório exportado.', { ator_tipo: 'usuario', ator_id: atorId(req) });
    const atual = await carregarEnvelope(db(), dados.envelope.id, dados.envelope.empresa_id);
    res.setHeader('Content-Disposition', `attachment; filename="assinatura-${dados.envelope.id}.json"`);
    res.json({ exportado_em: new Date().toISOString(), ...resposta(atual), consentimento_texto: central.CONSENTIMENTO_TEXTO });
  } catch (err) { falhar(res, err, 'Erro ao exportar evidências.'); }
});
router.get('/envelopes/:id/pdf', verifyToken, verificarEmpresa, podeVer, async (req, res) => {
  try {
    const dados = await carregarEnvelope(db(), req.params.id, req.empresa_id || null);
    if (!dados || (req.user.is_super_admin !== true && dados.envelope.empresa_id !== req.empresa_id)) {
      return res.status(404).json({ message: 'Envelope não encontrado.' });
    }
    const pdf = central.gerarPdf({ ...dados.envelope, status: central.statusEnvelope(dados.envelope, dados.signatarios) }, dados.signatarios, dados.eventos);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="assinatura-${dados.envelope.id}.pdf"`);
    res.send(pdf);
  } catch (err) { falhar(res, err, 'Erro ao gerar PDF.'); }
});

async function porToken(token) {
  const supabase = db();
  const hash = central.hashSegredo(token);
  let { data: signatario, error } = await supabase.from('assinatura_signatarios').select('*')
    .eq('token_hash', hash).maybeSingle();
  if (error) throw error;
  if (!signatario) {
    const anterior = await supabase.from('assinatura_signatarios').select('*')
      .eq('token_hash_anterior', hash).maybeSingle();
    if (!anterior.error) signatario = anterior.data;
    else if (!/token_hash_anterior|PGRST204|42703/.test(`${anterior.error.code || ''} ${anterior.error.message || ''}`)) throw anterior.error;
  }
  if (!signatario) return null;
  const dados = await carregarEnvelope(supabase, signatario.envelope_id, signatario.empresa_id);
  return { ...dados, signatario: dados.signatarios.find((s) => s.id === signatario.id) };
}
function validarPublico(dados, res) {
  if (!dados) { res.status(404).json({ message: 'Link de assinatura inválido.' }); return false; }
  const status = central.statusEnvelope(dados.envelope, dados.signatarios);
  if (new Date(dados.signatario.token_expira_em) <= new Date() || status === 'expirado') {
    res.status(410).json({ message: 'Este link expirou. Peça um novo link à empresa.', status: 'expirado' }); return false;
  }
  return true;
}
router.get('/publico/:token', async (req, res) => {
  try {
    const dados = await porToken(req.params.token);
    if (!validarPublico(dados, res)) return;
    const atual = central.signatarioAtual(dados.signatarios);
    res.json({
      envelope: {
        id: dados.envelope.id, titulo: dados.envelope.titulo, tipo: dados.envelope.tipo,
        documento_texto: dados.envelope.documento_texto, documento_hash: dados.envelope.documento_hash,
        status: central.statusEnvelope(dados.envelope, dados.signatarios), expira_em: dados.envelope.expira_em,
        nivel: dados.envelope.nivel, metodo: dados.envelope.metodo, ambiente: dados.envelope.ambiente,
      },
      signatario: publicoSignatario(dados.signatario, atual),
      sua_vez: !!atual && atual.id === dados.signatario.id,
      consentimento_texto: central.CONSENTIMENTO_TEXTO,
      signatarios: dados.signatarios.map((s) => publicoSignatario(s, atual)),
    });
  } catch (err) { falhar(res, err, 'Erro ao abrir documento.'); }
});
router.post('/publico/:token/codigo', async (req, res) => {
  try {
    const dados = await porToken(req.params.token);
    if (!validarPublico(dados, res)) return;
    const atual = central.signatarioAtual(dados.signatarios);
    if (!atual || atual.id !== dados.signatario.id) return res.status(409).json({ message: 'Ainda não é a sua vez de assinar.' });
    const codigo = central.novoOtp();
    await db().from('assinatura_signatarios').update({
      otp_hash: central.hashSegredo(`${dados.signatario.id}:${codigo}`),
      otp_expira_em: new Date(Date.now() + 10 * 60000).toISOString(), otp_tentativas: 0,
      atualizado_em: new Date().toISOString(),
    }).eq('id', dados.signatario.id);
    const envio = await enviarEmail({
      para: dados.signatario.email, assunto: `Código de assinatura: ${dados.envelope.titulo}`,
      texto: `Seu código de assinatura é ${codigo}. Ele vale por 10 minutos.\nDocumento: ${dados.envelope.titulo}\nHash: ${dados.envelope.documento_hash}`,
    }, { usarSmtpSalvo: true, empresaId: dados.envelope.empresa_id });
    await registrarEvento(db(), dados.envelope, 'codigo_solicitado', envio.enviado ? 'Código enviado ao e-mail do signatário.' : 'Código gerado; e-mail não enviado.', {
      signatario_id: dados.signatario.id, ator_tipo: 'signatario', detalhes: { motivo: envio.motivo || null, canal: envio.canal || null },
    });
    const resumo = central.resumoEnvioEmail(envio);
    if (!resumo.enviado && dados.envelope.ambiente !== 'homologacao') {
      // Produção: falso sucesso proibido — 502 com enviado:false/motivo.
      return res.status(502).json({
        ...resumo,
        message: 'Não foi possível enviar o código ao seu e-mail. Tente novamente ou peça ajuda à empresa.',
      });
    }
    res.json({
      ...resumo,
      message: resumo.enviado
        ? 'Código enviado ao seu e-mail.'
        : 'E-mail não enviado nesta configuração. Use o código de teste exibido abaixo.',
      // Homologação: código de teste SEMPRE exibido. Aceite do provedor
      // (enviado:true) não prova entrega na caixa — sem fallback, o fluxo
      // de teste trava afirmando envio que o signatário nunca recebeu.
      // Produção nunca expõe código.
      ...(dados.envelope.ambiente === 'homologacao' ? { codigo_teste: codigo } : {}),
    });
  } catch (err) { falhar(res, err, 'Erro ao gerar código.'); }
});
async function validarOtp(dados, codigo) {
  const s = dados.signatario;
  if (!s.otp_hash || !s.otp_expira_em || new Date(s.otp_expira_em) <= new Date()) return 'Código expirado. Solicite outro.';
  if ((s.otp_tentativas || 0) >= 5) return 'Muitas tentativas. Solicite outro código.';
  const ok = central.compararHash(s.otp_hash, central.hashSegredo(`${s.id}:${String(codigo || '').trim()}`));
  if (!ok) {
    await db().from('assinatura_signatarios').update({ otp_tentativas: (s.otp_tentativas || 0) + 1 }).eq('id', s.id);
    return 'Código inválido.';
  }
  return null;
}
const hashesRequisicao = (req) => ({
  ip_hash: central.sha256(String(req.ip || req.headers['x-forwarded-for'] || '')),
  dispositivo_hash: central.sha256(String(req.headers['user-agent'] || '')),
});
router.post('/publico/:token/assinar', async (req, res) => {
  try {
    const dados = await porToken(req.params.token);
    if (!validarPublico(dados, res)) return;
    const atual = central.signatarioAtual(dados.signatarios);
    if (!atual || atual.id !== dados.signatario.id) return res.status(409).json({ message: 'Ainda não é a sua vez de assinar.' });
    if (req.body?.consentimento !== true) return res.status(400).json({ message: 'Confirme o consentimento para assinar.' });
    const nomeAssinatura = String(req.body?.nome_assinatura || '').trim().slice(0, 180);
    if (nomeAssinatura.length < 3) return res.status(400).json({ message: 'Digite seu nome completo como assinatura.' });
    const erroOtp = await validarOtp(dados, req.body?.codigo);
    if (erroOtp) return res.status(400).json({ message: erroOtp });
    const agora = new Date().toISOString();
    await db().from('assinatura_signatarios').update({
      status: 'assinado', nome_assinatura: nomeAssinatura, assinado_em: agora,
      consentimento_versao: central.CONSENTIMENTO_VERSAO, consentido_em: agora,
      otp_hash: null, otp_expira_em: null, ...hashesRequisicao(req), atualizado_em: agora,
    }).eq('id', dados.signatario.id);
    await registrarEvento(db(), dados.envelope, 'assinado', `${dados.signatario.nome} assinou (${dados.signatario.papel}).`, {
      signatario_id: dados.signatario.id, ator_tipo: 'signatario', detalhes: { consentimento_versao: central.CONSENTIMENTO_VERSAO },
    });
    let atualizado = await carregarEnvelope(db(), dados.envelope.id, dados.envelope.empresa_id);
    const proximo = central.signatarioAtual(atualizado.signatarios);
    let envioProximo = null;
    if (!proximo) {
      await db().from('assinatura_envelopes').update({ status: 'concluido', concluido_em: agora, atualizado_em: agora }).eq('id', dados.envelope.id);
      await registrarEvento(db(), dados.envelope, 'concluido', 'Todos os signatários e testemunhas concluíram.');
    } else {
      const token = await rotacionarToken(db(), proximo, dados.envelope.expira_em);
      envioProximo = await enviarLink(proximo, dados.envelope, token);
      await registrarEvento(db(), dados.envelope, envioProximo.enviado ? 'convite_enviado' : 'convite_manual',
        envioProximo.enviado ? 'Convite enviado ao próximo signatário.' : 'Próximo signatário aguardando compartilhamento manual do link.', {
          signatario_id: proximo.id, detalhes: { motivo: envioProximo.motivo || null },
        });
    }
    atualizado = await carregarEnvelope(db(), dados.envelope.id, dados.envelope.empresa_id);
    res.json({
      message: !proximo
        ? 'Documento concluído.'
        : (envioProximo?.enviado
          ? 'Assinatura registrada. O próximo signatário foi chamado por e-mail.'
          : 'Assinatura registrada. O próximo signatário aguarda compartilhamento manual do link (e-mail não enviado).'),
      ...(proximo ? { proximo_envio: central.resumoEnvioEmail(envioProximo) } : {}),
      ...resposta(atualizado),
    });
  } catch (err) { falhar(res, err, 'Erro ao assinar documento.'); }
});
router.post('/publico/:token/recusar', async (req, res) => {
  try {
    const dados = await porToken(req.params.token);
    if (!validarPublico(dados, res)) return;
    const atual = central.signatarioAtual(dados.signatarios);
    if (!atual || atual.id !== dados.signatario.id) return res.status(409).json({ message: 'Ainda não é a sua vez.' });
    const motivo = String(req.body?.motivo || '').trim().slice(0, 500);
    if (motivo.length < 3) return res.status(400).json({ message: 'Informe o motivo da recusa.' });
    const erroOtp = await validarOtp(dados, req.body?.codigo);
    if (erroOtp) return res.status(400).json({ message: erroOtp });
    const agora = new Date().toISOString();
    await db().from('assinatura_signatarios').update({
      status: 'recusado', recusado_em: agora, motivo_recusa: motivo, otp_hash: null, otp_expira_em: null,
      ...hashesRequisicao(req), atualizado_em: agora,
    }).eq('id', dados.signatario.id);
    await db().from('assinatura_envelopes').update({ status: 'recusado', atualizado_em: agora }).eq('id', dados.envelope.id);
    await registrarEvento(db(), dados.envelope, 'recusado', `${dados.signatario.nome} recusou: ${motivo}`, {
      signatario_id: dados.signatario.id, ator_tipo: 'signatario',
    });
    res.json({ message: 'Recusa registrada.', ...resposta(await carregarEnvelope(db(), dados.envelope.id, dados.envelope.empresa_id)) });
  } catch (err) { falhar(res, err, 'Erro ao registrar recusa.'); }
});
router.get('/publico/:token/pdf', async (req, res) => {
  try {
    const dados = await porToken(req.params.token);
    if (!dados) return res.status(404).json({ message: 'Link inválido.' });
    const pdf = central.gerarPdf({ ...dados.envelope, status: central.statusEnvelope(dados.envelope, dados.signatarios) }, dados.signatarios, dados.eventos);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="assinatura-${dados.envelope.id}.pdf"`);
    res.send(pdf);
  } catch (err) { falhar(res, err, 'Erro ao gerar PDF.'); }
});
router.post('/webhooks/docuseal/:empresa_id', async (req, res) => {
  try {
    const supabase = db();
    const config = await configAssinatura(supabase, req.params.empresa_id);
    const segredo = config.webhook_secret
      ? cryptoHelper.maybeDecryptIntegrationField('webhook_secret', config.webhook_secret, true) : null;
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    if (!central.verificarWebhookDocuSeal(raw, req.headers['x-docuseal-signature'], segredo)) {
      return res.status(401).json({ message: 'Assinatura do webhook inválida.' });
    }
    const evento = req.body || {};
    const externalId = evento.data?.external_id || evento.external_id || evento.data?.submission?.external_id;
    const providerEventId = String(evento.id || evento.event_id || `${evento.event_type || evento.type}:${externalId}:${evento.timestamp || ''}`);
    const { data: envelope } = await supabase.from('assinatura_envelopes').select('*')
      .eq('empresa_id', req.params.empresa_id).eq('id', externalId).maybeSingle();
    if (!envelope) return res.status(202).json({ message: 'Evento recebido sem envelope correspondente.' });
    const { data: duplicado } = await supabase.from('assinatura_eventos').select('id')
      .eq('empresa_id', req.params.empresa_id).eq('provider_event_id', providerEventId).maybeSingle();
    if (duplicado) return res.json({ message: 'Evento duplicado ignorado.', idempotente: true });
    await registrarEvento(supabase, envelope, 'webhook_docuseal', `Evento DocuSeal: ${evento.event_type || evento.type || 'desconhecido'}`, {
      ator_tipo: 'provedor', provider_event_id: providerEventId,
      detalhes: { tipo: evento.event_type || evento.type || null },
    });
    res.json({ message: 'Webhook registrado.' });
  } catch (err) { falhar(res, err, 'Erro no webhook DocuSeal.'); }
});

module.exports = router;
