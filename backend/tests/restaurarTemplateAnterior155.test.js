'use strict';

// Ressalvas da PR #918 (frente C, 2026-12-27): M1 no
// permissionsController.assignTemplate, RPC de restauração sob advisory
// lock (migration 155, não aplicada) com fallback pré-155, B3/B5 com
// protocolo de reconciliação sem apagar nem reaproveitar identidade
// preexistente. Tudo LOCAL com Supabase em memória — nada aqui prova
// produção nem a migration aplicada (pgtest próprio roda no CI PG).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-155';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-service-key';

const {
  restaurarTemplateAnterior, rpcAusente,
} = require('../services/permissions/restaurarTemplateAnterior');
const {
  registrarEmailDuplicadoParaReconciliacao,
} = require('../services/compensacaoCadastro');

const loggerSilencioso = { error: () => {}, warn: () => {} };

// Supabase em memória mínimo p/ o helper: rpc + update condicional +
// insert de auditoria, com estado observável.
function makeSupabaseHelper({ rpc155, usuario }) {
  const estado = {
    usuario: { ...usuario },
    rpcCalls: [],
    eventos: [],
    deletes: [],
  };
  const supabase = {
    rpc: async (nome, args) => {
      estado.rpcCalls.push(nome);
      if (nome === 'restaurar_template_anterior_guardando_ultimo_admin') {
        if (rpc155 === 'ausente') {
          return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.restaurar_template_anterior_guardando_ultimo_admin in the schema cache' } };
        }
        if (rpc155 && rpc155.error) return { data: null, error: rpc155.error };
        if (estado.usuario.permission_template_id !== args.p_template_esperado) {
          return { data: null, error: { message: 'restauracao_template_divergente' } };
        }
        estado.usuario.permission_template_id = args.p_template_id;
        if (args.p_tipo_anterior) estado.usuario.tipo = args.p_tipo_anterior;
        estado.eventos.push({ via: 'rpc', after: args.p_template_id });
        return { data: { ...estado.usuario }, error: null };
      }
      if (nome === 'atribuir_template_guardando_ultimo_admin') {
        if (!args.p_template_id) return { data: null, error: { message: 'guarda_admin_payload_invalido' } };
        estado.usuario.permission_template_id = args.p_template_id;
        estado.usuario.tipo = 'operador';
        estado.eventos.push({ via: 'rpc072', after: args.p_template_id });
        return { data: { ...estado.usuario }, error: null };
      }
      return { data: null, error: { message: `rpc inesperada ${nome}` } };
    },
    from: (tabela) => {
      const q = { op: 'select', filtros: [], payload: null };
      const b = {
        select: () => b,
        eq: (col, val) => { q.filtros.push([col, val]); return b; },
        update: (payload) => { q.op = 'update'; q.payload = payload; return b; },
        insert: (payload) => { q.op = 'insert'; q.payload = payload; return b; },
        delete: () => { q.op = 'delete'; return b; },
        then: (resolve, reject) => Promise.resolve().then(() => {
          if (q.op === 'delete') {
            estado.deletes.push(tabela);
            return { data: null, error: null };
          }
          if (q.op === 'insert') {
            estado.eventos.push({ via: 'insert', ...q.payload });
            return { data: null, error: null };
          }
          if (q.op === 'update') {
            const casa = q.filtros.every(([col, val]) => estado.usuario[col] === val);
            if (!casa) return { data: [], error: null };
            Object.assign(estado.usuario, q.payload);
            return { data: [{ id: estado.usuario.id }], error: null };
          }
          return { data: [], error: null };
        }).then(resolve, reject),
      };
      return b;
    },
  };
  return { supabase, estado };
}

const BASE = {
  empresaId: 'e1', usuarioId: 'u1', actorId: 'admin-1',
  templateGravado: 't-novo', motivo: 'vinculo_escopo_falhou',
  logger: loggerSilencioso,
};

