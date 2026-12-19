'use strict';

// Métricas do "Meu painel" (super-admin e analistas de suporte).
// Fonte única dos cards: chamados da fila no escopo de quem olha
// (super/Sênior todos, Pleno dele+novos, Júnior só dele — recorte feito
// na consulta do controller) e operação de fretes (plataforma para o
// super-admin, empresa do analista para os demais). Antes os cards de
// pendências/SLA liam /fleet/pendencias da empresa vinculada: para o
// super-admin isso zerava ou mostrava a frota de uma empresa só, sem
// relação com a fila de tickets que ele estava vendo.

const { relogioSla } = require('../ticketService');

const SETE_DIAS_MIN = 7 * 24 * 60;

function calcularMetricasPainel({ tickets = [], fretesAtivos = [], motoristasBloqueados = 0, incidentesSaudeAbertos24h = null } = {}, agora = new Date()) {
  const abertos = tickets.filter((t) => !['resolvido', 'fechado'].includes(t.status));
  let slaVencido = 0;
  let vencem7Dias = 0;
  let agendadasAdiadas = 0;
  for (const ticket of abertos) {
    const relogio = relogioSla(ticket, agora);
    if (relogio?.estourado) slaVencido += 1;
    else if (relogio && !relogio.pausado && relogio.restante_min !== null
      && relogio.restante_min <= SETE_DIAS_MIN) vencem7Dias += 1;
    // Agendada = compromisso marcado no chamado; adiada = aguardando
    // (cliente/gestor) com SLA pausado. Conta o chamado uma vez só.
    if (ticket.contexto?.agendamento
      || ['aguardando_cliente', 'aguardando_gestor'].includes(ticket.status)) {
      agendadasAdiadas += 1;
    }
  }
  const motoristas = new Set();
  const empresas = new Set();
  for (const frete of fretesAtivos) {
    if (frete.motorista_id) motoristas.add(frete.motorista_id);
    if (frete.empresa_id) empresas.add(frete.empresa_id);
  }
  return {
    pendencias_abertas: abertos.length,
    sla_vencido: slaVencido,
    vencem_7_dias: vencem7Dias,
    agendadas_adiadas: agendadasAdiadas,
    motoristas_em_viagem: motoristas.size,
    motoristas_bloqueados: motoristasBloqueados,
    empresas_em_frete: empresas.size,
    // Mesma fonte/janela da Saúde da Operação (system_incidents,
    // status aberto, últimas 24 h); null fora do super-admin.
    incidentes_saude_abertos_24h: incidentesSaudeAbertos24h,
  };
}

module.exports = { calcularMetricasPainel, SETE_DIAS_MIN };
