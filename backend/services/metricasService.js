'use strict';

// Métricas reais mínimas (Frente C, 2026-12-19): agregações PURAS sobre
// fontes que já existem — sem migration, sem coleta nova, sem PII.
//   * Chamada de frete (migration 129): tempo de resposta da oferta é
//     responded_at - created_at; taxas por status; preenchimento.
//   * Rotas de escrita: operator_audit_events (migration 092) só grava
//     requisições que alteram estado — latência/erro são das ESCRITAS
//     auditadas, nunca da leitura (GET). Rotulado assim na tela.
//   * Incidentes: system_incidents (migration 102) só captura 5xx ou
//     lentidão — é o rabo da distribuição, não a latência normal da rota.
// As duas fontes de rota nunca são misturadas num número só.
// Saída só com contagens/tempos agregados: nenhum campo de pessoa,
// nenhum id; empresa_id entra apenas como filtro de escopo na rota.

const { normalizarPath } = require('./observabilidadeService');

const JANELAS_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};
const JANELA_PADRAO = '7d';

function normalizarJanela(janela) {
  return Object.prototype.hasOwnProperty.call(JANELAS_MS, janela) ? janela : JANELA_PADRAO;
}

function valoresValidos(valores) {
  return (Array.isArray(valores) ? valores : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
}

// Percentil nearest-rank: o menor valor tal que pelo menos p% da amostra
// fica abaixo ou igual a ele. Determinístico e honesto com amostra pequena.
function percentil(valores, p) {
  const ordenados = valoresValidos(valores);
  if (ordenados.length === 0) return null;
  const posto = Math.min(ordenados.length, Math.max(1, Math.ceil((p / 100) * ordenados.length)));
  return Math.round(ordenados[posto - 1]);
}

function resumirTempos(valoresMs) {
  const ordenados = valoresValidos(valoresMs);
  if (ordenados.length === 0) {
    return { n: 0, p50_ms: null, p95_ms: null, max_ms: null, media_ms: null };
  }
  const soma = ordenados.reduce((acc, v) => acc + v, 0);
  return {
    n: ordenados.length,
    p50_ms: percentil(ordenados, 50),
    p95_ms: percentil(ordenados, 95),
    max_ms: Math.round(ordenados[ordenados.length - 1]),
    media_ms: Math.round(soma / ordenados.length),
  };
}

function taxa(numerador, denominador) {
  if (!denominador) return null;
  return Math.round((numerador / denominador) * 10000) / 10000;
}

function diferencaMs(inicio, fim) {
  if (!inicio || !fim) return null;
  const ms = new Date(fim).getTime() - new Date(inicio).getTime();
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

const STATUS_OFERTA = ['aceita', 'recusada', 'expirada', 'perdida', 'cancelada', 'pendente'];
const STATUS_CHAMADA = ['aberta', 'preenchida', 'cancelada', 'expirada'];

// ofertas: [{ call_id, status, created_at, responded_at }]
// chamadas: [{ id, status, created_at }] — id/call_id só ligam as linhas;
// nunca aparecem na saída.
function agregarOfertas(ofertas, chamadas) {
  const listaOfertas = Array.isArray(ofertas) ? ofertas : [];
  const listaChamadas = Array.isArray(chamadas) ? chamadas : [];

  const porStatus = {};
  for (const status of STATUS_OFERTA) porStatus[status] = { n: 0, tempos: [] };
  for (const oferta of listaOfertas) {
    const balde = porStatus[oferta.status];
    if (!balde) continue;
    balde.n += 1;
    const tempo = diferencaMs(oferta.created_at, oferta.responded_at);
    if (tempo != null) balde.tempos.push(tempo);
  }
  const resolvidas = STATUS_OFERTA
    .filter((s) => s !== 'pendente')
    .reduce((acc, s) => acc + porStatus[s].n, 0);
  const ofertasPorStatus = {};
  for (const status of STATUS_OFERTA) {
    ofertasPorStatus[status] = {
      n: porStatus[status].n,
      // Pendente ainda não resolveu: taxa sobre resolvidas não se aplica.
      taxa_sobre_resolvidas: status === 'pendente' ? null : taxa(porStatus[status].n, resolvidas),
      tempos: resumirTempos(porStatus[status].tempos),
    };
  }

  const chamadasPorStatus = {};
  for (const status of STATUS_CHAMADA) chamadasPorStatus[status] = 0;
  for (const chamada of listaChamadas) {
    if (chamadasPorStatus[chamada.status] != null) chamadasPorStatus[chamada.status] += 1;
  }
  const encerradas = chamadasPorStatus.preenchida + chamadasPorStatus.expirada + chamadasPorStatus.cancelada;

  // Tempo até preencher (aprox.): do nascimento da chamada preenchida até o
  // último aceite que a fechou. Aproximação declarada — o fechamento exato
  // não é gravado como evento próprio.
  const ultimoAceitePorChamada = new Map();
  for (const oferta of listaOfertas) {
    if (oferta.status !== 'aceita' || !oferta.call_id || !oferta.responded_at) continue;
    const atual = ultimoAceitePorChamada.get(oferta.call_id);
    if (!atual || oferta.responded_at > atual) ultimoAceitePorChamada.set(oferta.call_id, oferta.responded_at);
  }
  const temposPreencher = [];
  for (const chamada of listaChamadas) {
    if (chamada.status !== 'preenchida') continue;
    const tempo = diferencaMs(chamada.created_at, ultimoAceitePorChamada.get(chamada.id));
    if (tempo != null) temposPreencher.push(tempo);
  }

  return {
    chamadas: {
      total: listaChamadas.length,
      por_status: chamadasPorStatus,
      encerradas,
      // Preenchidas sobre encerradas: chamada ainda aberta não entra nem
      // como sucesso nem como falha.
      taxa_preenchimento: taxa(chamadasPorStatus.preenchida, encerradas),
      ofertas_por_chamada: listaChamadas.length
        ? Math.round((listaOfertas.length / listaChamadas.length) * 100) / 100
        : null,
      tempo_ate_preencher_aprox: resumirTempos(temposPreencher),
    },
    ofertas: {
      total: listaOfertas.length,
      resolvidas,
      por_status: ofertasPorStatus,
    },
  };
}

// eventosAuditoria: [{ method, path, status_code, duration_ms }] (só escritas)
// incidentes: [{ kind, method, path, status_code, duration_ms }] (5xx/lentidão)
function agregarRotas(eventosAuditoria, incidentes, { limite = 20 } = {}) {
  const escritasPorRota = new Map();
  for (const evento of Array.isArray(eventosAuditoria) ? eventosAuditoria : []) {
    const metodo = String(evento.method || '-').toUpperCase().slice(0, 10);
    const rota = normalizarPath(evento.path);
    const chave = `${metodo} ${rota}`;
    let balde = escritasPorRota.get(chave);
    if (!balde) {
      balde = { metodo, rota, n: 0, erros_4xx: 0, erros_5xx: 0, tempos: [] };
      escritasPorRota.set(chave, balde);
    }
    balde.n += 1;
    const status = Number(evento.status_code) || 0;
    if (status >= 500) balde.erros_5xx += 1;
    else if (status >= 400) balde.erros_4xx += 1;
    if (evento.duration_ms != null) balde.tempos.push(evento.duration_ms);
  }
  const escritas = [...escritasPorRota.values()]
    .map((b) => ({
      metodo: b.metodo,
      rota: b.rota,
      n: b.n,
      erros_4xx: b.erros_4xx,
      erros_5xx: b.erros_5xx,
      taxa_erro: taxa(b.erros_4xx + b.erros_5xx, b.n),
      tempos: resumirTempos(b.tempos),
    }))
    .sort((a, b) => (b.tempos.p95_ms ?? -1) - (a.tempos.p95_ms ?? -1) || b.n - a.n)
    .slice(0, limite);

  const incidentesPorRota = new Map();
  for (const incidente of Array.isArray(incidentes) ? incidentes : []) {
    const metodo = String(incidente.method || '-').toUpperCase().slice(0, 10);
    const rota = normalizarPath(incidente.path);
    const chave = `${metodo} ${rota}`;
    let balde = incidentesPorRota.get(chave);
    if (!balde) {
      balde = { metodo, rota, n: 0, erro_5xx: 0, lentidao: 0, outros: 0, tempos: [] };
      incidentesPorRota.set(chave, balde);
    }
    balde.n += 1;
    if (incidente.kind === 'lentidao') balde.lentidao += 1;
    else if (incidente.kind === 'erro_5xx' || (Number(incidente.status_code) || 0) >= 500) balde.erro_5xx += 1;
    else balde.outros += 1;
    if (incidente.duration_ms != null) balde.tempos.push(incidente.duration_ms);
  }
  const incidentesAgregados = [...incidentesPorRota.values()]
    .map((b) => ({
      metodo: b.metodo,
      rota: b.rota,
      n: b.n,
      erro_5xx: b.erro_5xx,
      lentidao: b.lentidao,
      outros: b.outros,
      tempos: resumirTempos(b.tempos),
    }))
    .sort((a, b) => b.n - a.n || (b.tempos.p95_ms ?? -1) - (a.tempos.p95_ms ?? -1))
    .slice(0, limite);

  return { escritas, incidentes: incidentesAgregados };
}

module.exports = {
  JANELAS_MS,
  JANELA_PADRAO,
  normalizarJanela,
  percentil,
  resumirTempos,
  agregarOfertas,
  agregarRotas,
};
