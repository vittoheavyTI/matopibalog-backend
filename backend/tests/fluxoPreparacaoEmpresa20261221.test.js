'use strict';

// Defeitos da preparação pelo navegador da empresa TESTE-PERFIS
// (2026-12-21): órfãos do Auth inflando administradores de uma empresa,
// métricas do Dashboard globais em modo de trabalho e card
// "Disponíveis" da Frota zerando ao montar composição com motorista.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ler = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('getUsuarios: órfãos do Auth só sem filtro de empresa', () => {
  const c = ler('controllers/adminController.js');
  assert.match(c, /isSuperAdmin && !empresaAlvo && !paginacao\.empresaFiltro/);
  assert.match(c, /const orphans = empresaAlvo \? \[\] : montarOrfaosAuth/);
});

test('metricas-painel: modo de trabalho recorta pela empresa assumida', () => {
  const c = ler('controllers/dashboardMetricasController.js');
  assert.match(c, /req\.impersonating === true/);
  assert.match(c, /query\.eq\('empresa_id', empresaContexto\)/);
  assert.match(c, /escopo: empresaContexto \? 'empresa'/);
});

test('frota: disponíveis são ativos prontos, não só os sem vínculo', () => {
  const s = ler('services/fleet/fleetService.js');
  assert.match(s, /assets_available: availableAssets\.length/);
  assert.doesNotMatch(s, /assets_available: unassignedAssets\.length/);
});
