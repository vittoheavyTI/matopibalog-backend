'use strict';

// Lote 2 (2026-12-14) — Auditoria de Operadores: offset/total real, filtro de
// resultado, `ate` inclusivo, CSV com BOM/aviso de truncamento e recorte
// operacional do gerente (audit.view sem permissions.manage).

const test = require('node:test');
const assert = require('node:assert/strict');

// Mock do supabase ANTES de carregar o controller: builder encadeável que
// registra filtros e devolve página + count configuráveis por teste.
let cenario = { data: [], count: 0, error: null };
let filtros = [];
// Classificação de plataforma (platformUsers) consulta usuarios/templates/
// overrides: cenário próprio por tabela, vazio por padrão.
let classificacao = {
  usuarios: [], permission_templates: [],
  permission_template_permissions: [], user_permission_overrides: [],
};
function builder(tabela) {
  const b = {};
  for (const metodo of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'range']) {
    b[metodo] = (...args) => {
      if (tabela === 'operator_audit_events') filtros.push([metodo, ...args]);
      return b;
    };
  }
  b.then = (resolve) => resolve(tabela === 'operator_audit_events'
    ? { data: cenario.data, count: cenario.count, error: cenario.error }
    : { data: classificacao[tabela] || [], error: null });
  return b;
}
const supabasePath = require.resolve('../config/supabase');
const originalCache = require.cache[supabasePath];
require.cache[supabasePath] = {
  id: supabasePath, filename: supabasePath, loaded: true,
  exports: { from: (tabela) => builder(tabela) },
};
const ctrl = require('../controllers/auditoriaController');
if (originalCache) require.cache[supabasePath] = originalCache;
else delete require.cache[supabasePath];

function fakeRes() {
  return {
    statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    send(b) { this.body = b; return this; },
  };
}

function reqGerente(query = {}) {
  return {
    empresa_id: '11111111-1111-1111-1111-111111111111', query, user: { uid: 'u1' },
    _effectivePermissions: { permissions: { 'audit.view': true } },
  };
}
function reqAdmin(query = {}) {
  return {
    empresa_id: '11111111-1111-1111-1111-111111111111', query, user: { uid: 'u2' },
    _effectivePermissions: { permissions: { 'audit.view': true, 'permissions.manage': true } },
  };
}

test('ate só-data é inclusivo (fim do dia) e de vira início do dia', () => {
  assert.equal(ctrl.normalizarAte('2026-12-14'), '2026-12-14T23:59:59.999');
  assert.equal(ctrl.normalizarDe('2026-12-14'), '2026-12-14T00:00:00.000');
  assert.equal(ctrl.normalizarAte(''), null);
  assert.equal(ctrl.normalizarAte('nao-e-data'), undefined);
});

test('gerente: recorte operacional + resultado + offset/total real', async () => {
  filtros = [];
  cenario = { data: [{ id: 'e1' }], count: 137, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqGerente({ resultado: 'falha', offset: '50', limite: '25', ate: '2026-12-14' }), res);
  assert.equal(res.body.total, 137);
  assert.equal(res.body.offset, 50);
  assert.equal(res.body.limite, 25);
  assert.equal(res.body.truncado, true);
  assert.equal(res.body.escopo, 'operacional');
  assert.ok(filtros.some(([m, col]) => m === 'in' && col === 'module'), 'filtra módulos operacionais');
  assert.ok(filtros.some(([m, col, v]) => m === 'eq' && col === 'success' && v === false));
  assert.ok(filtros.some(([m, col, v]) => m === 'lte' && col === 'created_at' && v === '2026-12-14T23:59:59.999'));
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 50 && b === 74));
});

test('administrador/gestor: sem recorte de módulo, escopo completo', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({}), res);
  assert.equal(res.body.escopo, 'completo');
  assert.ok(!filtros.some(([m]) => m === 'in'));
});

