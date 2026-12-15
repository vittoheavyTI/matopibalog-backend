// Cache de autoridade com TTL curto (decisão do dono 2026-12-15):
// sucesso é reusado por poucos segundos; erro nunca é cacheado; escrita
// bem-sucedida invalida; carga pré-invalidação não ressuscita resultado;
// mutação do retorno não envenena; sessão cacheada continua conferindo
// expiração e revogação neste processo derruba o cache na hora.

'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  comCacheAutoridade,
  invalidarCacheAutoridade,
  invalidarAutoridadeAposEscrita,
} = require('../services/permissions/authorityCache');
const { loadAuthConfig } = require('../config/authConfig');
const { criarSessionService } = require('../services/auth/sessionService');
const E = require('../services/auth/authErrors');
const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
const { verificarTermosObrigatoriosPendentes } = require('../services/termsAuthorityService');

beforeEach(() => {
  delete process.env.AUTHORITY_CACHE_TTL_MS;
  invalidarCacheAutoridade();
});

test('hit reusa sem recarregar; invalidação força recarga', async () => {
  let cargas = 0;
  const carregar = async () => ({ n: ++cargas });
  assert.equal((await comCacheAutoridade('k1', carregar)).n, 1);
  assert.equal((await comCacheAutoridade('k1', carregar)).n, 1);
  invalidarCacheAutoridade();
  assert.equal((await comCacheAutoridade('k1', carregar)).n, 2);
});

test('erro nunca é cacheado (fail-closed, tenta de novo)', async () => {
  let tentativas = 0;
  const carregar = async () => {
    tentativas += 1;
    if (tentativas === 1) throw new Error('db down');
    return { ok: true };
  };
  await assert.rejects(() => comCacheAutoridade('k2', carregar), /db down/);
  assert.equal((await comCacheAutoridade('k2', carregar)).ok, true);
  assert.equal(tentativas, 2);
});

test('TTL vencido recarrega; TTL=0 desliga', async () => {
  process.env.AUTHORITY_CACHE_TTL_MS = '5';
  let cargas = 0;
  const carregar = async () => ++cargas;
  assert.equal(await comCacheAutoridade('k3', carregar), 1);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(await comCacheAutoridade('k3', carregar), 2);

  process.env.AUTHORITY_CACHE_TTL_MS = '0';
  assert.equal(await comCacheAutoridade('k3', carregar), 3);
  assert.equal(await comCacheAutoridade('k3', carregar), 4);
});

test('carga que começou antes da invalidação não grava depois dela', async () => {
  let liberar;
  const lenta = new Promise((r) => { liberar = r; });
  const pendente = comCacheAutoridade('k4', async () => { await lenta; return 'velho'; });
  invalidarCacheAutoridade();
  liberar();
  assert.equal(await pendente, 'velho'); // quem esperava recebe o que carregou
  // Mas não ficou gravado: próxima chamada recarrega.
  assert.equal(await comCacheAutoridade('k4', async () => 'novo'), 'novo');
});

test('mutação do retorno não envenena o cache', async () => {
  const a = await comCacheAutoridade('k5', async () => ({ permissions: { 'users.view': true } }));
  a.permissions['users.view'] = false;
  const b = await comCacheAutoridade('k5', async () => ({ permissions: { 'users.view': false } }));
  assert.equal(b.permissions['users.view'], true);
});

test('middleware: escrita bem-sucedida invalida; leitura e erro não', async () => {
  const { EventEmitter } = require('node:events');
  async function simular(method, statusCode) {
    await comCacheAutoridade('k6', async () => 'cacheado');
    const res = new EventEmitter();
    res.statusCode = statusCode;
    let passou = false;
    invalidarAutoridadeAposEscrita({ method }, res, () => { passou = true; });
    assert.equal(passou, true);
    res.emit('finish');
    return comCacheAutoridade('k6', async () => 'recarregado');
  }
  assert.equal(await simular('GET', 200), 'cacheado');
  assert.equal(await simular('POST', 500), 'cacheado');
  assert.equal(await simular('POST', 200), 'recarregado');
  assert.equal(await simular('DELETE', 204), 'recarregado');
});

// ── Sessão cacheada ──────────────────────────────────────────────────────────

const cfg = loadAuthConfig({
  AUTH_SESSIONS_ENABLED: 'true', AUTH_REFRESH_ROTATION_ENABLED: 'true',
  AUTH_REFRESH_TOKEN_PEPPER: 'pepper-teste', JWT_SECRET: 'jwt-teste',
});

