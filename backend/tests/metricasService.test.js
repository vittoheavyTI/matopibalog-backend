'use strict';

// Métricas mínimas (Frente C): agregações puras sem banco. Tempos conhecidos,
// taxas sobre resolvidas/encerradas, escrita × incidente separados e nenhuma
// chave de pessoa/id na saída.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizarJanela,
  percentil,
  resumirTempos,
  agregarOfertas,
  agregarRotas,
} = require('../services/metricasService');

test('janela inválida cai para 7d, válidas são preservadas', () => {
  assert.equal(normalizarJanela('24h'), '24h');
  assert.equal(normalizarJanela('7d'), '7d');
  assert.equal(normalizarJanela('30d'), '30d');
  assert.equal(normalizarJanela('90d'), '7d');
  assert.equal(normalizarJanela(undefined), '7d');
  assert.equal(normalizarJanela(''), '7d');
});

test('percentil nearest-rank: vazio, um valor, pares, ímpares e outliers', () => {
  assert.equal(percentil([], 50), null);
  assert.equal(percentil([42], 50), 42);
  assert.equal(percentil([42], 95), 42);
  assert.equal(percentil([10, 20, 30, 40], 50), 20);
  assert.equal(percentil([10, 20, 30, 40], 95), 40);
  assert.equal(percentil([5, 1, 3], 50), 3);
  assert.equal(percentil([100, 100, 100, 100000], 50), 100);
  assert.equal(percentil([100, 100, 100, 100000], 95), 100000);
  // Não finitos/negativos são ignorados, nunca viram tempo.
  assert.equal(percentil([Number.NaN, -5, Infinity, 200], 50), 200);
});

test('resumirTempos devolve n, p50, p95, máximo e média', () => {
  assert.deepEqual(resumirTempos([]), { n: 0, p50_ms: null, p95_ms: null, max_ms: null, media_ms: null });
  const r = resumirTempos([1000, 2000, 3000, 4000]);
  assert.deepEqual(r, { n: 4, p50_ms: 2000, p95_ms: 4000, max_ms: 4000, media_ms: 2500 });
});

const T0 = '2026-12-19T10:00:00.000Z';
const maisSegundos = (s) => new Date(new Date(T0).getTime() + s * 1000).toISOString();

test('agrega ofertas por status com tempos e taxa sobre resolvidas', () => {
  const chamadas = [
    { id: 'c1', status: 'preenchida', created_at: T0 },
    { id: 'c2', status: 'expirada', created_at: T0 },
    { id: 'c3', status: 'aberta', created_at: T0 },
    { id: 'c4', status: 'cancelada', created_at: T0 },
  ];
  const ofertas = [
    { call_id: 'c1', status: 'aceita', created_at: T0, responded_at: maisSegundos(30) },
    { call_id: 'c1', status: 'aceita', created_at: T0, responded_at: maisSegundos(90) },
    { call_id: 'c1', status: 'perdida', created_at: T0, responded_at: null },
    { call_id: 'c2', status: 'recusada', created_at: T0, responded_at: maisSegundos(10) },
    { call_id: 'c2', status: 'expirada', created_at: T0, responded_at: null },
    { call_id: 'c3', status: 'pendente', created_at: T0, responded_at: null },
  ];
  const r = agregarOfertas(ofertas, chamadas);

  assert.equal(r.ofertas.total, 6);
  assert.equal(r.ofertas.resolvidas, 5);
  assert.equal(r.ofertas.por_status.aceita.n, 2);
  assert.equal(r.ofertas.por_status.aceita.taxa_sobre_resolvidas, 0.4);
  assert.equal(r.ofertas.por_status.aceita.tempos.p50_ms, 30000);
  assert.equal(r.ofertas.por_status.aceita.tempos.p95_ms, 90000);
  assert.equal(r.ofertas.por_status.recusada.taxa_sobre_resolvidas, 0.2);
  assert.equal(r.ofertas.por_status.pendente.n, 1);
  assert.equal(r.ofertas.por_status.pendente.taxa_sobre_resolvidas, null);
  // Sem responded_at não há tempo inventado.
  assert.equal(r.ofertas.por_status.perdida.tempos.n, 0);
  assert.equal(r.ofertas.por_status.expirada.tempos.p50_ms, null);

  assert.equal(r.chamadas.total, 4);
  assert.deepEqual(r.chamadas.por_status, { aberta: 1, preenchida: 1, cancelada: 1, expirada: 1 });
  assert.equal(r.chamadas.encerradas, 3);
  // Preenchida sobre encerradas: a aberta não conta como falha.
  assert.equal(r.chamadas.taxa_preenchimento, 0.3333);
  assert.equal(r.chamadas.ofertas_por_chamada, 1.5);
  // Até preencher (aprox.): último aceite de c1, 90 s após o nascimento.
  assert.equal(r.chamadas.tempo_ate_preencher_aprox.n, 1);
  assert.equal(r.chamadas.tempo_ate_preencher_aprox.p50_ms, 90000);
});

