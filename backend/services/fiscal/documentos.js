'use strict';
const crypto = require('crypto');

const TIPOS = ['nfe', 'cte', 'mdfe', 'nfse'];
const MODOS = ['erp_cliente', 'emissor_contratado', 'direto_orgaos', 'manual'];
const STATUS = [
  'rascunho', 'aguardando_responsavel', 'na_fila', 'enviando', 'aguardando_retorno',
  'autorizado', 'rejeitado', 'cancelamento_solicitado', 'cancelado',
  'contingencia', 'erro_temporario', 'erro_definitivo', 'bloqueado',
];
const TRANSICOES = {
  rascunho: ['aguardando_responsavel', 'na_fila', 'bloqueado'],
  aguardando_responsavel: ['na_fila', 'rascunho', 'bloqueado'],
  na_fila: ['enviando', 'bloqueado', 'contingencia'],
  // 'bloqueado': gate de produção/manual/direto responde bloqueado depois do
  // envio_iniciado; sem esta transição o documento travava em 'enviando'.
  enviando: ['aguardando_retorno', 'autorizado', 'rejeitado', 'erro_temporario', 'erro_definitivo', 'contingencia', 'bloqueado'],
  aguardando_retorno: ['autorizado', 'rejeitado', 'cancelado', 'erro_temporario', 'erro_definitivo', 'contingencia'],
  autorizado: ['cancelamento_solicitado'],
  rejeitado: ['rascunho', 'na_fila'],
  cancelamento_solicitado: ['cancelado', 'autorizado', 'erro_temporario', 'erro_definitivo'],
  cancelado: [],
  contingencia: ['na_fila', 'aguardando_retorno', 'autorizado', 'rejeitado', 'erro_definitivo'],
  erro_temporario: ['na_fila', 'contingencia', 'erro_definitivo'],
  erro_definitivo: ['rascunho'],
  bloqueado: ['rascunho', 'aguardando_responsavel', 'na_fila'],
};

function texto(v, max = 300) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function objetoSeguro(v, profundidade = 0) {
  if (profundidade > 6 || v == null) return v == null ? v : undefined;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => objetoSeguro(x, profundidade + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, valor] of Object.entries(v).slice(0, 200)) {
      if (/senha|password|secret|token|api[_-]?key|certificado.*(pfx|senha)|pfx/i.test(k)) continue;
      const limpo = objetoSeguro(valor, profundidade + 1);
      if (limpo !== undefined) out[String(k).slice(0, 80)] = limpo;
    }
    return out;
  }
  if (typeof v === 'string') return v.slice(0, 5000);
  if (['number', 'boolean'].includes(typeof v)) return v;
  return undefined;
}
function hashCanonico(valor) {
  const canonico = (v) => {
    if (Array.isArray(v)) return v.map(canonico);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonico(v[k])]));
    return v;
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonico(valor))).digest('hex');
}

function normalizarSolicitacao(entrada = {}, config = {}) {
  const erros = [];
  const tipo = texto(entrada.tipo, 20).toLowerCase();
  const modo = texto(entrada.modo || config.modo || 'manual', 40);
  const ambiente = texto(entrada.ambiente || config.ambiente || 'homologacao', 30);
  if (!TIPOS.includes(tipo)) erros.push('Tipo deve ser nfe, cte, mdfe ou nfse.');
  if (!MODOS.includes(modo)) erros.push('Modo de emissão inválido.');
  if (!['homologacao', 'producao'].includes(ambiente)) erros.push('Ambiente inválido.');
  const origemTipo = texto(entrada.origem_tipo || 'frete', 40);
  const origemId = texto(entrada.origem_id, 120);
  if (!origemId) erros.push('origem_id é obrigatório para rastreabilidade.');
  const payload = objetoSeguro(entrada.payload || {});
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) erros.push('payload fiscal deve ser um objeto.');
  const chave = texto(entrada.chave_idempotencia, 180) ||
    `${tipo}:${origemTipo}:${origemId}:${hashCanonico(payload || {}).slice(0, 24)}`;
  return {
    erros,
    documento: {
      tipo, modo, ambiente, origem_tipo: origemTipo, origem_id: origemId,
      frete_id: /^[0-9a-f-]{36}$/i.test(texto(entrada.frete_id, 40)) ? texto(entrada.frete_id, 40) : null,
      provedor: texto(entrada.provedor || config.provedor, 120) || null,
      responsavel: texto(entrada.responsavel || config.responsavel, 160) || null,
      responsavel_usuario_id: /^[0-9a-f-]{36}$/i.test(texto(entrada.responsavel_usuario_id, 40))
        ? texto(entrada.responsavel_usuario_id, 40) : null,
      chave_idempotencia: chave,
      payload_hash: hashCanonico(payload || {}),
      payload: payload || {},
    },
  };
}

