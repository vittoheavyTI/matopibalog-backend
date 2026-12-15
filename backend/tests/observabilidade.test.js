'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  redigirMensagem,
  normalizarPath,
  fingerprintDe,
  montarIncidente,
  tentarAlerta,
  registrarIncidente,
  _ultimosAlertas,
} = require('../services/observabilidadeService');
const { deveCapturar } = require('../middlewares/incidentCapture');

test('redige segredo, CPF e e-mail da mensagem', () => {
  const msg = redigirMensagem('falha token=abc123 cpf 123.456.789-09 para joao@empresa.com Bearer xyz.123');
  assert.ok(!msg.includes('abc123'));
  assert.ok(!msg.includes('123.456.789-09'));
  assert.ok(!msg.includes('joao@empresa.com'));
  assert.ok(!msg.includes('xyz.123'));
});

test('normaliza path e fingerprint agrupa ids diferentes', () => {
  const a = fingerprintDe({ kind: 'erro_5xx', method: 'GET', path: '/fretes/123?x=1', statusCode: 500 });
  const b = fingerprintDe({ kind: 'erro_5xx', method: 'GET', path: '/fretes/987', statusCode: 500 });
  assert.equal(a, b);
  assert.equal(normalizarPath('/fretes/123/itens'), '/fretes/:id/itens');
});

test('monta incidente com severidade por tipo', () => {
  assert.equal(montarIncidente({ kind: 'excecao', message: 'x' }).severity, 'critica');
  assert.equal(montarIncidente({ kind: 'erro_5xx', statusCode: 503, message: 'x' }).severity, 'alta');
  assert.equal(montarIncidente({ kind: 'lentidao', message: 'x' }).severity, 'media');
});

test('captura 5xx e lentidão, ignora health/observabilidade', () => {
  const req = (path) => ({ originalUrl: path, path });
  assert.equal(deveCapturar(req('/fretes'), 500, 10, {}), 'erro_5xx');
  assert.equal(deveCapturar(req('/fretes'), 200, 4000, {}), 'lentidao');
  assert.equal(deveCapturar(req('/fretes'), 200, 100, {}), null);
  assert.equal(deveCapturar(req('/health'), 500, 10, {}), null);
  assert.equal(deveCapturar(req('/observabilidade/resumo'), 500, 10, {}), null);
});

test('alerta sem destinatário fica sem_configuracao, nunca finge envio', async () => {
  _ultimosAlertas.clear();
  const inc = montarIncidente({ kind: 'erro_5xx', method: 'GET', path: '/fretes', statusCode: 500, message: 'x' });
  const r = await tentarAlerta(inc, { env: {} });
  assert.equal(r.alert_status, 'sem_configuracao');
});

test('alerta envia e anti-ruído suprime repetição na janela', async () => {
  _ultimosAlertas.clear();
  const inc = montarIncidente({ kind: 'erro_5xx', method: 'GET', path: '/fretes', statusCode: 500, message: 'x' });
  const env = { OBS_ALERT_EMAILS: 'dono@empresa.com' };
  const enviarEmail = async () => ({ enviado: true, id: '1' });
  const primeiro = await tentarAlerta(inc, { env, enviarEmail, agora: 1797120000000 });
  assert.equal(primeiro.alert_status, 'enviado');
  const segundo = await tentarAlerta(inc, { env, enviarEmail, agora: 1797120001000 });
  assert.equal(segundo.alert_status, 'suprimido');
});

test('lentidão não alerta por e-mail', async () => {
  const inc = montarIncidente({ kind: 'lentidao', method: 'GET', path: '/fretes', statusCode: 200, message: 'lento' });
  const r = await tentarAlerta(inc, { env: { OBS_ALERT_EMAILS: 'dono@empresa.com' } });
  assert.equal(r.alert_status, 'suprimido');
});

test('registrarIncidente grava com alerta e nunca lança sem tabela', async () => {
  _ultimosAlertas.clear();
  const inseridos = [];
  const supabaseOk = {
    from: () => ({
      insert: (row) => ({
        select: () => ({ single: async () => { inseridos.push(row); return { data: { id: 'inc-1' }, error: null }; } }),
      }),
    }),
  };
  const ok = await registrarIncidente(
    { kind: 'teste', method: 'POST', path: '/observabilidade/teste', statusCode: 500, message: 'teste' },
    { supabase: supabaseOk, env: {} },
  );
  assert.equal(ok.registrado, true);
  assert.equal(inseridos[0].alert_status, 'sem_configuracao');

  const supabaseErro = {
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: null, error: new Error('relation does not exist') }) }) }),
    }),
  };
  const falho = await registrarIncidente(
    { kind: 'erro_5xx', method: 'GET', path: '/x', statusCode: 500, message: 'x' },
    { supabase: supabaseErro, env: {} },
  );
  assert.equal(falho.registrado, false);
});

const { agruparIncidentes, sugestaoDe, notificarInterno, destinatariosAlerta, somenteSuperAdmin, filtrarNotificacoesVisiveis } = require('../services/observabilidadeService');

