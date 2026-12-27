'use strict';

// Guard de monitoramento do resíduo supabase_admin (A+C, PR #917):
// avaliação pura do retrato somente leitura — sem banco, sem produção.
// Script: backend/scripts/reliability/monitor_supabase_admin_defaults.mjs
// (preparado, NÃO ativado; ativação é gate de Jordão).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const scriptUrl = pathToFileURL(path.join(
  __dirname, '..', 'scripts', 'reliability',
  'monitor_supabase_admin_defaults.mjs')).href;

const vazio = { defaults: [], objetosSupabaseAdminPublic: [], extensoesFora: [] };
const residuo = {
  defaults: [{
    owner: 'supabase_admin', escopo: 'public', tipo: 'r',
    grantee: 'anon', privilegio: 'SELECT', com_grant_option: false,
  }],
  objetosSupabaseAdminPublic: [],
  extensoesFora: [],
};

test('monitor 153: retrato limpo passa; resíduo supabase_admin é aviso', async () => {
  const { avaliar } = await import(scriptUrl);
  assert.equal(avaliar(vazio).ok, true);
  const r = avaliar(residuo);
  assert.equal(r.ok, true);
  assert.equal(r.avisos.length, 1);
  assert.match(r.avisos[0], /supabase_admin/);
});

test('monitor 153: objeto/extensão materializado e default postgres são críticos', async () => {
  const { avaliar } = await import(scriptUrl);
  const r = avaliar({
    defaults: [{
      owner: 'postgres', escopo: 'public', tipo: 'r',
      grantee: 'authenticated', privilegio: 'SELECT', com_grant_option: false,
    }],
    objetosSupabaseAdminPublic: [{ tipo: 'relacao', objeto: 'x', detalhe: 'r' }],
    extensoesFora: [{ extensao: 'pgcrypto', schema_extensao: 'public', owner: 'supabase_admin' }],
  });
  assert.equal(r.ok, false);
  assert.equal(r.criticos.length, 3);
});

test('monitor 153: baseline idêntica silencia conhecido; drift alerta', async () => {
  const { avaliar, hashRetrato } = await import(scriptUrl);
  const pre153 = {
    ...residuo,
    defaults: [...residuo.defaults, {
      owner: 'postgres', escopo: 'public', tipo: 'r',
      grantee: 'anon', privilegio: 'SELECT', com_grant_option: false,
    }],
  };
  assert.equal(avaliar(pre153, hashRetrato(pre153)).ok, true,
    'estado pré-153 arquivado não alerta repetido');
  const drift = avaliar(pre153, hashRetrato(vazio));
  assert.equal(drift.ok, false);
  assert.equal(drift.drift, true);
  // Baseline não legitima resíduo materializado.
  const materializado = {
    ...vazio,
    objetosSupabaseAdminPublic: [{ tipo: 'funcao', objeto: 'f', detalhe: '' }],
  };
  assert.equal(
    avaliar(materializado, hashRetrato(materializado)).ok, false);
});

test('monitor 153: host Supabase detectado p/ recusa sem gate', async () => {
  const { hostSupabase } = await import(scriptUrl);
  assert.equal(hostSupabase('postgres://u@db.x.supabase.co:5432/postgres'), true);
  assert.equal(hostSupabase('postgres://u@aws-0.pooler.supabase.com:6543/postgres'), true);
  assert.equal(hostSupabase('postgres://u@127.0.0.1:55433/test'), false);
});