function podeTransicionar(de, para) {
  return de === para || (TRANSICOES[de] || []).includes(para);
}

function gateEmissao(documento, config = {}, env = process.env) {
  if (documento.modo === 'manual') return { ok: false, codigo: 'manual', mensagem: 'Documento manual/contingência: registre o retorno do emissor externo.' };
  if (documento.modo === 'direto_orgaos') return { ok: false, codigo: 'direto_nao_implantado', mensagem: 'Integração direta com órgãos ainda não implantada; nenhum envio foi feito.' };
  if (documento.ambiente === 'producao' && env.FISCAL_EMISSAO_REAL_ENABLED !== 'true') {
    return { ok: false, codigo: 'producao_bloqueada', mensagem: 'Emissão fiscal real bloqueada por gate da plataforma.' };
  }
  if (documento.ambiente === 'producao' && config.emissao_real_liberada !== 'sim') {
    return { ok: false, codigo: 'empresa_nao_liberada', mensagem: 'Empresa ainda não liberada para emissão real após homologação.' };
  }
  return { ok: true };
}

function montarRequisicaoAdaptador(documento, config = {}, segredos = {}) {
  const base = texto(config.base_url, 500).replace(/\/$/, '');
  const caminho = texto(config.caminho_emissao || '/documentos-fiscais', 300);
  if (!/^https:\/\//.test(base)) throw Object.assign(new Error('URL base HTTPS da integração fiscal não configurada.'), { definitivo: true });
  const headers = { 'content-type': 'application/json', 'idempotency-key': documento.chave_idempotencia };
  const auth = texto(config.tipo_autenticacao || 'bearer', 30);
  if (auth === 'bearer' && segredos.token) headers.authorization = `Bearer ${segredos.token}`;
  if (auth === 'api_key' && segredos.api_key) headers['x-api-key'] = segredos.api_key;
  if (auth === 'basic' && segredos.token) headers.authorization = `Basic ${segredos.token}`;
  return {
    url: `${base}${caminho.startsWith('/') ? caminho : `/${caminho}`}`,
    init: {
      method: 'POST', headers,
      body: JSON.stringify({
        tipo: documento.tipo, ambiente: documento.ambiente, origem: {
          tipo: documento.origem_tipo, id: documento.origem_id, frete_id: documento.frete_id,
        },
        chave_idempotencia: documento.chave_idempotencia, payload: documento.payload,
      }),
    },
  };
}

function normalizarRetorno(corpo = {}, httpStatus = 200) {
  const bruto = texto(corpo.status || corpo.situacao || corpo.estado, 80).toLowerCase();
  const mapa = {
    autorizado: 'autorizado', autorizada: 'autorizado', approved: 'autorizado', issued: 'autorizado',
    rejeitado: 'rejeitado', rejeitada: 'rejeitado', denied: 'rejeitado', rejected: 'rejeitado',
    cancelado: 'cancelado', cancelada: 'cancelado', cancelled: 'cancelado', canceled: 'cancelado',
    processando: 'aguardando_retorno', pendente: 'aguardando_retorno', processing: 'aguardando_retorno',
    contingencia: 'contingencia', contingency: 'contingencia',
  };
  let status = mapa[bruto];
  if (!status) status = httpStatus >= 500 || httpStatus === 429 ? 'erro_temporario'
    : httpStatus >= 400 ? 'erro_definitivo' : 'aguardando_retorno';
  return {
    status,
    id_externo: texto(corpo.id_externo || corpo.id || corpo.documento_id, 180) || null,
    numero: texto(corpo.numero, 80) || null,
    serie: texto(corpo.serie, 40) || null,
    chave_acesso: texto(corpo.chave_acesso || corpo.chave, 80) || null,
    protocolo: texto(corpo.protocolo, 120) || null,
    xml_url: /^https:\/\//.test(texto(corpo.xml_url, 1000)) ? texto(corpo.xml_url, 1000) : null,
    pdf_url: /^https:\/\//.test(texto(corpo.pdf_url || corpo.danfe_url || corpo.dacte_url || corpo.damdfe_url, 1000))
      ? texto(corpo.pdf_url || corpo.danfe_url || corpo.dacte_url || corpo.damdfe_url, 1000) : null,
    mensagem: texto(corpo.mensagem || corpo.message || corpo.erro, 500) || null,
    retorno: objetoSeguro(corpo),
  };
}

async function executarAdaptador(documento, config, segredos, fetchImpl = global.fetch) {
  const gate = gateEmissao(documento, config);
  if (!gate.ok) return { status: 'bloqueado', mensagem: gate.mensagem, codigo: gate.codigo, retorno: {} };
  if ([config.provedor, config.adaptador].some((v) => texto(v, 80).toLowerCase() === 'simulador_matopiba')) {
    if (documento.ambiente !== 'homologacao') return { status: 'bloqueado', mensagem: 'Simulador só funciona em homologação.', retorno: {} };
    return {
      status: 'autorizado', id_externo: `sim-${documento.payload_hash.slice(0, 16)}`,
      numero: String(parseInt(documento.payload_hash.slice(0, 6), 16) % 900000 + 100000),
      serie: 'SIM', chave_acesso: null, protocolo: `SIM-${documento.payload_hash.slice(0, 12)}`,
      xml_url: null, pdf_url: null,
      mensagem: 'Documento simulado em homologação. Nenhum órgão ou ERP foi acionado.',
      retorno: { simulado: true },
    };
  }
  const req = montarRequisicaoAdaptador(documento, config, segredos);
  const resposta = await fetchImpl(req.url, { ...req.init, signal: AbortSignal.timeout(20000) });
  let corpo = {};
  try { corpo = await resposta.json(); } catch { corpo = { mensagem: 'Retorno não JSON do provedor.' }; }
  return normalizarRetorno(corpo, resposta.status);
}

function proximaTentativa(tentativas, agora = new Date()) {
  const minutos = Math.min(360, 2 ** Math.min(tentativas, 8));
  return new Date(agora.getTime() + minutos * 60000).toISOString();
}

function verificarWebhook(corpoBruto, assinatura, segredo) {
  if (!segredo || !assinatura) return false;
  const esperado = crypto.createHmac('sha256', segredo).update(corpoBruto).digest('hex');
  const recebido = String(assinatura).replace(/^sha256=/, '');
  return esperado.length === recebido.length &&
    crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recebido));
}

