'use strict';

// Frente K (2026-12-19) — limite 500 da Torre valia antes do recorte de
// unidade: gerente de filial não via alerta próprio além dos 500 abertos
// mais antigos da empresa. A listagem agora pagina recortando lote a lote.
// Fake mínimo do PostgREST: honra is/eq/gte/in, order e range como o banco
// (filtro da query antes do range), sem ambiente nem rede.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { listarAlertasAbertos } = require('../services/torreAlertService');

class ConsultaFake {
  constructor(db, tabela) {
    this.db = db;
    this.tabela = tabela;
    this.filtros = [];
    this.ordens = [];
    this.faixa = null;
  }

  select() { return this; }
  is(coluna, valor) { this.filtros.push((r) => r[coluna] === valor); return this; }
  eq(coluna, valor) {
    this.db.registros.push({ tabela: this.tabela, tipo: 'eq', coluna, valor });
    this.filtros.push((r) => String(r[coluna]) === String(valor));
    return this;
  }

  gte(coluna, valor) { this.filtros.push((r) => r[coluna] >= valor); return this; }
  in(coluna, valores) {
    const conjunto = new Set(valores.map(String));
    this.filtros.push((r) => conjunto.has(String(r[coluna])));
    return this;
  }

  order(coluna) { this.ordens.push(coluna); return this; }
  range(inicio, fim) { this.faixa = [inicio, fim]; return this; }

  then(resolve) {
    let linhas = (this.db.tabelas[this.tabela] || [])
      .filter((r) => this.filtros.every((f) => f(r)));
    for (const coluna of [...this.ordens].reverse()) {
      linhas = linhas.sort((a, b) => String(a[coluna]).localeCompare(String(b[coluna])));
    }
    if (this.faixa) linhas = linhas.slice(this.faixa[0], this.faixa[1] + 1);
    resolve({ data: linhas, error: null });
  }
}

function bancoFake({ alertas = [], fretes = [] } = {}) {
  const db = {
    tabelas: { torre_alert_states: alertas, fretes },
    registros: [],
    from(tabela) { return new ConsultaFake(db, tabela); },
  };
  return db;
}

let sequencia = 0;
function alerta({ empresa = 'emp-1', frete = null, unidade = null, ...extra } = {}) {
  sequencia += 1;
  const n = String(sequencia).padStart(6, '0');
  return {
    id: `alerta-${n}`,
    empresa_id: empresa,
    entidade_tipo: 'frete',
    entidade_id: frete || `frete-${n}`,
    resolved_at: null,
    escalation_level: 0,
    first_seen_at: new Date(Date.UTC(2026, 11, 19, 0, 0, sequencia)).toISOString(),
    _unidade: unidade,
    ...extra,
  };
}

// Gera alertas + fretes correspondentes (unidade no frete, como em produção).
function cenario(definicoes) {
  sequencia = 0;
  const alertas = [];
  const fretes = [];
  for (const def of definicoes) {
    const a = alerta(def);
    alertas.push(a);
    fretes.push({
      id: a.entidade_id,
      empresa_id: a.empresa_id,
      unidade_operacional_id: def.unidade ?? null,
    });
    delete a._unidade;
  }
  return { alertas, fretes };
}

const repetido = (n, def) => Array.from({ length: n }, () => ({ ...def }));
const restrito = (extra = {}) => ({
  mode: 'LIMITED', allowed_unit_ids: ['uni-1'], effective_filter_unit_ids: [],
  include_legacy_unscoped: false, ...extra,
});

test('K restrito vê alerta próprio além dos 500 de outra filial, sem vazar', async () => {
  const { alertas, fretes } = cenario([
    ...repetido(600, { unidade: 'uni-2' }),
    ...repetido(3, { unidade: 'uni-1' }),
    { empresa: 'emp-2', unidade: 'uni-1' },
  ]);
  const db = bancoFake({ alertas, fretes });
  const r = await listarAlertasAbertos(db, { empresaId: 'emp-1', scope: restrito() });
  assert.equal(r.alertas.length, 3);
  assert.ok(r.alertas.every((a) => a.empresa_id === 'emp-1'));
  assert.equal(r.truncado, false);
  assert.equal(r.varridos, 603);
  // Empresa vai na query (não é filtro em memória depois do limite).
  assert.ok(db.registros.some((x) => x.tabela === 'torre_alert_states'
    && x.tipo === 'eq' && x.coluna === 'empresa_id' && x.valor === 'emp-1'));
});

