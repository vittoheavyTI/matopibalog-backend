'use strict';

// Escopo de notificações (2026-12-14, pedido de Jordão): a caixa do
// super-admin é da PLATAFORMA (incidente/Saúde, escalonado, SLA estourando,
// ação do dono); o operacional de cada cliente fica na empresa dele, com
// resumo/agrupamento e filtros — sem spam. Cliente só vê a própria empresa
// (listagem já é por usuario_id; impersonação é só super-admin).
//
// Classificação determinística e reversível: nada é apagado. O que sai da
// visão padrão do super-admin continua acessível com ?escopo=operacional|todos
// e no feed agrupado da empresa impersonada.

const TIPOS_PLATAFORMA = new Set([
  'sistema',
  'incidente',
  'nova_empresa',
  'empresa_cadastrada',
  'suporte_escalado',
  'sla_escalado',
  'sla_estourado',
]);

function metadataDe(notificacao) {
  const m = notificacao?.metadata;
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

// 'plataforma' = exige/permite olhar do dono; 'operacional' = rotina da empresa.
function categoriaNotificacao(notificacao) {
  const meta = metadataDe(notificacao);
  const tipo = String(notificacao?.tipo || '');
  if (meta.escopo === 'plataforma' || meta.categoria === 'plataforma') return 'plataforma';
  if (meta.escopo === 'operacional' || meta.categoria === 'operacional') return 'operacional';
  if (meta.modulo === 'observabilidade') return 'plataforma';
  if (typeof meta.link === 'string' && meta.link.startsWith('/saude-operacao')) return 'plataforma';
  if (meta.escalado === true || meta.sla_estourado === true || meta.acao_super_admin === true) return 'plataforma';
  if (TIPOS_PLATAFORMA.has(tipo)) return 'plataforma';
  if (tipo.startsWith('plataforma_') || tipo.startsWith('assinatura_') || tipo.startsWith('incidente')) return 'plataforma';
  // Sem empresa e sem dono operacional: comunicado da plataforma.
  if (!notificacao?.empresa_id && tipo === 'comunicado') return 'plataforma';
  return 'operacional';
}

function ehPlataforma(notificacao) {
  return categoriaNotificacao(notificacao) === 'plataforma';
}

const ESCOPOS_VALIDOS = new Set(['plataforma', 'operacional', 'empresa', 'todos']);

// Escopo padrão: super-admin na própria conta vê plataforma; impersonando
// uma empresa vê o feed dela (agrupado); cliente/motorista vê o seu (empresa).
function resolverEscopoFiltro({ isSuperAdmin = false, impersonando = false, escopoInformado = null } = {}) {
  if (escopoInformado != null && escopoInformado !== '') {
    const escopo = String(escopoInformado).toLowerCase();
    return ESCOPOS_VALIDOS.has(escopo) ? escopo : null; // null = inválido (400)
  }
  if (isSuperAdmin && !impersonando) return 'plataforma';
  return 'empresa';
}

function normalizarTexto(valor) {
  return String(valor || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim();
}

// Filtros da caixa: escopo (categoria), tipo exato e busca livre (q) em
// título/mensagem/tipo, sem acento/caixa. Não filtra por empresa aqui: quem
// chama já restringiu usuario_id/empresa_id na consulta (tenant).
function filtrarNotificacoes(lista, { escopo = 'empresa', tipo = null, q = null } = {}) {
  const itens = Array.isArray(lista) ? lista : [];
  const busca = normalizarTexto(q);
  return itens.filter((n) => {
    if (escopo === 'plataforma' && categoriaNotificacao(n) !== 'plataforma') return false;
    if (escopo === 'operacional' && categoriaNotificacao(n) !== 'operacional') return false;
    if (tipo && String(n?.tipo || '') !== String(tipo)) return false;
    if (busca) {
      const texto = normalizarTexto(`${n?.titulo || ''} ${n?.mensagem || ''} ${n?.tipo || ''}`);
      if (!texto.includes(busca)) return false;
    }
    return true;
  });
}

// Agrupa o mesmo evento entregue a vários destinatários (feed da empresa
// impersonada: 1 frete = N admins = N linhas iguais) e repetições idênticas
// da mesma entidade. Representante = mais recente; lida só se todas lidas.
// Eventos distintos (entidade/tipo/texto diferentes) nunca se fundem.
function chaveGrupo(n) {
  const meta = metadataDe(n);
  // Observabilidade: cada janela de dedupe gerava uma linha com mensagem/
  // referencia_id únicos, então o sino nunca agrupava e o contador somava
  // janelas (ex.: 88 não lidas). O grupo é a rota/incidente (fingerprint);
  // o detalhe completo continua na Saúde da Operação.
  if (meta.modulo === 'observabilidade' && meta.fingerprint) {
    return `obs:${meta.fingerprint}`;
  }
  return [
    n?.empresa_id || '',
    n?.tipo || '',
    n?.referencia_tipo || '',
    n?.referencia_id || '',
    n?.titulo || '',
    n?.mensagem || '',
  ].join('|');
}

function agruparNotificacoes(lista) {
  const itens = Array.isArray(lista) ? lista : [];
  const grupos = new Map();
  for (const n of itens) {
    const chave = chaveGrupo(n);
    const atual = grupos.get(chave);
    if (!atual) {
      grupos.set(chave, {
        ...n,
        categoria: categoriaNotificacao(n),
        agrupadas: 1,
        nao_lidas_agrupadas: n?.lida ? 0 : 1,
      });
      continue;
    }
    atual.agrupadas += 1;
    if (!n?.lida) atual.nao_lidas_agrupadas += 1;
    atual.lida = atual.lida && Boolean(n?.lida);
    // Representante é a ocorrência mais recente do grupo.
    if (String(n?.created_at || '') > String(atual.created_at || '')) {
      const { agrupadas, nao_lidas_agrupadas, lida } = atual;
      Object.assign(atual, n, { categoria: categoriaNotificacao(n), agrupadas, nao_lidas_agrupadas, lida });
    }
  }
  return [...grupos.values()]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

// Contador do sino: grupos não lidos, não linhas — o mesmo evento para
// 5 admins conta 1, e operacional legado não infla a caixa do super-admin.
function contarGruposNaoLidos(lista) {
  return agruparNotificacoes((Array.isArray(lista) ? lista : []).filter((n) => !n?.lida)).length;
}

module.exports = {
  TIPOS_PLATAFORMA,
  categoriaNotificacao,
  ehPlataforma,
  resolverEscopoFiltro,
  filtrarNotificacoes,
  agruparNotificacoes,
  contarGruposNaoLidos,
};
