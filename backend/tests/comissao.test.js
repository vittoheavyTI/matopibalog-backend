const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const { calcularComissao, deveComissionar } = require('../utils/comissao');

// ─── Regra pura de comissão ───────────────────────────────────────────────────

test('autônomo com percentual_comissao=12 → comissão 0', () => {
  assert.equal(calcularComissao(1000, 12, 'autonomo'), 0);
});

test('vinculado (transportadora) com percentual_comissao=12 → comissão normal', () => {
  assert.equal(calcularComissao(1000, 12, 'transportadora'), 120);
});

test('tipo desconhecido/null/undefined/vazio → comissão 0 (nunca assume 12%)', () => {
  assert.equal(calcularComissao(1000, 12, null), 0);
  assert.equal(calcularComissao(1000, 12, undefined), 0);
  assert.equal(calcularComissao(1000, 12, ''), 0);
  assert.equal(calcularComissao(1000, 12, '   '), 0);
});

test('valores não numéricos → comissão 0 (sem NaN no contrato)', () => {
  assert.equal(calcularComissao('abc', 12, 'transportadora'), 0);
  assert.equal(calcularComissao(1000, 'xx', 'transportadora'), 0);
  assert.equal(calcularComissao(undefined, undefined, 'transportadora'), 0);
});

test('vinculado com percentual 0 → comissão 0 (respeita percentual cadastrado)', () => {
  assert.equal(calcularComissao(1000, 0, 'transportadora'), 0);
});

test('deveComissionar: só vinculado com tipo conhecido', () => {
  assert.equal(deveComissionar('transportadora'), true);
  assert.equal(deveComissionar('autonomo'), false);
  assert.equal(deveComissionar(null), false);
  assert.equal(deveComissionar(''), false);
});

// ─── Integração: fretesController.create zera comissao_calculada p/ autônomo ───
// Reaproveita o padrão de mock de fretesDataFilter.test.js (Module._load) para
// injetar um supabase falso sem tocar em banco/env. utils/comissao é carregado
// de verdade (a regra sob teste).

const controllerPath = require.resolve('../controllers/fretesController');

const criarControllerCreate = (tipoEmpresa) => {
  const builder = () => {
    const ctx = { insertPayload: null };
    return {
      select() { return this; },
      insert(payload) { ctx.insertPayload = payload; return this; },
      eq() { return this; },
      async single() {
        // Chamada de INSERT (fretes): devolve o registro criado
        if (ctx.insertPayload !== null) {
          return { data: { id: 'frete-1', ...ctx.insertPayload }, error: null };
        }
        // Chamadas de leitura, roteadas pelo nome da tabela
        if (ctx.tabela === 'usuarios') {
          return { data: { status: 'ativo' }, error: null };
        }
        if (ctx.tabela === 'motoristas') {
          return { data: { placa_veiculo: 'ABC1D23', percentual_comissao: 12, empresa_id: 'empresa-1' }, error: null };
        }
        if (ctx.tabela === 'empresas') {
          return { data: { tipo: tipoEmpresa }, error: null };
        }
        return { data: null, error: null };
      },
      _setTabela(t) { ctx.tabela = t; return this; }
    };
  };

  const supabaseMock = { from(tabela) { return builder()._setTabela(tabela); } };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];

  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      if (request === '../services/notificacaoService') {
        return { notificarFreteCriado: async () => null };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    return require(controllerPath);
  } finally {
    Module._load = originalLoad;
  }
};

const executarCreate = async (tipoEmpresa) => {
  const controller = criarControllerCreate(tipoEmpresa);
  let resposta = null;
  await controller.create(
    {
      body: { origem: 'A', destino: 'B', valor_frete: 1000 },
      user: { role: 'motorista', uid: 'motorista-1', is_super_admin: false }
    },
    {
      status(status) {
        return { json(body) { resposta = { status, body }; } };
      }
    }
  );
  return resposta;
};

// Frente app (2026-12-15): autônomo lança e não recebe comissão fabricada na
// resposta; vinculado NÃO lança viagem (403) — quem lança é a empresa.
test('create: autônomo lança, sem comissao_calculada na resposta', async () => {
  const resp = await executarCreate('autonomo');
  assert.equal(resp.status, 201);
  assert.equal(resp.body.comissao_calculada, undefined);
  assert.equal(resp.body.comissao_valor, null);
  assert.equal(resp.body.tipo_remuneracao, 'autonomo');
});

test('create: vinculado (transportadora) não lança viagem → 403', async () => {
  const resp = await executarCreate('transportadora');
  assert.equal(resp.status, 403);
});

test('create: tipo de empresa desconhecido → 403 fail-closed', async () => {
  const resp = await executarCreate(null);
  assert.equal(resp.status, 403);
});

// NOTA: "frete cancelado fora do cálculo" e "gastos pendentes/rejeitados fora do
// resultado" são garantidos pelos filtros já existentes do dashboardController
// (naoCancelado + status IN ['aprovado','finalizado']), inalterados por este PR e
// cobertos pela regressão do PR #232 — não re-testados aqui para evitar mock pesado.

// ─── Paga comissão? (flag por motorista, migration 104) ─────────────────────
const { validarComissao, parsePercentual, percentualEfetivo } = require('../utils/comissao');

test('paga_comissao=false → comissão 0 mesmo com percentual preservado', () => {
  assert.equal(calcularComissao(1000, 12, 'transportadora', false), 0);
  assert.equal(deveComissionar('transportadora', false), false);
  assert.equal(percentualEfetivo(12, false), 0);
});

test('paga_comissao=true/ausente mantém regra histórica', () => {
  assert.equal(calcularComissao(1000, 12, 'transportadora', true), 120);
  assert.equal(calcularComissao(1000, 12, 'transportadora', undefined), 120);
  assert.equal(calcularComissao(1000, 0, 'transportadora', undefined), 0);
});

test('validarComissao: Sim com percentual pt-BR', () => {
  assert.deepEqual(validarComissao({ paga_comissao: true, percentual_comissao: '12,5' }),
    { ok: true, paga_comissao: true, percentual_comissao: 12.5 });
  assert.equal(parsePercentual('12%'), 12);
});

test('validarComissao: Não preserva percentual e não exige', () => {
  assert.deepEqual(validarComissao({ paga_comissao: false, percentual_comissao: 12 }),
    { ok: true, paga_comissao: false, percentual_comissao: 12 });
  assert.equal(validarComissao({ paga_comissao: 'não' }).ok, true);
});

test('validarComissao: Sim sem percentual válido / fora da faixa → erro pt-BR', () => {
  assert.equal(validarComissao({ paga_comissao: true, percentual_comissao: 0 }).ok, false);
  assert.equal(validarComissao({ paga_comissao: true, percentual_comissao: 101 }).ok, false);
  assert.equal(validarComissao({ paga_comissao: true, percentual_comissao: 'abc' }).ok, false);
  assert.equal(validarComissao({ paga_comissao: 'talvez' }).ok, false);
});

test('validarComissao: legado sem flag deriva do percentual', () => {
  assert.equal(validarComissao({ percentual_comissao: 12 }).paga_comissao, true);
  assert.equal(validarComissao({ percentual_comissao: 0 }).paga_comissao, false);
});