test('agrupa lentidões repetidas em uma linha com ocorrências', () => {
  const base = { fingerprint: 'fp1', status: 'aberto', kind: 'lentidao', method: 'GET', path: '/auth/server-time', empresa_id: 'e1' };
  const grupos = agruparIncidentes([
    { ...base, id: '1', created_at: '2026-12-13T03:00:00Z', duration_ms: 3000 },
    { ...base, id: '2', created_at: '2026-12-13T04:00:00Z', duration_ms: 9000 },
    { ...base, id: '3', fingerprint: 'fp2', path: '/outra-rota', created_at: '2026-12-13T05:00:00Z', duration_ms: 100 },
  ]);
  assert.equal(grupos.length, 2);
  const g = grupos.find((x) => x.fingerprint === 'fp1');
  assert.equal(g.ocorrencias, 2);
  assert.equal(g.duracao_max_ms, 9000);
  assert.equal(g.primeira_em, '2026-12-13T03:00:00Z');
});

test('sugestão orienta por tipo e recorrência', () => {
  assert.match(sugestaoDe({ kind: 'lentidao' }, 27), /repetida \(27×\)/);
  assert.match(sugestaoDe({ kind: 'teste' }), /OBS_ALERT_EMAILS/);
  assert.match(sugestaoDe({ kind: 'erro_5xx', status_code: 500 }), /contatar a empresa/);
});

test('destinatário de alerta aceita e-mail admin já existente, sem segredo novo', () => {
  assert.deepEqual(destinatariosAlerta({ ADMIN_EMAIL: 'dono@empresa.com' }), ['dono@empresa.com']);
  assert.deepEqual(destinatariosAlerta({}), []);
});

test('notificação interna avisa somente super-admins, com dedupe', async () => {
  const chamadas = [];
  let consultasUsuarios = 0;
  const supabase = {
    from: (tabela) => {
      if (tabela === 'usuarios') consultasUsuarios += 1;
      const q = {
        select: () => q, eq: () => q, in: () => q, gte: () => q,
        limit: async () => ({ data: tabela === 'usuarios' ? [{ id: 'u1' }, { id: 'u2' }] : [], error: null }),
      };
      return q;
    },
  };
  const inc = montarIncidente({ kind: 'erro_5xx', method: 'GET', path: '/fretes', statusCode: 500, message: 'x', empresaId: 'e1' });
  const r = await notificarInterno(inc, {
    supabase, agora: 1797120000000,
    notificar: async (uid, dados) => { chamadas.push([uid, dados]); return { id: 'n' }; },
  });
  assert.equal(r.destinatarios, 2);
  assert.equal(consultasUsuarios, 1); // nunca busca admins da empresa
  assert.match(chamadas[0][1].dedupe_key, /^obs:/);
  assert.equal(chamadas[0][1].metadata.link, '/saude-operacao');
});

test('registrarIncidente com mock isolado não exige SUPABASE_URL/KEY (CI)', async () => {
  _ultimosAlertas.clear();
  // Mock completo: insert + busca de destinatários. Sem `notificar` injetado,
  // o registro NÃO pode carregar notificacaoService/config-supabase, que
  // exige SUPABASE_URL/KEY e faz process.exit(1) sem elas (quebrava o CI).
  const supabaseMock = {
    from: (tabela) => {
      if (tabela === 'system_incidents') {
        return { insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'inc-mock' }, error: null }) }) }) };
      }
      const q = { select: () => q, eq: () => q, limit: async () => ({ data: [{ id: 'u1' }] }) };
      return q;
    },
  };
  const r = await registrarIncidente(
    { kind: 'teste', method: 'POST', path: '/observabilidade/teste', statusCode: 500, message: 'mock isolado' },
    { supabase: supabaseMock, env: {} },
  );
  assert.equal(r.registrado, true);
  assert.equal(r.id, 'inc-mock');
  assert.equal(r.notificacao, null);
});

test('Saúde da Operação: somente super-admin passa; gestor/admin recebe 403', () => {
  const rodar = (user) => {
    let status = null; let passou = false;
    const res = { status: (s) => { status = s; return { json: () => {} }; } };
    somenteSuperAdmin({ user }, res, () => { passou = true; });
    return { status, passou };
  };
  assert.deepEqual(rodar({ is_super_admin: true }), { status: null, passou: true });
  assert.deepEqual(rodar({ is_super_admin: false, tipo: 'admin' }), { status: 403, passou: false });
  assert.deepEqual(rodar({ tipo: 'gestor' }), { status: 403, passou: false });
  assert.deepEqual(rodar(null), { status: 403, passou: false });
});

test('notificação de incidente existente fica oculta para cliente/gestor, visível p/ super-admin', () => {
  const lista = [
    { id: '1', metadata: { modulo: 'observabilidade', link: '/saude-operacao' } },
    { id: '2', metadata: { link: '/saude-operacao' } },
    { id: '3', metadata: { modulo: 'frota', link: '/frota' } },
    { id: '4', metadata: null },
    { id: '5' },
  ];
  assert.deepEqual(
    filtrarNotificacoesVisiveis(lista, { isSuperAdmin: false }).map((n) => n.id),
    ['3', '4', '5'],
  );
  assert.equal(filtrarNotificacoesVisiveis(lista, { isSuperAdmin: true }).length, 5);
  assert.deepEqual(filtrarNotificacoesVisiveis(null, {}), []);
});
