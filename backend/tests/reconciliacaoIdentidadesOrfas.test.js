'use strict';

// B3/B5 resíduos (PR #918): detecção de e-mail duplicado por code,
// classificação sem misclassificar por caixa/curinga e varredura
// SOMENTE LEITURA de identidades Auth órfãs. Tudo LOCAL em memória —
// nada aqui prova produção; a varredura nunca apaga nem agenda.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  ehEmailJaCadastradoAuth, registrarEmailDuplicadoParaReconciliacao,
} = require('../services/compensacaoCadastro');
const { varrerIdentidadesOrfas } = require('../services/reconciliacaoIdentidadesOrfas');

const loggerSilencioso = { error: () => {}, warn: () => {} };

// ─── B3: detecção ──────────────────────────────────────────────────────────
test('B3: code do GoTrue decide; 422 de senha fraca não vira duplicado', () => {
  assert.equal(ehEmailJaCadastradoAuth({ code: 'email_exists', status: 422, message: 'x' }), true);
  assert.equal(ehEmailJaCadastradoAuth({ code: 'user_already_exists', message: 'x' }), true);
  assert.equal(ehEmailJaCadastradoAuth({ message: 'User already registered' }), true);
  assert.equal(ehEmailJaCadastradoAuth({ message: 'A user with this email address has already been registered' }), true);
  assert.equal(ehEmailJaCadastradoAuth({ status: 422, code: 'weak_password', message: 'Password should be at least 8 characters' }), false,
    'senha fraca (422) não pode ser reportada como e-mail já cadastrado');
  assert.equal(ehEmailJaCadastradoAuth({ status: 422, message: 'Invalid email' }), false);
  assert.equal(ehEmailJaCadastradoAuth(null), false);
});

test('B3: classificação normaliza caixa e escapa curingas do ilike', async () => {
  const padroes = [];
  const supabase = {
    from: () => ({
      select: () => ({
        ilike: (col, padrao) => {
          padroes.push([col, padrao]);
          return { limit: async () => ({ data: [{ id: 'u1' }], error: null }) };
        },
      }),
    }),
  };
  const r = await registrarEmailDuplicadoParaReconciliacao(supabase, {
    contexto: 'register', email: '  Joao_Silva%X@E.Test ', logger: loggerSilencioso,
  });
  assert.equal(r.classificacao, 'conta_com_perfil');
  assert.deepEqual(padroes, [['email', 'joao\\_silva\\%x@e.test']],
    'caixa normalizada e _/% escapados: curinga não casa perfil alheio');
});

// ─── B5/B3: varredura somente leitura ──────────────────────────────────────
function supabaseVarredura({ authUsers, vinculos, erroTabela = null, erroAuth = null }) {
  const chamadas = [];
  return {
    _chamadas: chamadas,
    auth: {
      admin: {
        listUsers: async ({ page, perPage }) => {
          chamadas.push(`listUsers:${page}`);
          if (erroAuth) return { data: null, error: erroAuth };
          return { data: { users: authUsers.slice((page - 1) * perPage, page * perPage) }, error: null };
        },
        deleteUser: async () => { chamadas.push('auth:delete'); return { error: null }; },
      },
    },
    from: (tabela) => ({
      select: (coluna) => ({
        order: () => ({
          range: async (ini, fim) => {
            chamadas.push(`select:${tabela}`);
            if (erroTabela === tabela) return { data: null, error: { message: 'boom' } };
            const linhas = (vinculos[tabela] || []).map((id) => ({ [coluna]: id }));
            return { data: linhas.slice(ini, fim + 1), error: null };
          },
        }),
      }),
      delete: () => { chamadas.push(`delete:${tabela}`); return { eq: async () => ({ error: null }) }; },
    }),
  };
}

const AGORA = new Date('2026-12-27T12:00:00Z');
const diasAtras = (d) => new Date(AGORA.getTime() - d * 86400000).toISOString();

