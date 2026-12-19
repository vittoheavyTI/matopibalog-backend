'use strict';

// Métricas do Meu painel (2026-12-17): cards de pendências/SLA do
// super-admin liam a frota de uma empresa e zeravam sem relação com a
// fila de tickets. A fonte passa a ser os chamados no escopo de quem
// olha + fretes ativos da plataforma/empresa.

const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularMetricasPainel } = require('../services/dashboard/dashboardMetricasService');

const AGORA = new Date('2026-12-17T12:00:00Z');
const ticket = (patch = {}) => ({
  status: 'em_atendimento',
  responsavel_id: 'analista-1',
  criado_em: '2026-12-16T12:00:00Z',
  resolucao_ate: '2026-12-20T12:00:00Z',
  pausado_em: null,
  pausa_acumulada_min: 0,
  contexto: {},
  ...patch,
});

test('conta abertos, vencido, vencem em 7 dias e agendadas/adiadas sem dupla contagem', () => {
  const metricas = calcularMetricasPainel({
    tickets: [
      ticket(), // aberto, vence em 3 dias
      ticket({ resolucao_ate: '2026-12-17T11:00:00Z' }), // SLA vencido
      ticket({ status: 'novo', responsavel_id: null, resolucao_ate: '2027-01-10T12:00:00Z' }), // fora da janela
      ticket({ contexto: { agendamento: { data: '2026-12-18', hora: '09:00' } } }), // agendada + vence em 7d
      ticket({
        status: 'aguardando_cliente', pausado_em: '2026-12-17T10:00:00Z',
        contexto: { agendamento: { data: '2026-12-19', hora: '10:00' } },
      }), // adiada e agendada: conta uma vez; pausada não entra em vencem-7d
      ticket({ status: 'resolvido' }),
      ticket({ status: 'fechado' }),
    ],
    fretesAtivos: [
      { motorista_id: 'm1', empresa_id: 'e1' },
      { motorista_id: 'm1', empresa_id: 'e2' }, // mesmo motorista, outra empresa
      { motorista_id: 'm2', empresa_id: 'e1' },
      { motorista_id: null, empresa_id: 'e3' },
    ],
    motoristasBloqueados: 4,
    incidentesSaudeAbertos24h: 4,
  }, AGORA);
  assert.deepEqual(metricas, {
    pendencias_abertas: 5,
    sla_vencido: 1,
    vencem_7_dias: 2,
    agendadas_adiadas: 2,
    motoristas_em_viagem: 2,
    motoristas_bloqueados: 4,
    empresas_em_frete: 3,
    incidentes_saude_abertos_24h: 4,
  });
});

test('sem chamados nem fretes, tudo zero (super-admin sem empresa não zera por escopo)', () => {
  assert.deepEqual(calcularMetricasPainel({}, AGORA), {
    pendencias_abertas: 0,
    sla_vencido: 0,
    vencem_7_dias: 0,
    agendadas_adiadas: 0,
    motoristas_em_viagem: 0,
    motoristas_bloqueados: 0,
    empresas_em_frete: 0,
    incidentes_saude_abertos_24h: null,
  });
});