test('sem chamadas nem ofertas, taxas são null e nada quebra', () => {
  const r = agregarOfertas([], []);
  assert.equal(r.chamadas.total, 0);
  assert.equal(r.chamadas.taxa_preenchimento, null);
  assert.equal(r.chamadas.ofertas_por_chamada, null);
  assert.equal(r.ofertas.resolvidas, 0);
  assert.equal(r.ofertas.por_status.aceita.taxa_sobre_resolvidas, null);
  assert.deepEqual(agregarOfertas(null, undefined).chamadas.total, 0);
});

test('agrega rotas separando escrita auditada de incidente, com path normalizado', () => {
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  const auditoria = [
    { method: 'POST', path: '/fretes', status_code: 201, duration_ms: 100 },
    { method: 'POST', path: '/fretes', status_code: 422, duration_ms: 300 },
    { method: 'POST', path: '/fretes', status_code: 500, duration_ms: 500 },
    { method: 'PATCH', path: `/fretes/${uuid}`, status_code: 200, duration_ms: 2000 },
    { method: 'PATCH', path: '/fretes/987', status_code: 200, duration_ms: 1000 },
  ];
  const incidentes = [
    { kind: 'lentidao', method: 'GET', path: '/dashboard', status_code: 200, duration_ms: 4500 },
    { kind: 'erro_5xx', method: 'GET', path: '/dashboard', status_code: 503, duration_ms: 120 },
    { kind: 'excecao', method: 'POST', path: '/fretes', status_code: 500, duration_ms: null },
  ];
  const r = agregarRotas(auditoria, incidentes);

  // Escritas ordenadas por p95: PATCH /fretes/:id (2000) antes de POST /fretes (500).
  assert.equal(r.escritas.length, 2);
  assert.deepEqual(
    r.escritas.map((e) => `${e.metodo} ${e.rota}`),
    ['PATCH /fretes/:id', 'POST /fretes'],
  );
  const post = r.escritas[1];
  assert.equal(post.n, 3);
  assert.equal(post.erros_4xx, 1);
  assert.equal(post.erros_5xx, 1);
  assert.equal(post.taxa_erro, 0.6667);
  assert.equal(post.tempos.p50_ms, 300);
  assert.equal(post.tempos.p95_ms, 500);

  // Incidentes são outra fonte: GET /dashboard não aparece nas escritas.
  assert.ok(!r.escritas.some((e) => e.rota === '/dashboard'));
  const dash = r.incidentes.find((i) => i.rota === '/dashboard');
  assert.equal(dash.n, 2);
  assert.equal(dash.lentidao, 1);
  assert.equal(dash.erro_5xx, 1);
  assert.equal(dash.tempos.max_ms, 4500);
  const fretes = r.incidentes.find((i) => i.rota === '/fretes');
  assert.equal(fretes.erro_5xx, 1);
  assert.equal(fretes.tempos.n, 0);
});

test('saída não carrega PII nem ids das linhas de origem', () => {
  const r = {
    ...agregarOfertas(
      [{ call_id: 'c1', motorista_id: 'm1', status: 'aceita', created_at: T0, responded_at: maisSegundos(5) }],
      [{ id: 'c1', empresa_id: 'e1', created_by: 'u1', status: 'preenchida', created_at: T0 }],
    ),
    rotas: agregarRotas(
      [{ method: 'POST', path: '/fretes', status_code: 201, duration_ms: 10, actor_name: 'Pessoa' }],
      [],
    ),
  };
  const texto = JSON.stringify(r);
  for (const proibido of ['motorista', 'empresa_id', 'created_by', 'actor', 'call_id', '"id"', 'Pessoa', 'c1', 'm1', 'e1', 'u1']) {
    assert.ok(!texto.includes(proibido), `saída não deve conter ${proibido}`);
  }
});
