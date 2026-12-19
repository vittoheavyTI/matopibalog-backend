'use strict';

// Job one-shot (cron externo Railway a cada 5 min, padrão existente):
// avalia relógios de ciência/SLA dos alertas abertos da Torre e escala
// empresa → super-admin conforme torreAlertService. Claim CAS em
// next_escalation_at evita dois jobs notificarem o mesmo degrau.
// E-mail só S1 e fail-closed (emailService); push/sino via notificações.
// Uso: node jobs/torreAlertas.js

const supabase = require('../config/supabase');
const { REGRAS_PADRAO, avaliarEscalonamento, unidadesDosFretes } = require('../services/torreAlertService');
const { criarParaEmpresa, criarParaUsuario } = require('../services/notificacaoService');
const { enviarEmail } = require('../services/emailService');

async function carregarRegras(db) {
  const { data, error } = await db.from('torre_alert_rules').select('*');
  if (error) return new Map(REGRAS_PADRAO.map((r) => [r.regra, r]));
  const mapa = new Map(REGRAS_PADRAO.map((r) => [r.regra, r]));
  for (const r of data || []) mapa.set(r.regra, { ...mapa.get(r.regra), ...r });
  return mapa;
}

const LIMITE_RODADA = 500;
// Rechecagem de alerta que a decisão manda não avaliar (regra desligada
// fora do catálogo conhecido): sai da janela por 1h em vez de ocupar vaga
// da rodada para sempre.
const RECHECAGEM_NENHUMA_MIN = 60;

