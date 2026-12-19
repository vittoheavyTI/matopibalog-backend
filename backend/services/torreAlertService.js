'use strict';

// Lote 6 / Torre lote 3 (2026-12-14) — motor de alertas com ciência e
// escalonamento S1–S4 (desenho matopiba-torre-controle-desenho-2026-12-14).
// Regras editáveis SÓ pelo super-admin (rota); padrões nascem prontos.
// Ciência ≠ resolução ≠ lida: ciência para a repetição daquele degrau;
// resolução real encerra. Autor nunca é notificado da própria ação.
// Funções puras de decisão; I/O fica na rota/job. Exceção: a listagem de
// alertas abertos recebe o client do banco injetado (listarAlertasAbertos),
// para a paginação com recorte de unidade ser testável sem ambiente.

const {
  precisaRecorteUnidade, podeAcessarUnidadeNoRecorte,
} = require('./operationalScopeDomainService');

const SEVERIDADES = Object.freeze(['S1', 'S2', 'S3', 'S4']);

// Regras padrão semeadas na migration 108 (mesmos valores aqui = fallback
// quando a tabela ainda não existe, para o motor nunca ficar sem regra).
const REGRAS_PADRAO = Object.freeze([
  { regra: 'ocorrencia_critica', severidade: 'S1', ativo: true, ciencia_min: 15, resolucao_min: 120, canais: ['painel', 'push', 'email'], adiar_max_min: 0 },
  { regra: 'ocorrencia_atraso', severidade: 'S1', ativo: true, ciencia_min: 15, resolucao_min: 120, canais: ['painel', 'push', 'email'], adiar_max_min: 0 },
  { regra: 'localizacao_atencao', severidade: 'S2', ativo: true, ciencia_min: 120, resolucao_min: 1440, canais: ['painel', 'push'], adiar_max_min: 240 },
  { regra: 'comprovante_recusado', severidade: 'S2', ativo: true, ciencia_min: 120, resolucao_min: 1440, canais: ['painel', 'push'], adiar_max_min: 240 },
  { regra: 'ocorrencia_aberta', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 4320, canais: ['sino'], adiar_max_min: 1440 },
  { regra: 'sem_comprovante', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 10080, canais: ['sino'], adiar_max_min: 1440 },
  { regra: 'comprovacao_pendente', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 4320, canais: ['sino'], adiar_max_min: 1440 },
  { regra: 'dados_incompletos', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 4320, canais: ['sino'], adiar_max_min: 1440 },
  { regra: 'status_desconhecido', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 4320, canais: ['sino'], adiar_max_min: 1440 },
  { regra: 'localizacao_sem_confianca', severidade: 'S3', ativo: true, ciencia_min: 1440, resolucao_min: 4320, canais: ['sino'], adiar_max_min: 1440 },
]);

// Degraus de escalonamento: 0 responsáveis no escopo → 1 gerente/gestor da
// empresa → 2 admin da empresa → 3 super-admin (só S1/perigo/estouro; S2 em
// resumo no 2× SLA). S3/S4 nunca sobem para o super-admin automaticamente.
function degrauMaximo(severidade) {
  if (severidade === 'S1') return 3;
  if (severidade === 'S2') return 3;
  return 1;
}

function emHorarioSilencioso(agora, severidade) {
  if (severidade === 'S1') return false; // S1 fura o silêncio
  const hora = agora.getHours();
  return hora >= 22 || hora < 6;
}

