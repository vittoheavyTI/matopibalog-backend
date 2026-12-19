'use strict';

// Frente P (2026-12-19) — job torreAlertas lia 500 vencidos/rodada sem
// ORDER BY: com mais de 500, o mesmo subconjunto podia voltar sempre e
// alerta além dele nunca era avaliado/escalado; regra desligada decidia
// 'nenhuma' sem empurrar next_escalation_at, ocupando vaga para sempre.
// Rotação justa: nunca avaliados (nulo) primeiro, vencidos mais antigos
// depois, regra desligada fora da janela. Fake mínimo do PostgREST honra
// is/eq/not/or/in/order/limit/update/insert como o banco, sem rede.

// Intercepta config/supabase antes de carregar o job: createClient real
// derruba o Node 20 do CI (realtime-js sem WebSocket nativo) e o banco
// aqui é sempre o fake injetado.
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (/[\\/]config[\\/]supabase$/.test(request) || request.endsWith('config/supabase')) {
    return { from: () => { throw new Error('stub: use o db injetado'); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { avaliarAlertas } = require('../jobs/torreAlertas');

Module._load = originalLoad;

const AGORA = new Date('2026-12-19T17:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

class ConsultaFake {
  constructor(db, tabela) {
    this.db = db;
    this.tabela = tabela;
    this.filtros = [];
    this.ordens = [];
    this.limiteN = null;
    this.atualizacao = null;
    this.insercao = null;
  }

  select() { return this; }
  is(coluna, valor) { this.filtros.push((r) => r[coluna] === valor); return this; }
  eq(coluna, valor) {
    this.filtros.push((r) => r[coluna] === valor || String(r[coluna]) === String(valor));
    return this;
  }

  in(coluna, valores) {
    const conjunto = new Set(valores.map(String));
    this.filtros.push((r) => conjunto.has(String(r[coluna])));
    return this;
  }

  not(coluna, operador, valor) {
    assert.equal(operador, 'in');
    const conjunto = new Set(String(valor).replace(/^\(|\)$/g, '').split(','));
    this.filtros.push((r) => !conjunto.has(String(r[coluna])));
    return this;
  }

  or(expressao) {
    const limite = expressao.match(/next_escalation_at\.lte\.([^,]+)/)[1];
    this.filtros.push((r) => r.next_escalation_at === null || r.next_escalation_at <= limite);
    return this;
  }

  order(coluna, { ascending = true, nullsFirst = false } = {}) {
    this.ordens.push({ coluna, ascending, nullsFirst });
    return this;
  }

  limit(n) { this.limiteN = n; return this; }
  update(dados) { this.atualizacao = dados; return this; }
  insert(dados) { this.insercao = dados; return this; }

  executar() {
    const tabela = this.db.tabelas[this.tabela] || (this.db.tabelas[this.tabela] = []);
    if (this.insercao) {
      tabela.push(this.insercao);
      return { data: null, error: null };
    }
    let linhas = tabela.filter((r) => this.filtros.every((f) => f(r)));
    if (this.atualizacao) {
      for (const linha of linhas) Object.assign(linha, this.atualizacao);
      return { data: linhas, error: null };
    }
    for (const { coluna, ascending, nullsFirst } of [...this.ordens].reverse()) {
      linhas = [...linhas].sort((a, b) => {
        const va = a[coluna]; const vb = b[coluna];
        if (va === null && vb === null) return 0;
        if (va === null) return nullsFirst ? -1 : 1;
        if (vb === null) return nullsFirst ? 1 : -1;
        const cmp = String(va).localeCompare(String(vb));
        return ascending ? cmp : -cmp;
      });
    }
    if (this.limiteN !== null) linhas = linhas.slice(0, this.limiteN);
    return { data: linhas, error: null };
  }

  then(resolve) { resolve(this.executar()); }
}

function bancoFake(tabelas = {}) {
  const db = {
    tabelas: {
      torre_alert_rules: [], torre_alert_states: [], torre_alert_events: [],
      fretes: [], usuarios: [], ...tabelas,
    },
    from(tabela) { return new ConsultaFake(db, tabela); },
  };
  return db;
}

let sequencia = 0;
function alerta(extra = {}) {
  sequencia += 1;
  const n = String(sequencia).padStart(6, '0');
  return {
    id: `alerta-${n}`,
    empresa_id: 'emp-1',
    regra: 'ocorrencia_aberta',
    severidade: 'S3',
    titulo: 'Alerta de teste',
    alert_key: `chave-${n}`,
    entidade_tipo: 'frete',
    entidade_id: `frete-${n}`,
    estado: 'aberto',
    escalation_level: 0,
    first_seen_at: iso(AGORA.getTime() - 60 * 60000),
    ack_at: iso(AGORA.getTime() - 30 * 60000),
    resolved_at: null,
    adiado_ate: null,
    last_notified_at: null,
    next_escalation_at: null,
    ...extra,
  };
}

function depsFake() {
  const chamadas = { empresa: [], usuario: [], email: [] };
  return {
    chamadas,
    criarEmpresa: async (...args) => { chamadas.empresa.push(args); },
    criarUsuario: async (...args) => { chamadas.usuario.push(args); },
    enviar: async (...args) => { chamadas.email.push(args); },
  };
}

test('mais de 500 vencidos: nunca avaliados entram primeiro e o resto na rodada seguinte, sem repetir', async () => {
  // 600 já vencidos inseridos ANTES dos 3 nunca avaliados: sem ORDER BY a
  // rodada pegaria os 500 primeiros da inserção e os 3 ficariam de fora.
  const vencidos = Array.from({ length: 600 }, () => alerta({
    next_escalation_at: iso(AGORA.getTime() - 60000),
  }));
  const nuncaAvaliados = Array.from({ length: 3 }, () => alerta());
  const db = bancoFake({ torre_alert_states: [...vencidos, ...nuncaAvaliados] });
  const deps = depsFake();

  const rodada1 = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada1.avaliados, 500);
  assert.equal(rodada1.limite_atingido, true);
  for (const a of nuncaAvaliados) {
    assert.ok(a.next_escalation_at > AGORA.toISOString(), 'nunca avaliado foi avaliado na 1ª rodada');
  }

  const rodada2 = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada2.avaliados, 103);
  assert.equal(rodada2.limite_atingido, false);
  // Todos os 603 avaliados exatamente uma vez (aguardar empurra a janela).
  for (const a of [...vencidos, ...nuncaAvaliados]) {
    assert.ok(a.next_escalation_at > AGORA.toISOString());
  }
  assert.equal(deps.chamadas.empresa.length + deps.chamadas.usuario.length, 0);
});

test('600 alertas de regra desligada não ocupam a rodada; religar volta a avaliar sem espera', async () => {
  const desligados = Array.from({ length: 600 }, () => alerta());
  const ativos = Array.from({ length: 3 }, () => alerta({ regra: 'sem_comprovante' }));
  const db = bancoFake({
    torre_alert_rules: [{ regra: 'ocorrencia_aberta', ativo: false }],
    torre_alert_states: [...desligados, ...ativos],
  });
  const deps = depsFake();

  const rodada = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada.avaliados, 3);
  assert.equal(rodada.limite_atingido, false);
  for (const a of ativos) assert.ok(a.next_escalation_at > AGORA.toISOString());
  for (const a of desligados) assert.equal(a.next_escalation_at, null);

  db.tabelas.torre_alert_rules[0].ativo = true;
  const religada = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(religada.avaliados, 500);
  assert.equal(religada.limite_atingido, true);
});

test("decisão 'nenhuma' fora do catálogo empurra rechecagem e sai da janela", async () => {
  const legado = alerta({ regra: 'regra_legada_x' });
  const db = bancoFake({
    torre_alert_rules: [{ regra: 'regra_legada_x', ativo: false }],
    torre_alert_states: [legado],
  });
  const deps = depsFake();

  const rodada = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada.avaliados, 1);
  assert.equal(legado.next_escalation_at, iso(AGORA.getTime() + 60 * 60000));
  assert.equal(deps.chamadas.empresa.length + deps.chamadas.usuario.length, 0);

  const seguinte = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(seguinte.avaliados, 0);
});

