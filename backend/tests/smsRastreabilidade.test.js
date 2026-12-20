const test = require('node:test');
const assert = require('node:assert/strict');

const { codificarSmsPosicao, decodificarSmsPosicao } = require('../utils/smsRastreabilidade');

test('SMS: ida e volta preserva posicao, precisao, bateria e captura', () => {
  const sms = codificarSmsPosicao({
    freteId: 'a1b2c3d4-0000-4000-8000-000000000000',
    latitude: -12.1234567, longitude: -45.1234567,
    accuracyM: 18, bateriaPct: 57,
    capturedAt: '2026-07-31T12:34:56Z',
  });
  assert.ok(sms.length <= 160, sms);
  const ponto = decodificarSmsPosicao(sms);
  assert.equal(ponto.frete_prefixo, 'a1b2c3d4');
  assert.ok(Math.abs(ponto.latitude - -12.12346) < 0.00001);
  assert.ok(Math.abs(ponto.longitude - -45.12346) < 0.00001);
  assert.equal(ponto.accuracy_m, 18);
  assert.equal(ponto.bateria_pct, 57);
  assert.equal(ponto.captured_at, '2026-07-31T12:34:00.000Z');
  assert.equal(ponto.source, 'sms_fallback');
});

test('SMS: checksum adulterado e rejeitado', () => {
  const sms = codificarSmsPosicao({
    freteId: 'a1b2c3d4-0000-4000-8000-000000000000',
    latitude: -12.0, longitude: -45.0, capturedAt: '2026-07-31T12:00:00Z',
  });
  assert.equal(decodificarSmsPosicao(sms.replace('-1200000', '-1100000')), null);
  assert.equal(decodificarSmsPosicao('texto qualquer'), null);
  assert.equal(decodificarSmsPosicao(''), null);
});