// Decide o próximo passo de um alerta aberto.
// estado: { severidade, first_seen_at, ack_at, escalation_level,
//           last_notified_at, resolved_at, adiado_ate }
// regra:  { ciencia_min, resolucao_min, canais, ativo }
function avaliarEscalonamento({ estado, regra, agora = new Date() } = {}) {
  if (!estado || estado.resolved_at) return { acao: 'nenhuma', motivo: 'resolvido' };
  if (regra && regra.ativo === false) return { acao: 'nenhuma', motivo: 'regra_desligada' };
  const severidade = SEVERIDADES.includes(estado.severidade) ? estado.severidade : 'S3';
  const inicio = new Date(estado.first_seen_at || agora).getTime();
  const idadeMin = Math.max(0, (agora.getTime() - inicio) / 60000);
  const cienciaMin = regra && regra.ciencia_min > 0 ? regra.ciencia_min : 1440;
  const resolucaoMin = regra && regra.resolucao_min > 0 ? regra.resolucao_min : 4320;
  const degrauAtual = Number.isInteger(estado.escalation_level) ? estado.escalation_level : 0;

  if (estado.adiado_ate && new Date(estado.adiado_ate).getTime() > agora.getTime()) {
    return { acao: 'aguardar', motivo: 'adiado', proxima_avaliacao_em: estado.adiado_ate };
  }

  // Degrau alvo pelos relógios: sem ciência sobe; SLA de resolução estourado
  // sobe mais; S1 sem ciência em 1h chega ao super-admin.
  let alvo = 0;
  if (!estado.ack_at && idadeMin >= cienciaMin) alvo = Math.max(alvo, 1);
  if (!estado.ack_at && severidade === 'S1' && idadeMin >= 60) alvo = 3;
  if (idadeMin >= resolucaoMin) alvo = Math.max(alvo, 2);
  if (idadeMin >= 2 * resolucaoMin) alvo = 3;
  alvo = Math.min(alvo, degrauMaximo(severidade));
  if (severidade === 'S2' && alvo === 3 && idadeMin < 2 * resolucaoMin) alvo = 2;

  const ultima = estado.last_notified_at ? new Date(estado.last_notified_at).getTime() : null;
  const repeticaoMin = severidade === 'S1' ? 15 : severidade === 'S2' ? 120 : 1440;
  const deveRepetir = !estado.ack_at && (ultima === null || (agora.getTime() - ultima) / 60000 >= repeticaoMin);

  if (alvo > degrauAtual) {
    return {
      acao: 'escalar', degrau: alvo, severidade,
      canais: canaisDoDegrau(severidade, alvo, agora),
      dedupe_key: chaveDedupeAlerta(estado, alvo, agora),
      resumo_super: severidade === 'S2' && alvo === 3,
    };
  }
  if (deveRepetir && degrauAtual === alvo) {
    return {
      acao: 'notificar', degrau: alvo, severidade,
      canais: canaisDoDegrau(severidade, alvo, agora),
      dedupe_key: chaveDedupeAlerta(estado, alvo, agora),
    };
  }
  const proximaMin = estado.ack_at ? resolucaoMin : Math.min(cienciaMin, repeticaoMin);
  return {
    acao: 'aguardar', motivo: estado.ack_at ? 'ciente' : 'dentro_do_prazo',
    proxima_avaliacao_em: new Date(agora.getTime() + proximaMin * 60000).toISOString(),
  };
}

function canaisDoDegrau(severidade, degrau, agora) {
  const silencioso = emHorarioSilencioso(agora, severidade);
  if (severidade === 'S1') return ['painel', 'push', 'email'];
  if (severidade === 'S2') return silencioso ? ['painel'] : ['painel', 'push'];
  return ['sino']; // S3/S4: sino + badge; push só em resumo (fora daqui)
}

// Dedupe por janela: repetir só pelo relógio de escalonamento, nunca spam.
function chaveDedupeAlerta(estado, degrau, agora = new Date()) {
  const janelaMin = estado.severidade === 'S1' ? 15 : estado.severidade === 'S2' ? 120 : 1440;
  const janela = Math.floor(agora.getTime() / (janelaMin * 60000));
  return `torre:${estado.alert_key || estado.id || 'alerta'}:${degrau}:${janela}`;
}

// Adiar: S1 não adia (só assume); teto por regra/severidade; motivo obrigatório.
function validarAdiamento({ severidade, minutos, motivo, regra } = {}) {
  if (severidade === 'S1') return { ok: false, message: 'Alerta S1 não pode ser adiado; assuma o tratamento.' };
  const teto = regra && Number.isInteger(regra.adiar_max_min) ? regra.adiar_max_min : 1440;
  if (!Number.isInteger(minutos) || minutos < 1 || minutos > teto) {
    return { ok: false, message: `Adiamento deve ser de 1 a ${teto} minutos para esta regra.` };
  }
  if (!motivo || String(motivo).trim().length < 3) return { ok: false, message: 'Informe o motivo do adiamento.' };
  return { ok: true, adiado_ate: new Date(Date.now() + minutos * 60000).toISOString() };
}

// Valida edição de regra (só super-admin na rota). Antes/depois auditado lá.
function validarRegra(body = {}) {
  const erros = [];
  if (!REGRAS_PADRAO.some((r) => r.regra === body.regra)) erros.push('Regra desconhecida.');
  if (body.severidade !== undefined && !SEVERIDADES.includes(body.severidade)) erros.push('Severidade deve ser S1, S2, S3 ou S4.');
  for (const campo of ['ciencia_min', 'resolucao_min', 'adiar_max_min']) {
    if (body[campo] !== undefined && (!Number.isInteger(body[campo]) || body[campo] < 0 || body[campo] > 43200)) {
      erros.push(`${campo} deve ser inteiro entre 0 e 43200.`);
    }
  }
  if (body.ativo !== undefined && typeof body.ativo !== 'boolean') erros.push('ativo deve ser verdadeiro ou falso.');
  return { ok: erros.length === 0, erros };
}