test('155: RPC presente restaura null+tipo e audita na mesma chamada, sem fallback', async () => {
  const { supabase, estado } = makeSupabaseHelper({
    rpc155: 'ok',
    usuario: { id: 'u1', empresa_id: 'e1', tipo: 'operador', permission_template_id: 't-novo' },
  });
  const r = await restaurarTemplateAnterior(supabase, {
    ...BASE, templateAnterior: null, tipoAnterior: 'admin',
  });
  assert.deepEqual(r, { ok: true, via: 'rpc' });
  assert.equal(estado.usuario.permission_template_id, null);
  assert.equal(estado.usuario.tipo, 'admin');
  assert.deepEqual(estado.rpcCalls, ['restaurar_template_anterior_guardando_ultimo_admin']);
  assert.equal(estado.eventos.length, 1);
  assert.deepEqual(estado.deletes, [], 'restauração nunca apaga');
});

test('155: RPC ausente (PGRST202) cai no fallback e restaura null com auditoria', async () => {
  const { supabase, estado } = makeSupabaseHelper({
    rpc155: 'ausente',
    usuario: { id: 'u1', empresa_id: 'e1', tipo: 'operador', permission_template_id: 't-novo' },
  });
  const r = await restaurarTemplateAnterior(supabase, {
    ...BASE, templateAnterior: null, tipoAnterior: 'admin',
  });
  assert.deepEqual(r, { ok: true, via: 'fallback' });
  assert.equal(estado.usuario.permission_template_id, null);
  assert.equal(estado.usuario.tipo, 'admin');
  assert.equal(estado.eventos.length, 1);
  assert.equal(estado.eventos[0].action, 'user.template_changed');
  assert.equal(estado.eventos[0].after_value, null);
});

test('155: recusa da RPC (último admin / CAS divergente) NÃO cai no fallback', async () => {
  for (const erro of [
    { message: 'ultimo_admin_da_empresa' },
    { message: 'restauracao_template_divergente' },
    { message: 'template_nao_encontrado' },
  ]) {
    const { supabase, estado } = makeSupabaseHelper({
      rpc155: { error: erro },
      usuario: { id: 'u1', empresa_id: 'e1', tipo: 'operador', permission_template_id: 't-novo' },
    });
    const r = await restaurarTemplateAnterior(supabase, {
      ...BASE, templateAnterior: null, tipoAnterior: 'admin',
    });
    assert.equal(r.ok, false, erro.message);
    assert.equal(r.via, 'rpc');
    assert.equal(r.etapa, 'perfil_anterior');
    assert.equal(estado.usuario.permission_template_id, 't-novo',
      'recusa do banco não é desfeita por fora do lock');
    assert.deepEqual(estado.rpcCalls, ['restaurar_template_anterior_guardando_ultimo_admin']);
  }
});

test('155: fallback com mudança concorrente não sobrescreve (CAS 0 linhas)', async () => {
  const { supabase, estado } = makeSupabaseHelper({
    rpc155: 'ausente',
    // Outro operador trocou o perfil depois da gravação desta requisição.
    usuario: { id: 'u1', empresa_id: 'e1', tipo: 'gestor', permission_template_id: 't-concorrente' },
  });
  const r = await restaurarTemplateAnterior(supabase, {
    ...BASE, templateAnterior: null, tipoAnterior: 'admin',
  });
  assert.equal(r.ok, false);
  assert.equal(r.etapa, 'perfil_anterior');
  assert.equal(estado.usuario.permission_template_id, 't-concorrente',
    'estado preexistente/concorrente preservado');
  assert.equal(estado.usuario.tipo, 'gestor');
});

test('155: rpcAusente só reconhece ausência, nunca recusa de guarda', () => {
  assert.equal(rpcAusente({ code: 'PGRST202', message: 'x' }), true);
  assert.equal(rpcAusente({ code: '42883', message: 'x' }), true);
  assert.equal(rpcAusente({ message: 'function public.restaurar_template_anterior_guardando_ultimo_admin does not exist' }), true);
  assert.equal(rpcAusente({ message: 'ultimo_admin_da_empresa' }), false);
  assert.equal(rpcAusente({ message: 'restauracao_template_divergente' }), false);
  assert.equal(rpcAusente(null), false);
});

