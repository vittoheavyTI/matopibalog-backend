'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extrairOffline, validarRegistroOffline } = require('../services/offlineAntiFraude');

const base = {
  offline: true, client_request_id: 'abc-123', offline_device_id: 'dev1',
  offline_sequencia: 5, offline_registrado_em: '2026-12-20T10:00:00Z',
  offline_latitude: -12.1, offline_longitude: -45.8,
  offline_hash: 'h', offline_assinatura: 's',
};

test('registro offline limpo não gera divergência', () => {
  const off = extrairOffline(base);
  assert.deepEqual(validarRegistroOffline(off, { agora: '2026-12-20T12:00:00Z', ultimaSequencia: 4, kmInicial: 100, kmFinal: 300, distanciaEstimadaKm: 210 }), []);
});

test('duplicado, ordem e futuro são detectados', () => {
  const off = extrairOffline({ ...base, offline_registrado_em: '2026-12-21T10:00:00Z' });
  const d = validarRegistroOffline(off, { agora: '2026-12-20T12:00:00Z', duplicado: true, ultimaSequencia: 9 });
  assert.ok(d.includes('duplicado'));
  assert.ok(d.includes('sequencia_fora_de_ordem'));
  assert.ok(d.includes('horario_no_futuro'));
});

test('KM divergente e velocidade impossível são detectados', () => {
  const off = extrairOffline(base);
  const d = validarRegistroOffline(off, {
    agora: '2026-12-20T12:00:00Z', kmInicial: 100, kmFinal: 900, distanciaEstimadaKm: 200,
    ultimaPosicao: { lat: -20, lng: -50, em: '2026-12-20T09:00:00Z' },
  });
  assert.ok(d.includes('km_diverge_da_rota'));
  assert.ok(d.includes('velocidade_impossivel'));
});

test('sem offline retorna null e sem divergência', () => {
  assert.equal(extrairOffline({}), null);
  assert.deepEqual(validarRegistroOffline(null), []);
});
