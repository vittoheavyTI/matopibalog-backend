'use strict';
/**
 * NFS-e do SaaS Matopiba (E1) — FUNDAÇÃO SIMULADA, SOMENTE HOMOLOGAÇÃO.
 *
 * Domínio puro (sem banco, sem rede, sem rota): entidade jurídica emissora e
 * perfil fiscal versionados, elegibilidade billing -> nota, snapshot fiscal
 * imutável, rascunho de DPS, provedor simulador determinístico, outbox em
 * memória idempotente, reconciliação e cancelamento/substituição simulados.
 *
 * O que isto NÃO é:
 * - Não emite NFS-e real, não assina XML, não usa certificado, não chama
 *   órgão, emissor, ERP ou Asaas. XML/DANFSe/chave são sempre null.
 * - Não é a NFS-e do frete do cliente (E2, backend/services/fiscal): aqui a
 *   prestadora é a Matopiba e o tomador é a empresa assinante; origem
 *   "frete" é rejeitada para os dois domínios nunca se misturarem.
 * - Produção é bloqueada de forma fixa nesta fundação (NFSE-1..3 sem emissão
 *   real): nenhuma variável de ambiente destrava. Emissão real continua
 *   atrás de FISCAL_LEGAL_ENTITY_GATE e COMMERCIAL_PAID_GO_LIVE_GATE (V9),
 *   com decisão de entidade/CNAE/regime, trigger, código de serviço e
 *   provedor ainda pendentes do dono + contador.
 */
const crypto = require('crypto');

const AMBIENTE_PERMITIDO = 'homologacao';
const PROVEDOR_SIMULADOR = 'simulador_matopiba_saas';
const ORIGEM_TIPO = 'assinatura_saas';
const ROTULO_HOMOLOGACAO = 'HOMOLOGAÇÃO — NFS-e simulada do SaaS. Nenhum órgão, emissor, ERP ou Asaas foi acionado; não é documento fiscal.';

const REGIMES = ['simei', 'simples_nacional', 'lucro_presumido', 'lucro_real'];
const POLITICAS_TRIGGER = ['pagamento_confirmado', 'vencimento', 'competencia'];
const STATUS_FATURA_PAGA = ['paga', 'pago', 'paid', 'recebida', 'confirmada'];
const STATUS = [
  'rascunho', 'aguardando_dados', 'na_fila', 'enviando_simulacao',
  'autorizado_simulado', 'rejeitado_simulado',
  'cancelamento_solicitado_simulado', 'cancelado_simulado',
  'substituido_simulado', 'bloqueado', 'erro_temporario', 'erro_definitivo',
];
const TRANSICOES = {
  rascunho: ['aguardando_dados', 'na_fila', 'bloqueado'],
  aguardando_dados: ['rascunho', 'na_fila', 'bloqueado'],
  na_fila: ['enviando_simulacao', 'bloqueado'],
  enviando_simulacao: ['autorizado_simulado', 'rejeitado_simulado', 'erro_temporario', 'erro_definitivo', 'bloqueado'],
  autorizado_simulado: ['cancelamento_solicitado_simulado', 'substituido_simulado'],
  rejeitado_simulado: ['rascunho', 'na_fila'],
  cancelamento_solicitado_simulado: ['cancelado_simulado', 'autorizado_simulado', 'erro_temporario', 'erro_definitivo'],
  cancelado_simulado: [],
  substituido_simulado: [],
  bloqueado: ['rascunho', 'aguardando_dados'],
  erro_temporario: ['na_fila', 'erro_definitivo'],
  erro_definitivo: ['rascunho'],
};

const txt = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const soDigitos = (v) => String(v || '').replace(/\D/g, '');
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const centavos = (v) => { const n = num(v); return n === null ? null : Math.round(n * 100); };