test('155: migration tem lock da 072, CAS, guarda, auditoria e ACL fail-closed', () => {
  const sql = fs.readFileSync(path.join(
    __dirname, '..', 'migrations',
    '155_restaurar_template_anterior_guardando_ultimo_admin.sql'), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('guarda_ultimo_admin'\)/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = public, pg_temp/);
  assert.match(sql, /restauracao_template_divergente/);
  assert.match(sql, /ultimo_admin_da_empresa/);
  assert.match(sql, /INSERT INTO public\.permission_change_events/);
  assert.match(sql, /REVOKE ALL ON FUNCTION[^;]*FROM PUBLIC/);
  assert.match(sql, /REVOKE ALL ON FUNCTION[^;]*FROM anon/);
  assert.match(sql, /REVOKE ALL ON FUNCTION[^;]*FROM authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION[^;]*TO service_role/);
  assert.doesNotMatch(sql, /\bDELETE\b/i, 'migration não apaga dado nenhum');
  assert.match(sql, /NÃO aplicada/);
});

// ─── B3 ────────────────────────────────────────────────────────────────────
function supabaseUsuarios(rows, erro = null) {
  const chamadas = [];
  return {
    _chamadas: chamadas,
    from: (tabela) => ({
      select: () => ({
        ilike: () => ({
          limit: async () => {
            chamadas.push(`select:${tabela}`);
            return { data: rows, error: erro };
          },
        }),
      }),
      delete: () => { chamadas.push(`delete:${tabela}`); return { eq: async () => ({ error: null }) }; },
    }),
    auth: { admin: { deleteUser: async () => { chamadas.push('auth:delete'); return { error: null }; } } },
  };
}

test('B3: e-mail duplicado sem perfil classifica órfão só no log, com protocolo', async () => {
  const logs = [];
  const supabase = supabaseUsuarios([]);
  const r = await registrarEmailDuplicadoParaReconciliacao(supabase, {
    contexto: 'register', email: 'orfa@e.test',
    logger: { error: (m) => logs.push(m) },
  });
  assert.match(r.protocolo, /^[0-9a-f-]{36}$/);
  assert.equal(r.classificacao, 'sem_perfil_usuarios');
  assert.match(logs[0], new RegExp(`protocolo=${r.protocolo}`));
  assert.deepEqual(supabase._chamadas, ['select:usuarios'],
    'nenhuma exclusão nem reaproveitamento automático');
});

test('B3: conta com perfil e erro de consulta classificam sem bloquear', async () => {
  const comPerfil = await registrarEmailDuplicadoParaReconciliacao(
    supabaseUsuarios([{ id: 'u1' }]),
    { contexto: 'register', email: 'ok@e.test', logger: loggerSilencioso });
  assert.equal(comPerfil.classificacao, 'conta_com_perfil');
  const desconhecida = await registrarEmailDuplicadoParaReconciliacao(
    supabaseUsuarios(null, { message: 'boom' }),
    { contexto: 'register', email: 'x@e.test', logger: loggerSilencioso });
  assert.equal(desconhecida.classificacao, 'desconhecida');
  const reusado = await registrarEmailDuplicadoParaReconciliacao(
    supabaseUsuarios([]),
    { contexto: 'register', email: 'x@e.test', logger: loggerSilencioso, protocolo: 'proto-1' });
  assert.equal(reusado.protocolo, 'proto-1', 'um protocolo só por requisição');
});

// ─── B5 ────────────────────────────────────────────────────────────────────
const onboarding = require('../services/shipperPortal/shipperOnboardingService');
const identity = require('../services/shipperPortal/shipperIdentityService');

function supabasePortal({ rpcError }) {
  const estado = { deleteUsers: [], criados: [] };
  const supabase = {
    from: (tabela) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => (tabela === 'shipper_portal_invitations'
            ? { data: { email: 'contato@embarcador.test', nome_convidado: 'C', status: 'PENDING', expires_at: new Date(Date.now() + 86400000).toISOString() }, error: null }
            : { data: null, error: null }),
        }),
      }),
    }),
    rpc: async () => ({ data: null, error: rpcError }),
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
        createUser: async ({ email }) => {
          estado.criados.push(email);
          return { data: { user: { id: 'auth-novo', email } }, error: null };
        },
        deleteUser: async (id) => { estado.deleteUsers.push(id); return { error: null }; },
      },
    },
  };
  return { supabase, estado };
}