test('CSV: BOM, resultado e aviso de truncamento', async () => {
  filtros = [];
  const evento = {
    created_at: '2026-12-14T10:00:00Z', actor_name: 'Ana', actor_role: 'gerente_frota',
    action: 'update', module: 'fretes', entity_type: 'fretes', entity_id: 'f1',
    method: 'PATCH', path: '/fretes/f1', status_code: 200, success: true,
    reason: null, ip: '10.0.0.1', before_snapshot: null, after_snapshot: null,
  };
  cenario = { data: [evento], count: 900, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ formato: 'csv' }), res);
  assert.ok(String(res.body).startsWith('\uFEFF'), 'BOM presente');
  assert.match(String(res.body), /resultado/);
  assert.match(String(res.body), /sucesso/);
  assert.match(String(res.body), /AVISO: exportação truncada em 1 de 900/);
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 0 && b === 499), 'CSV até o teto de 500');
});

test('validações: sem empresa, período invertido e resultado inválido = 400 pt-BR', async () => {
  let res = fakeRes();
  await ctrl.getAuditoriaOperadores({ empresa_id: null, query: {}, user: { is_super_admin: true } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Selecione uma empresa/);

  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ de: '2026-12-15', ate: '2026-12-14' }), res);
  assert.equal(res.statusCode, 400);

  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ resultado: 'talvez' }), res);
  assert.equal(res.statusCode, 400);
});

test('super-admin empresa_id=todas: sem recorte de empresa (todas as empresas)', async () => {
  filtros = [];
  cenario = { data: [{ id: 'e1', empresa_id: '22222222-2222-4222-8222-222222222222' }], count: 1, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(
    { empresa_id: 'todas', query: { empresa_id: 'todas' }, user: { uid: 's1', is_super_admin: true } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!filtros.some(([m, col]) => m === 'eq' && col === 'empresa_id'), 'não filtra empresa');
});

test('cliente com empresa_id=todas continua preso à empresa dele', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ empresa_id: 'todas' }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(
    filtros.some(([m, col, v]) => m === 'eq' && col === 'empresa_id' && v === '11111111-1111-1111-1111-111111111111'),
    'filtra pela empresa do token, nunca todas');
});

// Auditoria PR #633 (2026-12-31): defeitos no código vivo vindo do lote
// superado pela #637 — datas inexistentes, perfil interno no payload,
// CSV/formula injection residual e paginação fracionária.

test('datas inexistentes são rejeitadas (inclusive AAAA-MM-DD)', () => {
  for (const invalida of [
    '2026-02-30', '2026-13-01', '2026-00-10', '2026-01-00', '2026-04-31',
    '2026-02-29', '2026-02-30T10:00:00Z', '2026-12-14T25:00:00',
    '2026-12-14T10:60:00', '2026/02/30', '2026-2-3', '30/02/2026', 'lixo',
  ]) {
    assert.equal(ctrl.normalizarDe(invalida), undefined, `de=${invalida}`);
    assert.equal(ctrl.normalizarAte(invalida), undefined, `ate=${invalida}`);
  }
});

test('datas válidas e limites são aceitos', () => {
  assert.equal(ctrl.normalizarDe('2024-02-29'), '2024-02-29T00:00:00.000');
  assert.equal(ctrl.normalizarAte('2024-02-29'), '2024-02-29T23:59:59.999');
  assert.equal(ctrl.normalizarDe('2026-01-01'), '2026-01-01T00:00:00.000');
  assert.equal(ctrl.normalizarAte('2026-12-31'), '2026-12-31T23:59:59.999');
  assert.equal(ctrl.normalizarDe('2026-12-14T10:30:00Z'), '2026-12-14T10:30:00Z');
  assert.equal(ctrl.normalizarDe('2026-12-14T10:30'), '2026-12-14T10:30');
  assert.equal(ctrl.normalizarDe(''), null);
  assert.equal(ctrl.normalizarAte(null), null);
});

test('período com data inexistente responde 400 pt-BR sem consultar', async () => {
  filtros = [];
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ de: '2026-02-30', ate: '2026-03-01' }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Período inválido/);
  assert.equal(filtros.length, 0, 'não chega ao banco');
});