function fakeSessao({ absoluteMs = 3600e3, idleMs = 3600e3 } = {}) {
  const contadores = { auth_sessions: 0, usuarios: 0 };
  const sess = {
    id: 'sess-cache', usuario_id: 'u-cache', empresa_id: 'e-1', client_type: 'web',
    revoked_at: null,
    idle_expires_at: new Date(Date.now() + idleMs).toISOString(),
    absolute_expires_at: new Date(Date.now() + absoluteMs).toISOString(),
    last_activity_at: new Date().toISOString(),
  };
  const user = {
    id: 'u-cache', tipo: 'admin', status: 'ativo', is_super_admin: false,
    empresa_id: 'e-1', senha_temporaria: false, permission_template_id: null,
    permissoes: null, empresas: { tipo: 'transportadora' },
  };
  const supabase = {
    rpc: async () => ({ data: [{ revogada: true }], error: null }),
    from(tabela) {
      const b = {
        select: () => b, eq: () => b, is: () => b, lt: () => b, update: () => b,
        maybeSingle() {
          contadores[tabela] += 1;
          return Promise.resolve({ data: tabela === 'auth_sessions' ? sess : user, error: null });
        },
        then(res) { return Promise.resolve({ data: [], error: null }).then(res); },
      };
      return b;
    },
  };
  return { supabase, contadores, sess };
}

test('sessão: hit não relê o banco e não vaza prazos internos', async () => {
  const { supabase, contadores } = fakeSessao();
  const svc = criarSessionService({ supabase, cfg, authorityCache: true });
  const a = await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  const b = await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  assert.equal(a.uid, 'u-cache');
  assert.equal(b.uid, 'u-cache');
  assert.equal(a._prazos_sessao, undefined);
  assert.equal(contadores.auth_sessions, 1);
  assert.equal(contadores.usuarios, 1);
});

test('sessão: sem authorityCache relê o banco (comportamento anterior)', async () => {
  const { supabase, contadores } = fakeSessao();
  const svc = criarSessionService({ supabase, cfg });
  await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  assert.equal(contadores.auth_sessions, 2);
});

test('sessão: revogar neste processo derruba o cache na hora', async () => {
  const { supabase, contadores } = fakeSessao();
  const svc = criarSessionService({ supabase, cfg, authorityCache: true });
  await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  await svc.revogarSessao('sess-cache');
  await svc.validarSessaoParaAcesso({ sid: 'sess-cache', uid: 'u-cache' });
  assert.equal(contadores.auth_sessions, 2);
});

// ── Permissões efetivas e termos ─────────────────────────────────────────────

test('efetivo com cache:true reusa; sem cache relê; invalidação recarrega', async () => {
  let leituras = 0;
  const supabase = {
    from() {
      const b = {
        select: () => b, eq: () => b, in: () => b,
        maybeSingle() { leituras += 1; return Promise.resolve({ data: null, error: null }); },
        then(res) { leituras += 1; return Promise.resolve({ data: [], error: null }).then(res); },
      };
      return b;
    },
  };
  const user = { uid: 'u-efetivo', tipo: 'admin', empresa_id: 'e-1', perfil_carregado: true, cache: true };
  await loadEffectivePermissions(supabase, user);
  const aposPrimeira = leituras;
  assert.ok(aposPrimeira > 0);
  await loadEffectivePermissions(supabase, user);
  assert.equal(leituras, aposPrimeira, 'hit não pode reler');
  invalidarCacheAutoridade();
  await loadEffectivePermissions(supabase, user);
  assert.ok(leituras > aposPrimeira, 'após invalidar relê');
});

test('termos com cache:true reusa; erro não cacheia', async () => {
  let leituras = 0;
  let falhar = false;
  const client = {
    from() {
      const b = {
        select: () => b, eq: () => b, contains: () => b,
        then(res) {
          leituras += 1;
          if (falhar) return res({ data: null, error: { message: 'db down' } });
          return res({ data: [], error: null });
        },
      };
      return b;
    },
  };
  const params = { usuarioId: 'u-termos', role: 'admin', supabaseClient: client, cache: true };
  assert.equal((await verificarTermosObrigatoriosPendentes(params)).temPendentes, false);
  const aposPrimeira = leituras;
  await verificarTermosObrigatoriosPendentes(params);
  assert.equal(leituras, aposPrimeira);

  invalidarCacheAutoridade();
  falhar = true;
  await assert.rejects(() => verificarTermosObrigatoriosPendentes(params), /db down/);
  falhar = false;
  assert.equal((await verificarTermosObrigatoriosPendentes(params)).temPendentes, false);
});