function documentoValido(v) {
  const d = soDigitos(v);
  if (d.length === 11) {
    if (/^(\d)\1+$/.test(d)) return false;
    const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
  }
  if (d.length === 14) {
    if (/^(\d)\1+$/.test(d)) return false;
    const dv = (n) => { let s = 0; let p = n - 7; for (let i = 0; i < n; i++) { s += Number(d[i]) * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
    return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
  }
  return false;
}

function objetoSeguro(v, profundidade = 0) {
  if (profundidade > 6 || v == null) return v == null ? v : undefined;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => objetoSeguro(x, profundidade + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, valor] of Object.entries(v).slice(0, 200)) {
      if (/senha|password|secret|token|api[_-]?key|certificado|pfx/i.test(k)) continue;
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

function congelarProfundo(v) {
  if (v && typeof v === 'object') {
    for (const filho of Object.values(v)) congelarProfundo(filho);
    Object.freeze(v);
  }
  return v;
}

/**
 * Entidade jurídica emissora + perfil fiscal versionado (FISC-001/002/020).
 * Nada é hard-coded: sem entidade/perfil completos, a nota fica em
 * aguardando_dados com pendências nomeadas — nunca inventa CNPJ/regime.
 */
function normalizarPerfilFiscal(entrada = {}) {
  const pendencias = [];
  const exige = (ok, codigo, mensagem) => { if (!ok) pendencias.push({ codigo, mensagem }); };
  const entidade = entrada.entidade || {};
  const perfil = {
    entidade_id: txt(entidade.id, 80) || null,
    razao_social: txt(entidade.razao_social, 200) || null,
    cnpj: soDigitos(entidade.cnpj) || null,
    inscricao_municipal: txt(entidade.inscricao_municipal, 40) || null,
    municipio_ibge: soDigitos(entidade.municipio_ibge) || null,
    uf: txt(entidade.uf, 2).toUpperCase() || null,
    regime: txt(entrada.regime, 40).toLowerCase() || null,
    codigo_servico: txt(entrada.codigo_servico, 40) || null,
    descricao_servico: txt(entrada.descricao_servico, 500) || null,
    aliquota_iss: num(entrada.aliquota_iss),
    politica_trigger: txt(entrada.politica_trigger, 40).toLowerCase() || null,
    versao: Number.isInteger(entrada.versao) && entrada.versao > 0 ? entrada.versao : 1,
    vigente_desde: /^\d{4}-\d{2}-\d{2}$/.test(txt(entrada.vigente_desde, 10)) ? txt(entrada.vigente_desde, 10) : null,
  };
  exige(!!perfil.entidade_id, 'entidade_id', 'Entidade jurídica emissora não definida (decisão do dono/contador).');
  exige(!!perfil.razao_social, 'entidade_razao_social', 'Razão social da entidade emissora não informada.');
  exige(perfil.cnpj !== null && perfil.cnpj.length === 14 && documentoValido(perfil.cnpj),
    'entidade_cnpj', 'CNPJ da entidade emissora ausente ou inválido.');
  exige(perfil.municipio_ibge !== null && perfil.municipio_ibge.length === 7,
    'entidade_municipio_ibge', 'Município IBGE (7 dígitos) da entidade emissora não informado.');
  exige(REGIMES.includes(perfil.regime), 'regime', 'Regime fiscal não definido ou inválido (SIMEI/Simples/presumido/real).');
  exige(!!perfil.codigo_servico, 'codigo_servico', 'Código de serviço municipal/nacional não definido.');
  exige(!!perfil.descricao_servico, 'descricao_servico', 'Descrição do serviço SaaS não definida.');
  exige(POLITICAS_TRIGGER.includes(perfil.politica_trigger),
    'politica_trigger', 'Política de trigger não decidida (pagamento confirmado × vencimento × competência).');
  if (perfil.aliquota_iss !== null) {
    exige(perfil.aliquota_iss >= 0 && perfil.aliquota_iss <= 100,
      'aliquota_iss', 'Alíquota de ISS fora da faixa 0–100%.');
  }
  return { perfil: congelarProfundo(perfil), pendencias };
}

/**
 * Elegibilidade de um evento de billing (fatura/assinatura) para gerar nota.
 * Só fatura paga gera nota na política pagamento_confirmado; nas demais, o
 * evento precisa declarar o fato gerador correspondente. Valor em centavos
 * para reconciliação exata, sem float.
 */
function avaliarElegibilidade(evento = {}, perfil = {}) {
  const pendencias = [];
  const exige = (ok, codigo, mensagem) => { if (!ok) pendencias.push({ codigo, mensagem }); };
  const origemTipo = txt(evento.origem_tipo || ORIGEM_TIPO, 40);
  exige(origemTipo === ORIGEM_TIPO, 'origem_tipo',
    'Origem deve ser assinatura_saas; NFS-e de frete é outro domínio (E2).');
  exige(!!txt(evento.fatura_id, 120), 'fatura_id', 'fatura_id é obrigatório para rastreabilidade.');
  exige(!!txt(evento.empresa_id, 120), 'empresa_id', 'empresa_id (tomadora) é obrigatório.');
  exige(/^\d{4}-\d{2}$/.test(txt(evento.competencia, 7)), 'competencia', 'Competência deve ser AAAA-MM.');
  const valorCentavos = centavos(evento.valor);
  exige(valorCentavos !== null && valorCentavos > 0, 'valor', 'Valor da receita SaaS deve ser positivo.');
  const tomador = evento.tomador || {};
  exige(!!txt(tomador.nome, 200), 'tomador_nome', 'Nome/razão social da tomadora não informado.');
  exige(documentoValido(tomador.documento), 'tomador_documento', 'CPF/CNPJ da tomadora ausente ou inválido.');
  const statusFatura = txt(evento.status_fatura, 40).toLowerCase();
  if (perfil.politica_trigger === 'pagamento_confirmado') {
    exige(STATUS_FATURA_PAGA.includes(statusFatura), 'fatura_nao_paga',
      'Política pagamento_confirmado: fatura ainda não paga não gera nota.');
  } else if (perfil.politica_trigger === 'vencimento') {
    exige(/^\d{4}-\d{2}-\d{2}$/.test(txt(evento.vencimento, 10)), 'vencimento',
      'Política vencimento: data de vencimento não informada.');
  } else if (perfil.politica_trigger === 'competencia') {
    exige(!!txt(evento.competencia, 7), 'competencia', 'Política competência: competência não informada.');
  }
  return { elegivel: pendencias.length === 0, pendencias, valor_centavos: valorCentavos };
}

/** Chave determinística: mesma fatura+competência+entidade nunca duplica. */
function chaveIdempotencia({ entidade_id, fatura_id, competencia }) {
  return `nfse-saas:${txt(entidade_id, 80)}:${txt(fatura_id, 120)}:${txt(competencia, 7)}`;
}

/**
 * Monta a solicitação simulada com snapshot fiscal imutável (prestadora,
 * tomadora, serviço, valores, perfil+versão). Segredos são descartados.
 */
function montarSolicitacao(evento = {}, perfilEntrada = {}, opcoes = {}) {
  const { perfil, pendencias: pendPerfil } = normalizarPerfilFiscal(perfilEntrada);
  const { pendencias: pendEvento, valor_centavos } = avaliarElegibilidade(evento, perfil);
  const pendencias = [...pendPerfil, ...pendEvento];
  const ambiente = txt(opcoes.ambiente || AMBIENTE_PERMITIDO, 30).toLowerCase();
  const provedor = txt(opcoes.provedor || PROVEDOR_SIMULADOR, 80).toLowerCase();
  const deducoesCentavos = centavos(evento.deducoes) || 0;
  const baseCentavos = valor_centavos === null ? null : Math.max(0, valor_centavos - deducoesCentavos);
  const issEstimadoCentavos = baseCentavos !== null && perfil.aliquota_iss !== null
    ? Math.round(baseCentavos * perfil.aliquota_iss / 100) : null;
  const snapshot = congelarProfundo(objetoSeguro({
    rotulo: ROTULO_HOMOLOGACAO,
    prestadora: {
      entidade_id: perfil.entidade_id, razao_social: perfil.razao_social, cnpj: perfil.cnpj,
      inscricao_municipal: perfil.inscricao_municipal, municipio_ibge: perfil.municipio_ibge, uf: perfil.uf,
    },
    perfil_fiscal: {
      regime: perfil.regime, codigo_servico: perfil.codigo_servico,
      descricao_servico: perfil.descricao_servico, aliquota_iss: perfil.aliquota_iss,
      politica_trigger: perfil.politica_trigger, versao: perfil.versao, vigente_desde: perfil.vigente_desde,
    },
    tomadora: {
      empresa_id: txt(evento.empresa_id, 120) || null,
      nome: txt(evento.tomador?.nome, 200) || null,
      documento: soDigitos(evento.tomador?.documento) || null,
      email: txt(evento.tomador?.email, 200) || null,
    },
    receita: {
      origem_tipo: ORIGEM_TIPO,
      fatura_id: txt(evento.fatura_id, 120) || null,
      assinatura_id: txt(evento.assinatura_id, 120) || null,
      competencia: txt(evento.competencia, 7) || null,
      status_fatura: txt(evento.status_fatura, 40).toLowerCase() || null,
      valor_centavos, deducoes_centavos: deducoesCentavos, base_calculo_centavos: baseCentavos,
      iss_estimado_centavos: issEstimadoCentavos,
      iss_rotulo: issEstimadoCentavos === null ? null : 'estimativa de homologação, sem valor fiscal',
    },
  }));
  const documento = {
    tipo: 'nfse_saas',
    ambiente, provedor,
    origem_tipo: ORIGEM_TIPO,
    fatura_id: snapshot.receita.fatura_id,
    empresa_id: snapshot.tomadora.empresa_id,
    competencia: snapshot.receita.competencia,
    chave_idempotencia: chaveIdempotencia({
      entidade_id: perfil.entidade_id || 'sem-entidade',
      fatura_id: snapshot.receita.fatura_id || 'sem-fatura',
      competencia: snapshot.receita.competencia || 'sem-competencia',
    }),
    snapshot,
    snapshot_hash: hashCanonico(snapshot),
    pendencias,
    status: pendencias.length ? 'aguardando_dados' : 'rascunho',
    simulado: true,
    numero: null, serie: null, protocolo: null,
    chave_acesso: null, xml_url: null, pdf_url: null, danfse_url: null,
    mensagem: ROTULO_HOMOLOGACAO,
  };
  return documento;
}

/**
 * Gate fixo da fundação: só homologação + simulador. Ambiente de produção ou
 * provedor real retornam bloqueado mesmo com qualquer env ligada — destravar
 * exige código novo atrás dos gates V9, não configuração.
 */
function gateSimulacao(documento = {}, env = process.env) {
  if (documento.ambiente !== AMBIENTE_PERMITIDO) {
    return { ok: false, codigo: 'producao_bloqueada', mensagem: 'NFS-e do SaaS: produção bloqueada (FISCAL_LEGAL_ENTITY_GATE e COMMERCIAL_PAID_GO_LIVE_GATE fechados). Nenhuma emissão foi feita.' };
  }
  if (documento.provedor !== PROVEDOR_SIMULADOR) {
    return { ok: false, codigo: 'provedor_real_nao_implantado', mensagem: 'Provedor real de NFS-e do SaaS não implantado/contratado nesta fundação; só o simulador de homologação roda.' };
  }
  if (env && (env.NFSE_SAAS_EMISSAO_REAL_ENABLED === 'true' || env.FISCAL_EMISSAO_REAL_ENABLED === 'true')) {
    // Env ligada NÃO destrava produção aqui; em homologação apenas registra.
    return { ok: true, aviso: 'Flag de emissão real ignorada nesta fundação simulada.' };
  }
  return { ok: true };
}

function podeTransicionar(de, para) {
  return de === para || (TRANSICOES[de] || []).includes(para);
}

function transicionar(documento, para, motivo = null) {
  if (!podeTransicionar(documento.status, para)) {
    throw Object.assign(new Error(`Transição NFS-e SaaS inválida: ${documento.status} -> ${para}`), { codigo: 'transicao_invalida' });
  }
  return { ...documento, status: para, motivo_transicao: txt(motivo, 300) || null };
}

/**
 * Rascunho de DPS (Declaração de Prestação de Serviço) para homologação:
 * estrutura de dados conferível, sem assinatura e sem transmissão. Não é o
 * leiaute oficial validado — isso é etapa do adapter real (NFSE-2+).
 */
function montarDpsSimulada(documento) {
  const s = documento.snapshot;
  return congelarProfundo({
    rotulo: ROTULO_HOMOLOGACAO,
    tipo: 'dps_simulada_homologacao',
    assinada: false,
    transmitida: false,
    ambiente: AMBIENTE_PERMITIDO,
    prestadora: s.prestadora,
    tomadora: s.tomadora,
    servico: {
      codigo_servico: s.perfil_fiscal.codigo_servico,
      descricao: s.perfil_fiscal.descricao_servico,
      competencia: s.receita.competencia,
    },
    valores: {
      valor_servico_centavos: s.receita.valor_centavos,
      deducoes_centavos: s.receita.deducoes_centavos,
      base_calculo_centavos: s.receita.base_calculo_centavos,
      aliquota_iss: s.perfil_fiscal.aliquota_iss,
      iss_estimado_centavos: s.receita.iss_estimado_centavos,
    },
    chave_idempotencia: documento.chave_idempotencia,
    snapshot_hash: documento.snapshot_hash,
  });
}

/**
 * Provedor simulador determinístico: mesmo snapshot -> mesmo número/protocolo
 * SIM. Nunca devolve chave/XML/DANFSe (não existem em homologação simulada).
 */
function executarSimulador(documento, env = process.env) {
  const gate = gateSimulacao(documento, env);
  if (!gate.ok) return { status: 'bloqueado', codigo: gate.codigo, mensagem: gate.mensagem, simulado: true, retorno: {} };
  if (documento.pendencias && documento.pendencias.length) {
    return {
      status: 'aguardando_dados', codigo: 'pendencias',
      mensagem: `Dados fiscais pendentes: ${documento.pendencias.map((p) => p.codigo).join(', ')}.`,
      simulado: true, retorno: {},
    };
  }
  const h = documento.snapshot_hash;
  return {
    status: 'autorizado_simulado',
    id_externo: `sim-saas-${h.slice(0, 16)}`,
    numero: String(parseInt(h.slice(0, 6), 16) % 900000 + 100000),
    serie: 'SIM',
    protocolo: `SIM-SAAS-${h.slice(0, 12)}`,
    chave_acesso: null, xml_url: null, pdf_url: null, danfse_url: null,
    mensagem: ROTULO_HOMOLOGACAO,
    simulado: true,
    dps: montarDpsSimulada(documento),
    retorno: { simulado: true, homologacao: true },
  };
}

/** Aplica o retorno do simulador respeitando a máquina de estados. */
function processarSimulacao(documento, env = process.env) {
  let doc = documento.status === 'rascunho' ? transicionar(documento, 'na_fila') : documento;
  if (doc.status === 'na_fila') doc = transicionar(doc, 'enviando_simulacao');
  const retorno = executarSimulador(doc, env);
  if (!podeTransicionar(doc.status, retorno.status)) return { documento: doc, retorno };
  const atualizado = {
    ...transicionar(doc, retorno.status, retorno.mensagem),
    numero: retorno.numero || null, serie: retorno.serie || null,
    protocolo: retorno.protocolo || null, id_externo: retorno.id_externo || null,
    chave_acesso: null, xml_url: null, pdf_url: null, danfse_url: null,
    mensagem: retorno.mensagem,
  };
  return { documento: atualizado, retorno };
}

function proximaTentativa(tentativas, agora = new Date()) {
  const minutos = Math.min(360, 2 ** Math.min(tentativas, 8));
  return new Date(agora.getTime() + minutos * 60000).toISOString();
}

/**
 * Outbox em memória (homologação/testes): dedupe pela chave de idempotência,
 * lease simples e backoff. Persistência real é migration futura atrás de
 * gate — nenhuma DDL nesta fundação.
 */
function criarOutboxMemoria() {
  const itens = new Map();
  return {
    enfileirar(documento) {
      const existente = itens.get(documento.chave_idempotencia);
      if (existente) return { item: existente, duplicado: true };
      const item = {
        chave_idempotencia: documento.chave_idempotencia,
        documento, tentativas: 0, lease_ate: null, proxima_tentativa_em: null,
        criado_em: new Date().toISOString(),
      };
      itens.set(item.chave_idempotencia, item);
      return { item, duplicado: false };
    },
    reivindicar(chave, leaseSegundos = 60, agora = new Date()) {
      const item = itens.get(chave);
      if (!item) return null;
      if (item.lease_ate && new Date(item.lease_ate) > agora) return null;
      if (item.proxima_tentativa_em && new Date(item.proxima_tentativa_em) > agora) return null;
      item.tentativas += 1;
      item.lease_ate = new Date(agora.getTime() + leaseSegundos * 1000).toISOString();
      return item;
    },
    concluir(chave, documentoAtualizado) {
      const item = itens.get(chave);
      if (!item) return null;
      item.documento = documentoAtualizado;
      item.lease_ate = null;
      item.proxima_tentativa_em = documentoAtualizado.status === 'erro_temporario'
        ? proximaTentativa(item.tentativas) : null;
      return item;
    },
    obter(chave) { return itens.get(chave) || null; },
    tamanho() { return itens.size; },
  };
}

/**
 * Reconciliação billing x nota simulada: divergência de valor/competência/
 * tomadora ou nota ausente/duplicada vira pendência nomeada, nunca ajuste
 * silencioso.
 */
function reconciliar(evento = {}, documentos = []) {
  const divergencias = [];
  const daFatura = documentos.filter((d) => d.fatura_id === txt(evento.fatura_id, 120));
  if (daFatura.length === 0) divergencias.push({ codigo: 'nota_ausente', mensagem: 'Fatura sem NFS-e simulada correspondente.' });
  if (daFatura.length > 1) divergencias.push({ codigo: 'nota_duplicada', mensagem: 'Mais de uma NFS-e para a mesma fatura.' });
  const doc = daFatura[0];
  if (doc) {
    if (doc.snapshot.receita.valor_centavos !== centavos(evento.valor)) {
      divergencias.push({ codigo: 'valor_divergente', mensagem: 'Valor da nota difere do valor da fatura.' });
    }
    if (doc.competencia !== txt(evento.competencia, 7)) {
      divergencias.push({ codigo: 'competencia_divergente', mensagem: 'Competência da nota difere da fatura.' });
    }
    if (doc.snapshot.tomadora.documento !== soDigitos(evento.tomador?.documento)) {
      divergencias.push({ codigo: 'tomadora_divergente', mensagem: 'Documento da tomadora difere do cadastro da fatura.' });
    }
  }
  return { conciliado: divergencias.length === 0, divergencias };
}

/** Cancelamento simulado: exige autorizado_simulado + motivo; nada é apagado. */
function solicitarCancelamentoSimulado(documento, motivo) {
  if (!txt(motivo, 300)) {
    throw Object.assign(new Error('Motivo do cancelamento é obrigatório.'), { codigo: 'motivo_obrigatorio' });
  }
  return transicionar(documento, 'cancelamento_solicitado_simulado', motivo);
}

function confirmarCancelamentoSimulado(documento) {
  return transicionar(documento, 'cancelado_simulado', 'Cancelamento simulado em homologação; nenhum órgão acionado.');
}

/**
 * Substituição simulada: original vira substituido_simulado e a nova nota
 * nasce vinculada (substitui_chave), com snapshot novo — histórico preservado.
 */
function substituirSimulado(documento, eventoCorrigido, perfilEntrada, motivo) {
  if (!txt(motivo, 300)) {
    throw Object.assign(new Error('Motivo da substituição é obrigatório.'), { codigo: 'motivo_obrigatorio' });
  }
  const original = transicionar(documento, 'substituido_simulado', motivo);
  const nova = {
    ...montarSolicitacao(eventoCorrigido, perfilEntrada, { ambiente: documento.ambiente, provedor: documento.provedor }),
    substitui_chave: documento.chave_idempotencia,
    motivo_substituicao: txt(motivo, 300),
  };
  // Nova nota da mesma fatura precisa de chave própria, senão o outbox a
  // trataria como duplicata da original substituída.
  nova.chave_idempotencia = `${nova.chave_idempotencia}:sub:${nova.snapshot_hash.slice(0, 12)}`;
  return { original, nova };
}

module.exports = {
  AMBIENTE_PERMITIDO, PROVEDOR_SIMULADOR, ORIGEM_TIPO, ROTULO_HOMOLOGACAO,
  REGIMES, POLITICAS_TRIGGER, STATUS, TRANSICOES,
  documentoValido, objetoSeguro, hashCanonico,
  normalizarPerfilFiscal, avaliarElegibilidade, chaveIdempotencia,
  montarSolicitacao, gateSimulacao, podeTransicionar, transicionar,
  montarDpsSimulada, executarSimulador, processarSimulacao,
  proximaTentativa, criarOutboxMemoria, reconciliar,
  solicitarCancelamentoSimulado, confirmarCancelamentoSimulado, substituirSimulado,
};