test('varredura: órfã antiga candidata, recente filtrada, vínculos dos 3 domínios respeitados', async () => {
  const supabase = supabaseVarredura({
    authUsers: [
      { id: 'u-interno', email: 'a@e.test', created_at: diasAtras(90) },
      { id: 'u-embarcador', email: 'b@e.test', created_at: diasAtras(90) },
      { id: 'u-parceiro', email: 'c@e.test', created_at: diasAtras(90) },
      { id: 'u-orfa', email: 'orfa@e.test', created_at: diasAtras(30), email_confirmed_at: diasAtras(30), last_sign_in_at: null },
      { id: 'u-recente', email: 'nova@e.test', created_at: diasAtras(2) },
    ],
    vinculos: {
      usuarios: ['u-interno'],
      shipper_portal_users: ['u-embarcador'],
      partner_portal_users: ['u-parceiro', null],
    },
  });
  const r = await varrerIdentidadesOrfas(supabase, { idadeMinimaDias: 7, agora: AGORA });
  assert.equal(r.somente_leitura, true);
  assert.equal(r.total_auth, 5);
  assert.equal(r.com_vinculo, 3);
  assert.equal(r.orfas_recentes_abaixo_da_idade_minima, 1);
  assert.equal(r.orfas_candidatas_reconciliacao, 1);
  assert.equal(r.orfas[0].auth_user_id, 'u-orfa');
  assert.equal(r.orfas[0].idade_dias, 30);
  assert.equal(r.orfas[0].email_confirmado, true);
  assert.equal('email' in r.orfas[0], false, 'relatório padrão sem e-mail (minimização)');
  assert.ok(!supabase._chamadas.some((c) => c.includes('delete')), 'varredura nunca apaga');

  const comEmail = await varrerIdentidadesOrfas(supabase, {
    idadeMinimaDias: 7, agora: AGORA, incluirEmail: true,
  });
  assert.equal(comEmail.orfas[0].email, 'orfa@e.test', 'e-mail só com opt-in explícito');
});

test('varredura: falha em qualquer fonte aborta (fail-closed, sem falso órfão)', async () => {
  const base = {
    authUsers: [{ id: 'u1', created_at: diasAtras(30) }],
    vinculos: { usuarios: [], shipper_portal_users: [], partner_portal_users: [] },
  };
  await assert.rejects(
    varrerIdentidadesOrfas(supabaseVarredura({ ...base, erroTabela: 'partner_portal_users' }), { agora: AGORA }),
    /varredura abortada: leitura de partner_portal_users/);
  await assert.rejects(
    varrerIdentidadesOrfas(supabaseVarredura({ ...base, erroAuth: { message: 'down' } }), { agora: AGORA }),
    /varredura abortada: leitura do Auth/);
  await assert.rejects(
    varrerIdentidadesOrfas(supabaseVarredura(base), { idadeMinimaDias: -1, agora: AGORA }),
    /idadeMinimaDias inválida/);
});

test('varredura: pagina Auth e vínculos além de 1000 sem perder órfã', async () => {
  const authUsers = [];
  const internos = [];
  for (let i = 0; i < 1005; i += 1) {
    authUsers.push({ id: `u${i}`, created_at: diasAtras(30) });
    if (i < 1004) internos.push(`u${i}`);
  }
  const supabase = supabaseVarredura({
    authUsers,
    vinculos: { usuarios: internos, shipper_portal_users: [], partner_portal_users: [] },
  });
  const r = await varrerIdentidadesOrfas(supabase, { agora: AGORA });
  assert.equal(r.total_auth, 1005);
  assert.deepEqual(r.orfas.map((o) => o.auth_user_id), ['u1004']);
});

test('varredura: fonte não contém exclusão nem agendamento', () => {
  const fonte = fs.readFileSync(
    path.join(__dirname, '..', 'services', 'reconciliacaoIdentidadesOrfas.js'), 'utf8');
  assert.doesNotMatch(fonte, /deleteUser|\.delete\(|setInterval|cron/i,
    'somente leitura: sem delete, sem job — prazo/exclusão são gate');
  const script = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'reconciliacao_identidades_orfas.mjs'), 'utf8');
  assert.doesNotMatch(script, /--apply/, 'script não tem modo de escrita');
});
