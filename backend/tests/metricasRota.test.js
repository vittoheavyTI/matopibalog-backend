'use strict';

// GET /observabilidade/metricas (Frente C): super-admin vê a plataforma,
// impersonando empresa TODAS as consultas filtram empresa_id, não-super
// recebe 403, tabela ausente degrada só a seção (sem 500) e janela inválida
// cai para 7d. Router real com supabase/auth mockados, sem banco.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Module = require('node:module');

const estado = { tabelas: {}, consultas: [] };

function supabaseStub() {
  return {
    from(tabela) {
      const consulta = { tabela, colunas: null, filtros: [], limite: null };
      estado.consultas.push(consulta);
      const b = {
        select: (colunas) => { consulta.colunas = colunas; return b; },
        gte: (coluna, valor) => { consulta.filtros.push(['gte', coluna, valor]); return b; },
        eq: (coluna, valor) => { consulta.filtros.push(['eq', coluna, valor]); return b; },
        order: () => b,
        limit: (n) => { consulta.limite = n; return b; },
        then: (resolve) => {
          const fonte = estado.tabelas[tabela] || { data: [], error: null };
          resolve({ data: fonte.data, error: fonte.error });
        },
      };
      return b;
    },
  };
}

function carregarRouterReal() {
  const originalLoad = Module._load;
  delete require.cache[require.resolve('../routes/observabilidade')];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseStub();
    if (request === '../middlewares/auth') {
      return {
        verifyToken: (req, res, next) => {
          if (req.headers['x-test-super'] === '1') {
            req.user = { uid: 'u-super', is_super_admin: true, _empresa_autoritativa: true, empresa_id: null };
          } else if (req.headers['x-test-super'] === '0') {
            req.user = { uid: 'u-gestor', is_super_admin: false, _empresa_autoritativa: true, empresa_id: 'emp-1' };
          } else {
            return res.status(401).json({ message: 'Sem token.' });
          }
          return next();
        },
      };
    }
    if (request === '../services/emailService') return { habilitado: () => false };
    if (request === '../services/authMonitorService') {
      return {
        agruparEventosAuth: () => [],
        registrarEventoAuth: async () => {},
        reenviarConfirmacaoPara: async () => ({ enviado: false }),
        liberarConfirmacao: async () => ({ liberado: false }),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../routes/observabilidade');
  } finally {
    Module._load = originalLoad;
  }
}

let ctx;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/observabilidade', carregarRouterReal());
  ctx = await new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, port: server.address().port }));
  });
});
test.after(() => ctx.server.close());

const BASE = Date.now() - 60 * 60 * 1000;
const T0 = new Date(BASE).toISOString();
const T1 = new Date(BASE + 60 * 1000).toISOString();

function fontesPadrao() {
  estado.consultas = [];
  estado.tabelas = {
    freight_calls: { data: [{ id: 'c1', status: 'preenchida', created_at: T0 }], error: null },
    freight_call_offers: {
      data: [{ call_id: 'c1', status: 'aceita', created_at: T0, responded_at: T1 }],
      error: null,
    },
    operator_audit_events: {
      data: [{ method: 'POST', path: '/fretes', status_code: 201, duration_ms: 120, created_at: T0 }],
      error: null,
    },
    system_incidents: {
      data: [{ kind: 'lentidao', method: 'GET', path: '/dashboard', status_code: 200, duration_ms: 4000, created_at: T0 }],
      error: null,
    },
  };
}

async function buscar(path, superAdmin) {
  const headers = superAdmin == null ? {} : { 'x-test-super': superAdmin ? '1' : '0' };
  const res = await fetch(`http://127.0.0.1:${ctx.port}${path}`, { headers });
  return { status: res.status, body: await res.json() };
}