test('cliente com empresa_id de outra empresa continua preso à dele', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(
    reqAdmin({ empresa_id: '22222222-2222-4222-8222-222222222222' }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(filtros.some(([m, col, v]) => m === 'eq' && col === 'empresa_id'
    && v === '11111111-1111-1111-1111-111111111111'));
  assert.ok(!filtros.some(([, , v]) => v === '22222222-2222-4222-8222-222222222222'));
});

test('gerente pedindo módulo de governança mantém recorte operacional', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqGerente({ modulo: 'admin' }), res);
  assert.equal(res.body.escopo, 'operacional');
  const recorte = filtros.find(([m, col]) => m === 'in' && col === 'module');
  assert.ok(recorte && !recorte[2].includes('admin'), 'admin fora do recorte');
  assert.ok(filtros.some(([m, col, v]) => m === 'eq' && col === 'module' && v === 'admin'),
    'filtro pedido cruza com o recorte (resultado vazio, sem vazamento)');
});

test('super-admin em empresa específica filtra só ela, escopo completo', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores({
    empresa_id: '22222222-2222-4222-8222-222222222222',
    query: { empresa_id: '22222222-2222-4222-8222-222222222222' },
    user: { uid: 's1', is_super_admin: true },
  }, res);
  assert.equal(res.body.escopo, 'completo');
  assert.ok(filtros.some(([m, col, v]) => m === 'eq' && col === 'empresa_id'
    && v === '22222222-2222-4222-8222-222222222222'));
  assert.ok(!filtros.some(([m]) => m === 'in'));
});

// Fixture LITERAL do formato real (operatorAudit.js): actor_role é
// user.role || user.tipo = 'admin'/'motorista'; suporte não vira
// stable_key no actor_role. Super-admin: is_super_admin=true. Analista:
// tipo 'admin', flag false, template de suporte na classificação.
const EMPRESA = '11111111-1111-1111-1111-111111111111';
const SUPER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUPORTE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN_EMPRESA_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MOTORISTA_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
function eventosLiterais() {
  return [
    {
      id: 'e-super', empresa_id: EMPRESA, actor_user_id: SUPER_ID,
      actor_name: 'Nome Real do Super', actor_role: 'admin',
      is_super_admin: true, module: 'fretes', success: true,
      reason: 'Ajuste feito pelo analista_pleno_suporte_ti',
      before_snapshot: {
        usuario: {
          nome: 'Nome Real do Super', email: 'super@interno.exemplo',
          is_super_admin: true,
          stable_key: 'analista_senior_gerente_suporte_ti',
          display_name: 'Analista Sênior — Gerente de Suporte TI',
        },
        valor: 1,
      },
      after_snapshot: {
        template: {
          stable_key: 'analista_pleno_suporte_ti',
          display_name: 'Analista Pleno — Suporte TI',
          descricao: 'Perfil legado migrado para Analista Pleno — Suporte TI.',
        },
        metadata: { stable_key: 'analista_junior_suporte_ti', actor_is_super_admin: true },
        perfis: ['analista_suporte', 'administrador'],
        analista_junior_suporte_ti: { tickets: 3 },
      },
    },
    {
      id: 'e-suporte', empresa_id: EMPRESA, actor_user_id: SUPORTE_ID,
      actor_name: 'Nome Real da Analista', actor_role: 'admin',
      is_super_admin: false, module: 'tickets', success: true,
      before_snapshot: null,
      after_snapshot: { stable_key: 'gestor', display_name: 'Gestor da Empresa' },
    },
    {
      id: 'e-admin', empresa_id: EMPRESA, actor_user_id: ADMIN_EMPRESA_ID,
      actor_name: 'Admin da Empresa', actor_role: 'admin',
      is_super_admin: false, module: 'fretes', success: true,
      before_snapshot: null,
      after_snapshot: { stable_key: 'administrador', display_name: 'Administrador' },
    },
    {
      id: 'e-motorista', empresa_id: EMPRESA, actor_user_id: MOTORISTA_ID,
      actor_name: 'Motorista da Empresa', actor_role: 'motorista',
      is_super_admin: false, module: 'fretes', success: true,
      before_snapshot: null, after_snapshot: null,
    },
  ];
}
function classificarSuporte() {
  classificacao = {
    usuarios: [
      { id: SUPER_ID, empresa_id: EMPRESA, is_super_admin: true, permission_template_id: null },
      { id: SUPORTE_ID, empresa_id: EMPRESA, is_super_admin: false, permission_template_id: 'tpl-suporte' },
      { id: ADMIN_EMPRESA_ID, empresa_id: EMPRESA, is_super_admin: false, permission_template_id: 'tpl-admin' },
      { id: MOTORISTA_ID, empresa_id: EMPRESA, is_super_admin: false, permission_template_id: 'tpl-motorista' },
    ],
    permission_templates: [
      { id: 'tpl-suporte', stable_key: 'analista_pleno_suporte_ti' },
      { id: 'tpl-admin', stable_key: 'administrador' },
      { id: 'tpl-motorista', stable_key: 'motorista' },
    ],
    permission_template_permissions: [],
    user_permission_overrides: [],
  };
}