function validarProntidao(documento, contexto = {}) {
  const p = documento.payload || {};
  const pendencias = [];
  const exige = (ok, codigo, mensagem) => { if (!ok) pendencias.push({ codigo, mensagem }); };
  exige(!!contexto.empresa_cnpj, 'cnpj_empresa', 'CNPJ da empresa emissora não conferido.');
  exige(!!documento.responsavel || !!documento.responsavel_usuario_id, 'responsavel_fiscal', 'Defina o funcionário ou setor fiscal responsável.');
  if (['cte', 'mdfe'].includes(documento.tipo)) {
    exige(!!(p.tomador?.documento || p.tomador_documento), 'tomador', 'Tomador do serviço não estruturado.');
    exige(!!(p.carga?.descricao || p.carga_descricao), 'carga', 'Descrição/peso da carga não estruturados.');
    exige(!!(p.origem?.uf && p.destino?.uf), 'uf_origem_destino', 'UF de origem e destino não estruturadas.');
  }
  if (documento.tipo === 'nfe') exige(Array.isArray(p.itens) && p.itens.length > 0, 'itens', 'Itens da NF-e não informados.');
  if (documento.tipo === 'nfse') exige(!!(p.codigo_servico || contexto.codigo_servico), 'codigo_servico', 'Código nacional/municipal do serviço não informado.');
  if (documento.modo !== 'manual') exige(!!contexto.configurado, 'integracao', 'Integração fiscal da empresa não configurada.');
  return pendencias;
}

module.exports = {
  TIPOS, MODOS, STATUS, TRANSICOES, normalizarSolicitacao, podeTransicionar,
  gateEmissao, montarRequisicaoAdaptador, normalizarRetorno, executarAdaptador,
  proximaTentativa, verificarWebhook, objetoSeguro, hashCanonico, validarProntidao,
};