test('B5: convite terminal após criar identidade preserva, classifica e protocola', async () => {
  const { supabase, estado } = supabasePortal({ rpcError: { message: 'invitation_expired' } });
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  let err;
  try {
    await onboarding.ativarConvite(supabase, { token: 'tok', senha: 'senha-forte-123', nome: 'C' });
  } catch (e) { err = e; } finally { console.error = orig; }
  assert.equal(err.code, 'invitation_expired');
  assert.match(err.details.protocolo_compensacao, /^[0-9a-f-]{36}$/);
  assert.match(err.message, new RegExp(err.details.protocolo_compensacao));
  assert.match(logs.join('\n'), /classificacao=terminal_convite_sem_retry/);
  assert.match(logs.join('\n'), new RegExp(`protocolo=${err.details.protocolo_compensacao}`));
  assert.deepEqual(estado.deleteUsers, [], 'identidade nunca apagada automaticamente');
  assert.equal(estado.criados.length, 1);
});

test('B5: falha retryável classifica retryável e também não apaga', async () => {
  const { supabase, estado } = supabasePortal({ rpcError: { message: 'connection reset', code: 'XX000' } });
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  let err;
  try {
    await onboarding.ativarConvite(supabase, { token: 'tok', senha: 'senha-forte-123', nome: 'C' });
  } catch (e) { err = e; } finally { console.error = orig; }
  assert.equal(err.status, 500);
  assert.match(logs.join('\n'), /classificacao=retryavel_mesmo_convite/);
  assert.deepEqual(estado.deleteUsers, []);
  // identity importado só p/ garantir que o módulo real é o exercitado.
  assert.equal(typeof identity.hashToken, 'function');
});