test('cliente não vê perfil interno no payload; ator da empresa preservado', async () => {
  classificarSuporte();
  cenario = { data: eventosLiterais(), count: 4, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({}), res);
  const [superEv, suporteEv, adminEv, motoristaEv] = res.body.eventos;

  for (const ev of [superEv, suporteEv]) {
    assert.equal(ev.actor_name, 'Suporte Matopiba');
    assert.equal(ev.actor_role, null);
    assert.equal(ev.actor_user_id, null);
    assert.equal(ev.is_super_admin, false);
  }
  const texto = JSON.stringify(res.body.eventos);
  for (const vazamento of [
    'Nome Real do Super', 'Nome Real da Analista',
    'analista_senior_gerente_suporte_ti', 'analista_pleno_suporte_ti',
    'analista_junior_suporte_ti', 'analista_suporte',
    'Analista Sênior — Gerente de Suporte TI', 'Analista Pleno — Suporte TI',
    'super@interno.exemplo', SUPER_ID, SUPORTE_ID,
  ]) {
    assert.ok(!texto.includes(vazamento), `não vaza ${vazamento}`);
  }
  assert.equal(superEv.before_snapshot.usuario.nome, 'Suporte Matopiba');
  assert.equal(superEv.before_snapshot.usuario.is_super_admin, false);
  assert.equal(superEv.before_snapshot.usuario.stable_key, null);
  assert.equal(superEv.before_snapshot.valor, 1, 'dado operacional preservado');
  assert.equal(superEv.after_snapshot.metadata.actor_is_super_admin, false);
  assert.deepEqual(superEv.after_snapshot.perfis, ['Suporte Matopiba', 'administrador']);

  assert.equal(adminEv.actor_name, 'Admin da Empresa');
  assert.equal(adminEv.actor_role, 'admin');
  assert.equal(adminEv.actor_user_id, ADMIN_EMPRESA_ID);
  assert.equal(adminEv.after_snapshot.stable_key, 'administrador');
  assert.equal(adminEv.after_snapshot.display_name, 'Administrador');
  assert.equal(motoristaEv.actor_name, 'Motorista da Empresa');
  assert.equal(motoristaEv.actor_role, 'motorista');
  assert.equal(suporteEv.after_snapshot.stable_key, 'gestor',
    'snapshot de perfil da empresa não é mascarado');
});

test('gerente também recebe payload mascarado (recorte operacional)', async () => {
  classificarSuporte();
  cenario = { data: eventosLiterais(), count: 4, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqGerente({}), res);
  assert.equal(res.body.escopo, 'operacional');
  assert.equal(res.body.eventos[0].actor_name, 'Suporte Matopiba');
  assert.equal(res.body.eventos[1].actor_name, 'Suporte Matopiba');
});

test('CSV do cliente sai mascarado igual ao payload', async () => {
  classificarSuporte();
  cenario = { data: eventosLiterais(), count: 4, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ formato: 'csv' }), res);
  const csv = String(res.body);
  assert.ok(csv.includes('Suporte Matopiba'));
  assert.ok(csv.includes('Admin da Empresa'));
  for (const vazamento of [
    'Nome Real do Super', 'Nome Real da Analista',
    'analista_pleno_suporte_ti', 'Analista Pleno — Suporte TI', SUPER_ID,
  ]) {
    assert.ok(!csv.includes(vazamento), `CSV não vaza ${vazamento}`);
  }
});

