'use strict';

// Job one-shot (cron externo Railway a cada 5 min, padrão existente):
// avalia relógios de ciência/SLA dos alertas abertos da Torre e escala
// empresa → super-admin conforme torreAlertService. Claim CAS em
// next_escalation_at evita dois jobs notificarem o mesmo degrau.
// E-mail só S1 e fail-closed (emailService); push/sino via notificações.
// Uso: node jobs/torreAlertas.js

const supabase = require('../config/supabase');
const { REGRAS_PADRAO, avaliarEscalonamento } = require('../services/torreAlertService');
const { criarParaEmpresa, criarParaUsuario } = require('../services/notificacaoService');
const { enviarEmail } = require('../services/emailService');

async function carregarRegras(db) {
  const { data, error } = await db.from('torre_alert_rules').select('*');
  if (error) return new Map(REGRAS_PADRAO.map((r) => [r.regra, r]));
  const mapa = new Map(REGRAS_PADRAO.map((r) => [r.regra, r]));
  for (const r of data || []) mapa.set(r.regra, { ...mapa.get(r.regra), ...r });
  return mapa;
}

async function avaliarAlertas({ agora = new Date(), db = supabase } = {}) {
  const regras = await carregarRegras(db);
  const { data: abertos, error } = await db.from('torre_alert_states')
    .select('*').is('resolved_at', null)
    .or(`next_escalation_at.is.null,next_escalation_at.lte.${agora.toISOString()}`)
    .limit(500);
  if (error) throw error;
  let escalados = 0; let notificados = 0;
  for (const estado of abertos || []) {
    const decisao = avaliarEscalonamento({ estado, regra: regras.get(estado.regra), agora });
    if (decisao.acao === 'aguardar') {
      await db.from('torre_alert_states')
        .update({ next_escalation_at: decisao.proxima_avaliacao_em }).eq('id', estado.id);
      continue;
    }
    if (decisao.acao !== 'escalar' && decisao.acao !== 'notificar') continue;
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
        await criarParaUsuario(sup.id, { ...dados, empresa_id: estado.empresa_id });
        if (estado.severidade === 'S1' && decisao.canais.includes('email') && sup.email) {
          await enviarEmail({
            para: sup.email,
            assunto: `[Matopiba Log] Alerta S1 escalado — ${estado.titulo}`,
            texto: `${dados.mensagem}\nReferência: ${estado.alert_key}\nAbra a Torre de Controle no painel para dar ciência e tratar.`,
          });
        }
      }
    } else {
      await criarParaEmpresa(estado.empresa_id, dados, { permissao: 'reports.operational.view' });
    }
    if (decisao.acao === 'escalar') escalados += 1; else notificados += 1;
  }
  return { avaliados: (abertos || []).length, escalados, notificados };
}

if (require.main === module) {
  avaliarAlertas()
    .then((r) => { console.log('[torre-alertas]', r); process.exit(0); })
    .catch((err) => { console.error('[torre-alertas] falha', err.message || err); process.exit(1); });
}

module.exports = { avaliarAlertas };