async function avaliarAlertas({
  agora = new Date(), db = supabase,
  criarEmpresa = criarParaEmpresa, criarUsuario = criarParaUsuario,
  enviar = enviarEmail,
} = {}) {
  const regras = await carregarRegras(db);
  // Frente P (2026-12-19): a rodada lia 500 sem ORDER BY — com mais de 500
  // vencidos, o banco podia devolver sempre o mesmo subconjunto e alerta
  // além dele nunca era avaliado/escalado. Rotação justa sem migration:
  // nunca avaliados (next_escalation_at nulo, nascimento do alerta)
  // primeiro, depois vencidos mais antigos; first_seen_at/id desempatam.
  // Quem é avaliado sai da janela (aguardar/claim empurram
  // next_escalation_at), então a rodada seguinte alcança os próximos.
  // Regra desligada conhecida nem entra na janela: a decisão seria
  // 'nenhuma' sem empurrar next_escalation_at, ocupando vaga para sempre
  // (religar a regra volta a avaliar na rodada seguinte, sem espera).
  // Nomes validados contra REGRAS_PADRAO: sem interpolação livre na query.
  const desligadas = REGRAS_PADRAO
    .filter((r) => regras.get(r.regra)?.ativo === false)
    .map((r) => r.regra);
  let consulta = db.from('torre_alert_states')
    .select('*').is('resolved_at', null)
    .or(`next_escalation_at.is.null,next_escalation_at.lte.${agora.toISOString()}`);
  if (desligadas.length) consulta = consulta.not('regra', 'in', `(${desligadas.join(',')})`);
  const { data: abertos, error } = await consulta
    .order('next_escalation_at', { ascending: true, nullsFirst: true })
    .order('first_seen_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(LIMITE_RODADA);
  if (error) throw error;
  // D4: unidade do frete de cada alerta, em lote por empresa, para recortar
  // os destinatários (gerente de outra filial não recebe alerta alheio).
  // Erro aqui aborta a rodada antes de qualquer claim/notificação: a
  // próxima rodada tenta de novo, em vez de notificar sem recorte.
  const unidadePorAlerta = new Map();
  const fretesPorEmpresa = new Map();
  for (const estado of abertos || []) {
    if (estado.entidade_tipo !== 'frete' || !estado.entidade_id) continue;
    if (!fretesPorEmpresa.has(estado.empresa_id)) fretesPorEmpresa.set(estado.empresa_id, []);
    fretesPorEmpresa.get(estado.empresa_id).push(estado.entidade_id);
  }
  for (const [empresaId, freteIds] of fretesPorEmpresa) {
    const unidades = await unidadesDosFretes(db, empresaId, freteIds);
    for (const [freteId, unidadeId] of unidades) {
      unidadePorAlerta.set(`${empresaId}:${freteId}`, unidadeId);
    }
  }
  let escalados = 0; let notificados = 0;
  for (const estado of abertos || []) {
    const decisao = avaliarEscalonamento({ estado, regra: regras.get(estado.regra), agora });
    if (decisao.acao === 'aguardar') {
      await db.from('torre_alert_states')
        .update({ next_escalation_at: decisao.proxima_avaliacao_em }).eq('id', estado.id);
      continue;
    }
    if (decisao.acao !== 'escalar' && decisao.acao !== 'notificar') {
      // 'nenhuma' (ex.: regra desligada fora do catálogo, que o filtro da
      // query não alcança): empurra a rechecagem para não travar a rotação
      // ocupando vaga em toda rodada. Sem notificação, sem mudar degrau.
      await db.from('torre_alert_states')
        .update({ next_escalation_at: new Date(agora.getTime() + RECHECAGEM_NENHUMA_MIN * 60000).toISOString() })
        .eq('id', estado.id);
      continue;
    }
    // Claim CAS: só quem gravar o novo degrau/janela notifica.
    const { data: claimed } = await db.from('torre_alert_states')
      .update({
        escalation_level: decisao.degrau,
        estado: decisao.acao === 'escalar' ? 'escalado' : estado.estado,
        last_notified_at: agora.toISOString(),
        next_escalation_at: new Date(agora.getTime() + 5 * 60000).toISOString(),
      })
      .eq('id', estado.id).eq('escalation_level', estado.escalation_level)
      .select('id');
    if (!claimed || claimed.length === 0) continue;
    await db.from('torre_alert_events').insert({
      alert_state_id: estado.id, empresa_id: estado.empresa_id,
      tipo: decisao.acao === 'escalar' ? 'escalated' : 'notificado',
      detalhe: { degrau: decisao.degrau, canais: decisao.canais },
    }).then(() => {}, () => {});

    const dados = {
      tipo: 'torre_alerta',
      titulo: `${estado.severidade} · ${estado.titulo}`,
      mensagem: decisao.degrau >= 3
        ? 'Alerta escalado para a administração da plataforma por falta de ciência/resolução no prazo.'
        : 'Alerta da Torre aguardando ciência e tratamento no prazo.',
      entidade_tipo: estado.entidade_tipo, entidade_id: estado.entidade_id,
      severity: estado.severidade, alert_key: estado.alert_key, requires_ack: true,
      metadata: { link: '/relatorios/torre-controle', modulo: 'torre', severidade: estado.severidade, degrau: decisao.degrau, escalado: decisao.degrau >= 3 },
      dedupe_key: decisao.dedupe_key,
    };
    if (decisao.degrau >= 3) {
      const { data: supers } = await db.from('usuarios')
        .select('id, email').eq('is_super_admin', true).eq('status', 'ativo');
      for (const sup of supers || []) {
        await criarUsuario(sup.id, { ...dados, empresa_id: estado.empresa_id });
        if (estado.severidade === 'S1' && decisao.canais.includes('email') && sup.email) {
          await enviar({
            para: sup.email,
            assunto: `[Matopiba Log] Alerta S1 escalado — ${estado.titulo}`,
            texto: `${dados.mensagem}\nReferência: ${estado.alert_key}\nAbra a Torre de Controle no painel para dar ciência e tratar.`,
          });
        }
      }
    } else {
      await criarEmpresa(estado.empresa_id, dados, {
        permissao: 'reports.operational.view',
        unidade_operacional_id: estado.entidade_tipo === 'frete'
          ? unidadePorAlerta.get(`${estado.empresa_id}:${estado.entidade_id}`) || null
          : null,
      });
    }
    if (decisao.acao === 'escalar') escalados += 1; else notificados += 1;
  }
  return {
    avaliados: (abertos || []).length, escalados, notificados,
    // Teto da rodada batido: pode haver vencidos esperando a próxima
    // (rotação garante que eles entram; o log do cron mostra a pressão).
    limite_atingido: (abertos || []).length >= LIMITE_RODADA,
  };
}

if (require.main === module) {
  avaliarAlertas()
    .then((r) => { console.log('[torre-alertas]', r); process.exit(0); })
    .catch((err) => { console.error('[torre-alertas] falha', err.message || err); process.exit(1); });
}

module.exports = { avaliarAlertas };
