const test = require('node:test');
const assert = require('node:assert/strict');

const { distanciaMetros, avaliarPonto } = require('../utils/rastreabilidade');
const { montarLocalizacao } = require('../utils/torreControle');

const base = {
  latitude: -12.0, longitude: -45.0, accuracy_m: 10,
  captured_at: '2026-07-31T12:00:00Z',
};

test('distancia: ~1 grau de latitude = ~111 km', () => {
  const d = distanciaMetros(base, { latitude: -11.0, longitude: -45.0 });
  assert.ok(d > 110000 && d < 112000, String(d));
});

test('primeiro ponto sem referencia e aceito como primeiro', () => {
  assert.equal(avaliarPonto(null, base).tipo, 'primeiro');
});

test('deslocamento plausivel em rodovia e aceito', () => {
  // ~2,2 km em 60 s = ~133 km/h implicitos (abaixo do teto de salto).
  const novo = { ...base, latitude: -11.98, captured_at: '2026-07-31T12:01:00Z' };
  assert.equal(avaliarPonto(base, novo).tipo, 'aceito');
});

test('salto de GPS (teleporte) e detectado', () => {
  // ~111 km em 60 s: impossivel para caminhao.
  const novo = { ...base, latitude: -11.0, captured_at: '2026-07-31T12:01:00Z' };
  const r = avaliarPonto(base, novo);
  assert.equal(r.tipo, 'salto');
  assert.ok(r.velocidade_implicita_kmh > 160);
});

test('mesmo teleporte apos longo periodo offline nao e salto (autocorrecao)', () => {
  const novo = { ...base, latitude: -11.0, captured_at: '2026-07-31T14:00:00Z' };
  assert.equal(avaliarPonto(base, novo).tipo, 'aceito');
});

test('ponto offline antigo e historico e nao regride a ultima', () => {
  const antigo = { ...base, latitude: -12.5, captured_at: '2026-07-31T11:00:00Z' };
  assert.equal(avaliarPonto(base, antigo).tipo, 'historico');
  assert.equal(avaliarPonto(base, { ...base }).tipo, 'historico');
});

test('jitter parado com precisao ruim nao vira salto', () => {
  const anterior = { ...base, accuracy_m: 400 };
  const novo = { ...base, latitude: -11.996, accuracy_m: 400, captured_at: '2026-07-31T12:00:30Z' };
  assert.equal(avaliarPonto(anterior, novo).tipo, 'aceito');
});

test('Torre: ultima posicao expoe idade, precisao, bateria e velocidade', () => {
  const loc = montarLocalizacao({
    frete: { status: 'em_viagem' },
    loc: {
      ...base, received_at: '2026-07-31T12:00:05Z',
      bateria_pct: 73, carregando: true, velocidade_kmh: 82,
    },
    estado: { estado: 'atualizada', atualizado_em: '2026-07-31T12:00:06Z' },
    agora: new Date('2026-07-31T12:03:00Z'),
  });
  assert.equal(loc.idade_seg, 180);
  assert.equal(loc.idade_min, 3);
  assert.equal(loc.accuracy_m, 10);
  assert.equal(loc.bateria_pct, 73);
  assert.equal(loc.carregando, true);
  assert.equal(loc.velocidade_kmh, 82);
  assert.equal(loc.latitude, -12.0);
});

test('Torre: telemetria ausente e null, nunca zero inventado', () => {
  const loc = montarLocalizacao({
    frete: { status: 'em_viagem' },
    loc: { ...base, accuracy_m: null, received_at: '2026-07-31T12:00:05Z' },
    estado: { estado: 'atualizada', atualizado_em: '2026-07-31T12:00:06Z' },
    agora: new Date('2026-07-31T12:01:00Z'),
  });
  assert.equal(loc.bateria_pct, null);
  assert.equal(loc.velocidade_kmh, null);
  assert.equal(loc.accuracy_m, null);
  assert.equal(loc.carregando, null);
});