test('super-admin vê o evento como gravado, sem máscara', async () => {
  classificarSuporte();
  cenario = { data: eventosLiterais(), count: 4, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores({
    empresa_id: EMPRESA, query: {},
    user: { uid: 's1', is_super_admin: true },
  }, res);
  assert.equal(res.body.eventos[0].actor_name, 'Nome Real do Super');
  assert.equal(res.body.eventos[0].actor_role, 'admin');
  assert.equal(res.body.eventos[0].is_super_admin, true);
  assert.equal(res.body.eventos[1].actor_name, 'Nome Real da Analista');
});

test('CSV: formula injection residual e quebras/vírgula escapadas', () => {
  assert.equal(ctrl.csvEscape('\tfoo'), "'\tfoo");
  assert.equal(ctrl.csvEscape('\rfoo'), '"\'\rfoo"');
  assert.equal(ctrl.csvEscape('\r=cmd'), '"\'\r=cmd"');
  assert.equal(ctrl.csvEscape('\n=cmd'), '"\'\n=cmd"');
  assert.equal(ctrl.csvEscape('  @cmd'), "'  @cmd");
  assert.equal(ctrl.csvEscape(' =cmd'), "' =cmd");
  assert.equal(ctrl.csvEscape('\t+cmd'), "'\t+cmd");
  assert.equal(ctrl.csvEscape('\t-cmd'), "'\t-cmd");
  assert.equal(ctrl.csvEscape(' \t\r\n=cmd'), '"\' \t\r\n=cmd"');
  assert.equal(ctrl.csvEscape('=cmd'), "'=cmd");
  assert.equal(ctrl.csvEscape('+cmd'), "'+cmd");
  assert.equal(ctrl.csvEscape('-cmd'), "'-cmd");
  assert.equal(ctrl.csvEscape('@cmd'), "'@cmd");
  assert.equal(ctrl.csvEscape('\nfoo'), '"\nfoo"', 'quebra sem fórmula só cita');
  assert.equal(ctrl.csvEscape(null), '');
  assert.equal(ctrl.csvEscape(42), '42');
  assert.equal(ctrl.csvEscape('a\rb'), '"a\rb"');
  assert.equal(ctrl.csvEscape('a,b'), '"a,b"');
  assert.equal(ctrl.csvEscape('a;b'), '"a;b"');
  assert.equal(ctrl.csvEscape('a"b'), '"a""b"');
  assert.equal(ctrl.csvEscape('a\nb'), '"a\nb"');
  assert.equal(ctrl.csvEscape('Frete criado'), 'Frete criado');
});

test('paginação: limite/offset fracionários e fora da faixa são inteiros seguros', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  let res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ limite: '25.9', offset: '50.7' }), res);
  assert.equal(res.body.limite, 25);
  assert.equal(res.body.offset, 50);
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 50 && b === 74));

  filtros = [];
  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ limite: '99999', offset: '-5' }), res);
  assert.equal(res.body.limite, 500);
  assert.equal(res.body.offset, 0);

  filtros = [];
  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ limite: 'abc', offset: 'xyz' }), res);
  assert.equal(res.body.limite, 100);
  assert.equal(res.body.offset, 0);
});

test('paginação: teto de offset e desempate de ordenação id desc', async () => {
  assert.equal(ctrl.OFFSET_MAXIMO, 10000);
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  let res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ offset: '999999999', limite: '100' }), res);
  assert.equal(res.body.offset, 10000, 'offset limitado ao teto declarado');
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 10000 && b === 10099));

  filtros = [];
  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ offset: 'Infinity' }), res);
  assert.equal(res.body.offset, 10000);

  filtros = [];
  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ offset: '10000.9' }), res);
  assert.equal(res.body.offset, 10000);

  const ordens = filtros.filter(([m]) => m === 'order');
  assert.deepEqual(ordens, [
    ['order', 'created_at', { ascending: false }],
    ['order', 'id', { ascending: false }],
  ], 'created_at desc com desempate id desc');
});

test('gestor (permissions.manage) escopo completo; gerente operacional', async () => {
  cenario = { data: [], count: 0, error: null };
  let res = fakeRes();
  await ctrl.getAuditoriaOperadores({
    empresa_id: EMPRESA, query: {}, user: { uid: 'g1' },
    _effectivePermissions: { permissions: { 'audit.view': true, 'permissions.manage': true } },
  }, res);
  assert.equal(res.body.escopo, 'completo');

  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqGerente({}), res);
  assert.equal(res.body.escopo, 'operacional');
});