// Simulação: quantos alertas abertos a regra nova afetaria/escalaria agora.
function simularRegra({ estados = [], regra, agora = new Date() } = {}) {
  const daRegra = estados.filter((e) => e.regra === regra.regra && !e.resolved_at);
  let escalariam = 0;
  for (const estado of daRegra) {
    const d = avaliarEscalonamento({ estado: { ...estado, severidade: regra.severidade || estado.severidade }, regra, agora });
    if (d.acao === 'escalar') escalariam += 1;
  }
  return { regra: regra.regra, alertas_abertos: daRegra.length, escalariam_agora: escalariam };
}

// Frente D (D2): alerta não tem unidade própria; o recorte vem do frete
// (entidade_id). Sem frete/unidade, vale include_legacy_unscoped do escopo.
async function unidadesDosFretes(db, empresaId, freteIds) {
  const ids = [...new Set((freteIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const { data, error } = await db.from('fretes')
    .select('id, unidade_operacional_id').eq('empresa_id', empresaId).in('id', ids);
  if (error) throw error;
  return new Map((data || []).map((f) => [String(f.id), f.unidade_operacional_id || null]));
}

async function filtrarAlertasPorEscopo(db, alertas, empresaId, scope) {
  if (!precisaRecorteUnidade(scope)) return alertas;
  const unidades = await unidadesDosFretes(db, empresaId,
    alertas.filter((a) => a.entidade_tipo === 'frete').map((a) => a.entidade_id));
  return alertas.filter((a) => podeAcessarUnidadeNoRecorte(
    scope, a.entidade_tipo === 'frete' ? (unidades.get(String(a.entidade_id)) ?? null) : null,
  ));
}

// Frente K (2026-12-19): o limite de 500 valia ANTES do recorte de unidade
// (filtro em memória, pois torre_alert_states não tem unidade nem FK para
// fretes), então alerta da própria filial além dos 500 abertos mais antigos
// da empresa nunca aparecia para o gerente restrito. Empresa/escalação já
// iam na query; agora a listagem pagina em lotes (ordem estável
// first_seen_at + id), recorta cada lote e só para ao juntar `limite`
// alertas visíveis, esgotar os abertos ou bater o teto de varredura —
// nesse caso devolve truncado=true em vez de esconder o corte em silêncio.
// Sem recorte, é um lote só, como antes.
const LIMITE_ALERTAS_TORRE = 500;
const TETO_VARREDURA_ALERTAS_TORRE = 10000;

async function listarAlertasAbertos(db, {
  empresaId = null, escaladosSuper = false, scope = null,
  limite = LIMITE_ALERTAS_TORRE, tamanhoLote = LIMITE_ALERTAS_TORRE,
  tetoVarredura = TETO_VARREDURA_ALERTAS_TORRE,
} = {}) {
  const recorte = Boolean(empresaId && scope && precisaRecorteUnidade(scope));
  const alertas = [];
  let varridos = 0;
  let truncado = false;
  while (alertas.length < limite && varridos < tetoVarredura) {
    const lote = Math.min(
      tamanhoLote, tetoVarredura - varridos,
      recorte ? tamanhoLote : limite - alertas.length,
    );
    let query = db.from('torre_alert_states').select('*').is('resolved_at', null);
    if (empresaId) query = query.eq('empresa_id', empresaId);
    if (escaladosSuper) query = query.gte('escalation_level', 3);
    query = query.order('first_seen_at', { ascending: true })
      .order('id', { ascending: true })
      .range(varridos, varridos + lote - 1);
    const { data, error } = await query;
    if (error) throw error;
    const pagina = data || [];
    varridos += pagina.length;
    const visiveis = recorte
      ? await filtrarAlertasPorEscopo(db, pagina, empresaId, scope)
      : pagina;
    for (const alerta of visiveis) {
      if (alertas.length < limite) alertas.push(alerta);
    }
    if (pagina.length < lote) break; // esgotou os abertos do filtro da query
    if (alertas.length >= limite || varridos >= tetoVarredura) truncado = true;
  }
  return { alertas, truncado, varridos };
}

module.exports = {
  SEVERIDADES, REGRAS_PADRAO, degrauMaximo, emHorarioSilencioso,
  avaliarEscalonamento, canaisDoDegrau, chaveDedupeAlerta,
  validarAdiamento, validarRegra, simularRegra,
  unidadesDosFretes, filtrarAlertasPorEscopo, listarAlertasAbertos,
  LIMITE_ALERTAS_TORRE, TETO_VARREDURA_ALERTAS_TORRE,
};