test('S1 escala ao super-admin uma vez; rodada de +5 min não duplica notificação nem e-mail', async () => {
  const s1 = alerta({
    regra: 'ocorrencia_critica', severidade: 'S1', ack_at: null,
    first_seen_at: iso(AGORA.getTime() - 70 * 60000),
  });
  const db = bancoFake({
    torre_alert_states: [s1],
    usuarios: [{ id: 'sup-1', email: 'sup@exemplo.com', is_super_admin: true, status: 'ativo' }],
  });
  const deps = depsFake();

  const rodada = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada.escalados, 1);
  assert.equal(s1.escalation_level, 3);
  assert.equal(deps.chamadas.usuario.length, 1);
  assert.equal(deps.chamadas.usuario[0][0], 'sup-1');
  assert.equal(deps.chamadas.usuario[0][1].empresa_id, 'emp-1');
  assert.match(deps.chamadas.usuario[0][1].dedupe_key, /^torre:/);
  assert.equal(deps.chamadas.email.length, 1);
  assert.equal(deps.chamadas.empresa.length, 0);

  const seguinte = await avaliarAlertas({
    agora: new Date(AGORA.getTime() + 5 * 60000), db, ...deps,
  });
  assert.equal(seguinte.avaliados, 1);
  assert.equal(seguinte.escalados + seguinte.notificados, 0);
  assert.equal(deps.chamadas.usuario.length, 1);
  assert.equal(deps.chamadas.email.length, 1);
});

test('notificação à empresa preserva unidade do frete (recorte D/K) e dedupe', async () => {
  const s2 = alerta({
    regra: 'localizacao_atencao', severidade: 'S2', ack_at: null,
    escalation_level: 1,
    first_seen_at: iso(AGORA.getTime() - 130 * 60000),
  });
  const db = bancoFake({
    torre_alert_states: [s2],
    fretes: [{ id: s2.entidade_id, empresa_id: 'emp-1', unidade_operacional_id: 'uni-9' }],
  });
  const deps = depsFake();

  const rodada = await avaliarAlertas({ agora: AGORA, db, ...deps });
  assert.equal(rodada.notificados, 1);
  assert.equal(deps.chamadas.empresa.length, 1);
  const [empresaId, dados, opcoes] = deps.chamadas.empresa[0];
  assert.equal(empresaId, 'emp-1');
  assert.match(dados.dedupe_key, /^torre:/);
  assert.equal(opcoes.unidade_operacional_id, 'uni-9');
  assert.equal(opcoes.permissao, 'reports.operational.view');
  assert.equal(deps.chamadas.usuario.length, 0);
});

test('fiação: rotação ordenada, regra desligada fora da query, teto de 500 mantido', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'jobs', 'torreAlertas.js'), 'utf8');
  assert.match(fonte, /\.order\('next_escalation_at', \{ ascending: true, nullsFirst: true \}\)/);
  assert.match(fonte, /\.order\('first_seen_at', \{ ascending: true \}\)/);
  assert.match(fonte, /consulta\.not\('regra', 'in'/);
  assert.match(fonte, /\.limit\(LIMITE_RODADA\)/);
  assert.match(fonte, /const LIMITE_RODADA = 500;/);
});