// ─── M1 assignTemplate (handler real) ──────────────────────────────────────
function carregarPermissionsController(cenario) {
  const estado = {
    usuario: { ...cenario.usuario },
    eventos: [],
    rpcCalls: [],
  };
  const supabaseMock = {
    rpc: async (nome, args) => {
      estado.rpcCalls.push(nome);
      if (nome === 'restaurar_template_anterior_guardando_ultimo_admin') {
        if (cenario.rpc155 === 'ausente') {
          return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.restaurar_template_anterior_guardando_ultimo_admin in the schema cache' } };
        }
        if (cenario.rpc155 && cenario.rpc155.error) return { data: null, error: cenario.rpc155.error };
        estado.usuario.permission_template_id = args.p_template_id;
        if (args.p_tipo_anterior) estado.usuario.tipo = args.p_tipo_anterior;
        estado.eventos.push({ via: 'rpc155', after: args.p_template_id });
        return { data: { ...estado.usuario }, error: null };
      }
      // atribuir (072)
      estado.usuario.permission_template_id = args.p_template_id;
      estado.usuario.tipo = 'operador';
      return { data: { ...estado.usuario }, error: null };
    },
    from: (tabela) => {
      const q = { op: 'select', filtros: [], payload: null };
      const b = {
        select: () => b,
        eq: (col, val) => { q.filtros.push([col, val]); return b; },
        in: () => b,
        update: (payload) => { q.op = 'update'; q.payload = payload; return b; },
        insert: (payload) => { q.op = 'insert'; q.payload = payload; return b; },
        maybeSingle: async () => {
          if (tabela === 'usuarios') return { data: { ...estado.usuario }, error: null };
          if (tabela === 'permission_templates') {
            return { data: { id: 't-novo', stable_key: 'operador', is_system_baseline: false }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve, reject) => Promise.resolve().then(() => {
          if (q.op === 'insert') { estado.eventos.push({ via: 'insert', ...q.payload }); return { data: null, error: null }; }
          if (q.op === 'update') {
            const casa = q.filtros.every(([col, val]) => estado.usuario[col] === val);
            if (!casa) return { data: [], error: null };
            Object.assign(estado.usuario, q.payload);
            return { data: [{ id: estado.usuario.id }], error: null };
          }
          return { data: [], error: null };
        }).then(resolve, reject),
      };
      return b;
    },
  };
  const controllerPath = require.resolve('../controllers/permissionsController');
  delete require.cache[controllerPath];
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '../services/permissions/assignableTemplates') {
      return {
        autorizarAtribuicao: async () => ({
          ok: true, membership: { scope_level: 'filial' }, escopo_rotulo: 'Filial',
        }),
      };
    }
    if (request === '../services/permissions/perfilPlanoEstrutura'
      && parent && parent.filename.endsWith('permissionsController.js')) {
      // O require preguiçoso dentro do handler; o do topo (matriz) é real.
      // Distinguir pela pilha não é possível aqui: devolve o real com
      // aplicarMembershipEscopo substituído.
      const real = originalLoad.call(this, request, parent, isMain);
      return {
        ...real,
        aplicarMembershipEscopo: async () => { throw new Error('vínculo de escopo falhou'); },
      };
    }
    if (request === '../services/permissions/platformUsers') {
      return {
        idsUsuariosPlataforma: async () => new Set(),
        usuarioAlvoEhPlataforma: async () => false,
        idsTemplatesPlataforma: async () => new Set(),
        templateAlvoEhPlataforma: async () => false,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  // Module._load fica ativo durante o handler (requires preguiçosos de
  // assignableTemplates/perfilPlanoEstrutura); cada teste restaura no fim.
  const controller = require(controllerPath);
  const restaurar = () => {
    Module._load = originalLoad;
    delete require.cache[controllerPath];
  };
  return { controller, estado, restaurar };
}

function mockRes() {
  return {
    code: null, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
const reqAssign = () => ({
  empresa_id: 'e1',
  params: { id: 'u1' },
  body: { template_id: 't-novo', escopo: {} },
  user: { uid: 'admin-1', is_super_admin: false },
});

test('M1 assignTemplate: anterior null restaura null+tipo (fallback pré-155) com auditoria', async () => {
  const { controller, estado, restaurar } = carregarPermissionsController({
    rpc155: 'ausente',
    usuario: {
      id: 'u1', empresa_id: 'e1', tipo: 'admin', is_super_admin: false,
      permission_template_id: null,
    },
  });
  const res = mockRes();
  try { await controller.assignTemplate(reqAssign(), res); } finally { restaurar(); }
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.match(res.body.message, /perfil anterior foi mantido/);
  assert.equal(res.body.compensacao_incompleta, undefined);
  assert.equal(estado.usuario.permission_template_id, null, 'template novo não permanece');
  assert.equal(estado.usuario.tipo, 'admin', 'tipo sobrescrito volta');
  assert.equal(estado.eventos.filter((e) => e.action === 'user.template_changed').length, 1);
});

test('M1 assignTemplate: RPC 155 presente restaura sem fallback', async () => {
  const { controller, estado, restaurar } = carregarPermissionsController({
    rpc155: 'ok',
    usuario: {
      id: 'u1', empresa_id: 'e1', tipo: 'admin', is_super_admin: false,
      permission_template_id: null,
    },
  });
  const res = mockRes();
  try { await controller.assignTemplate(reqAssign(), res); } finally { restaurar(); }
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(estado.usuario.permission_template_id, null);
  assert.equal(estado.usuario.tipo, 'admin');
  assert.deepEqual(estado.rpcCalls, [
    'atribuir_template_guardando_ultimo_admin',
    'restaurar_template_anterior_guardando_ultimo_admin',
  ]);
});

test('M1 assignTemplate: restauração recusada declara incompleta, nunca mantido', async () => {
  const { controller, estado, restaurar } = carregarPermissionsController({
    rpc155: { error: { message: 'ultimo_admin_da_empresa' } },
    usuario: {
      id: 'u1', empresa_id: 'e1', tipo: 'admin', is_super_admin: false,
      permission_template_id: null,
    },
  });
  const res = mockRes();
  try { await controller.assignTemplate(reqAssign(), res); } finally { restaurar(); }
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'perfil_anterior', id: 'u1' }]);
  assert.match(res.body.message, /nem restaurar o perfil anterior/);
  assert.equal(estado.usuario.permission_template_id, 't-novo',
    'estado real declarado, sem fingir restauração');
});