test('super-admin vê a plataforma inteira, sem filtro de empresa', async () => {
  fontesPadrao();
  const { status, body } = await buscar('/observabilidade/metricas?janela=24h', true);
  assert.equal(status, 200);
  assert.equal(body.disponivel, true);
  assert.equal(body.escopo, 'plataforma');
  assert.equal(body.janela, '24h');
  assert.equal(body.chamada.disponivel, true);
  assert.equal(body.chamada.chamadas.total, 1);
  assert.equal(body.chamada.chamadas.taxa_preenchimento, 1);
  assert.equal(body.chamada.ofertas.por_status.aceita.tempos.p50_ms, 60000);
  assert.equal(body.rotas.escritas.itens[0].rota, '/fretes');
  assert.equal(body.rotas.incidentes.itens[0].lentidao, 1);
  assert.deepEqual(body.avisos, []);
  assert.equal(estado.consultas.length, 4);
  for (const consulta of estado.consultas) {
    assert.ok(
      !consulta.filtros.some(([op, coluna]) => op === 'eq' && coluna === 'empresa_id'),
      `${consulta.tabela} não deve filtrar empresa no escopo plataforma`,
    );
    assert.ok(consulta.filtros.some(([op, coluna]) => op === 'gte' && coluna === 'created_at'));
    assert.ok(consulta.limite > 0, `${consulta.tabela} precisa de teto de linhas`);
  }
});

test('impersonando empresa, todas as consultas filtram empresa_id', async () => {
  fontesPadrao();
  const { status, body } = await buscar('/observabilidade/metricas?empresa_id=emp-9', true);
  assert.equal(status, 200);
  assert.equal(body.escopo, 'empresa');
  assert.equal(estado.consultas.length, 4);
  for (const consulta of estado.consultas) {
    assert.ok(
      consulta.filtros.some(([op, coluna, valor]) => op === 'eq' && coluna === 'empresa_id' && valor === 'emp-9'),
      `${consulta.tabela} deve filtrar empresa_id=emp-9`,
    );
  }
});

test('não-super-admin recebe 403 e sem token 401', async () => {
  fontesPadrao();
  assert.equal((await buscar('/observabilidade/metricas', false)).status, 403);
  assert.equal((await buscar('/observabilidade/metricas', null)).status, 401);
});

test('janela inválida cai para 7d sem erro', async () => {
  fontesPadrao();
  const { status, body } = await buscar('/observabilidade/metricas?janela=90d', true);
  assert.equal(status, 200);
  assert.equal(body.janela, '7d');
});

test('tabela da chamada ausente degrada só a seção, sem 500', async () => {
  fontesPadrao();
  estado.tabelas.freight_calls = { data: null, error: { message: 'relation does not exist' } };
  estado.tabelas.freight_call_offers = { data: null, error: { message: 'relation does not exist' } };
  const { status, body } = await buscar('/observabilidade/metricas', true);
  assert.equal(status, 200);
  assert.equal(body.chamada.disponivel, false);
  assert.match(body.chamada.aviso, /129/);
  assert.equal(body.rotas.escritas.disponivel, true);
  assert.equal(body.rotas.incidentes.disponivel, true);
  assert.equal(body.disponivel, true);
  assert.ok(body.avisos.length >= 1);
});

test('todas as fontes ausentes: disponivel false, ainda sem 500', async () => {
  fontesPadrao();
  for (const tabela of Object.keys(estado.tabelas)) {
    estado.tabelas[tabela] = { data: null, error: { message: 'relation does not exist' } };
  }
  const { status, body } = await buscar('/observabilidade/metricas', true);
  assert.equal(status, 200);
  assert.equal(body.disponivel, false);
  assert.equal(body.rotas.escritas.disponivel, false);
  assert.equal(body.rotas.incidentes.disponivel, false);
  assert.equal(body.avisos.length, 3);
});

test('resposta não expõe ids nem campos de pessoa', async () => {
  fontesPadrao();
  const { body } = await buscar('/observabilidade/metricas', true);
  const texto = JSON.stringify(body);
  for (const proibido of ['"c1"', 'call_id', 'motorista', 'empresa_id', 'actor']) {
    assert.ok(!texto.includes(proibido), `resposta não deve conter ${proibido}`);
  }
});