test('K legado sem unidade além dos 500 só com include_legacy_unscoped', async () => {
  const montar = () => cenario([
    ...repetido(501, { unidade: 'uni-2' }),
    { unidade: null },
  ]);
  const comLegado = montar();
  const r1 = await listarAlertasAbertos(bancoFake(comLegado), {
    empresaId: 'emp-1', scope: restrito({ include_legacy_unscoped: true }),
  });
  assert.equal(r1.alertas.length, 1);

  const semLegado = montar();
  const r2 = await listarAlertasAbertos(bancoFake(semLegado), {
    empresaId: 'emp-1', scope: restrito(),
  });
  assert.equal(r2.alertas.length, 0);
  assert.equal(r2.truncado, false);
});

test('K unidade selecionada recorta até escopo global e exclui legado nulo', async () => {
  const { alertas, fretes } = cenario([
    ...repetido(501, { unidade: 'uni-2' }),
    { unidade: null },
    { unidade: 'uni-1' },
  ]);
  const scope = {
    mode: 'GLOBAL', allowed_unit_ids: ['uni-1', 'uni-2'],
    effective_filter_unit_ids: ['uni-1'], include_legacy_unscoped: true,
  };
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), { empresaId: 'emp-1', scope });
  assert.equal(r.alertas.length, 1);
  assert.equal(r.truncado, false);
});

test('K escopo pleno mantém teto de 500 mais antigos e sinaliza truncado', async () => {
  const { alertas, fretes } = cenario(repetido(600, { unidade: 'uni-2' }));
  const scope = { mode: 'GLOBAL', allowed_unit_ids: [], effective_filter_unit_ids: [] };
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), { empresaId: 'emp-1', scope });
  assert.equal(r.alertas.length, 500);
  assert.equal(r.alertas[0].id, 'alerta-000001');
  assert.equal(r.truncado, true);
  assert.equal(r.varridos, 500);
});

test('K fila de escalados do super-admin filtra na query e cruza empresas', async () => {
  const { alertas, fretes } = cenario([
    ...repetido(600, { unidade: 'uni-2', escalation_level: 0 }),
    { empresa: 'emp-1', unidade: 'uni-1', escalation_level: 3 },
    { empresa: 'emp-2', unidade: 'uni-9', escalation_level: 4 },
  ]);
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), {
    empresaId: null, escaladosSuper: true, scope: null,
  });
  assert.equal(r.alertas.length, 2);
  assert.deepEqual(r.alertas.map((a) => a.empresa_id), ['emp-1', 'emp-2']);
  assert.equal(r.truncado, false);
});

test('K teto de varredura corta com truncado honesto, sem varrer sem fim', async () => {
  const { alertas, fretes } = cenario([
    ...repetido(400, { unidade: 'uni-2' }),
    { unidade: 'uni-1' },
  ]);
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), {
    empresaId: 'emp-1', scope: restrito(), tamanhoLote: 100, tetoVarredura: 300,
  });
  assert.equal(r.alertas.length, 0);
  assert.equal(r.varridos, 300);
  assert.equal(r.truncado, true);
});

test('K ordem estável com first_seen_at empatado não duplica nem pula', async () => {
  const { alertas, fretes } = cenario(repetido(501, { unidade: 'uni-1' }));
  for (const a of alertas) a.first_seen_at = '2026-12-19T00:00:00.000Z';
  alertas.reverse();
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), {
    empresaId: 'emp-1', scope: restrito(),
  });
  assert.equal(r.alertas.length, 500);
  assert.equal(new Set(r.alertas.map((a) => a.id)).size, 500);
  assert.equal(r.alertas[0].id, 'alerta-000001');
  assert.equal(r.truncado, true);
});

test('K resolvidos não ocupam a janela dos abertos', async () => {
  const { alertas, fretes } = cenario([
    ...repetido(600, { unidade: 'uni-1', resolved_at: '2026-12-19T01:00:00.000Z' }),
    { unidade: 'uni-1' },
  ]);
  const r = await listarAlertasAbertos(bancoFake({ alertas, fretes }), {
    empresaId: 'emp-1', scope: restrito(),
  });
  assert.equal(r.alertas.length, 1);
  assert.equal(r.alertas[0].resolved_at, null);
});

test('K fiação da rota: sem limit(500), escopo antes da listagem, truncado exposto', () => {
  const torre = fs.readFileSync(path.join(__dirname, '..', 'routes', 'torre.js'), 'utf8');
  assert.doesNotMatch(torre, /\.limit\(500\)/);
  assert.match(torre, /listarAlertasAbertos\(supabase, \{ empresaId: alvo, escaladosSuper, scope \}\)/);
  assert.match(torre, /truncado: resultado\.truncado/);
  assert.ok(
    torre.indexOf('resolverEscopoOperacional(req, { empresaId: alvo })')
      < torre.indexOf('listarAlertasAbertos(supabase'),
    'escopo resolvido antes de listar',
  );
});
