'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mascararEmail, hashEmail, montarEvento, registrarEventoAuth, agruparEventosAuth,
} = require('../services/authMonitorService');

test('mascara e-mail e hash agrupa sem expor o endereço', () => {
  assert.equal(mascararEmail('Joao.Motora@Gmail.com'), 'jo*********@gmail.com');
  assert.equal(hashEmail(' joao@gmail.com '), hashEmail('JOAO@gmail.com'));
  assert.ok(!hashEmail('joao@gmail.com').includes('joao'));
});

test('monta evento acionável sem senha/token e rejeita tipo desconhecido', () => {
  const ev = montarEvento({
    tipo: 'cadastro_pendente_confirmacao', email: 'a@b.com', clientType: 'android',
    detalhe: 'aguardando', req: { headers: { 'user-agent': 'app', 'x-forwarded-for': '1.2.3.4' } },
  });
  assert.equal(ev.severidade, 'alta');
  assert.equal(ev.email_mascarado, 'a***@b.com');
  assert.ok(ev.ip_hash && !ev.ip_hash.includes('1.2.3.4'));
  assert.equal(montarEvento({ tipo: 'inventado' }), null);
});

function fakeSupabase({ falhasNaJanela = 0 } = {}) {
  const inseridos = [];
  return {
    inseridos,
    from(tabela) {
      if (tabela === 'usuarios') {
        return {
          select: () => ({
            eq: (col) => col === 'email'
              ? { maybeSingle: async () => ({ data: { id: 'u1', empresa_id: 'e1' } }) }
              : { eq: () => ({ limit: async () => ({ data: [{ id: 'super1' }] }) }) },
          }),
        };
      }
      return {
        insert: (row) => ({
          select: () => ({ single: async () => { inseridos.push(row); return { data: { id: 'ev1' }, error: null }; } }),
        }),
        select: () => ({
          eq: () => ({ eq: () => ({ gte: async () => ({ count: falhasNaJanela }) }) }),
        }),
      };
    },
  };
}

test('cadastro pendente registra, vincula conta e alerta super-admin com dedupe', async () => {
  const supabase = fakeSupabase();
  const avisos = [];
  const r = await registrarEventoAuth(
    { tipo: 'cadastro_pendente_confirmacao', email: 'joao@gmail.com', clientType: 'android' },
    { supabase, notificar: async (uid, dados) => { avisos.push({ uid, dados }); return { id: 'n1' }; } },
  );
  assert.equal(r.registrado, true);
  assert.equal(supabase.inseridos[0].usuario_id, 'u1');
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].uid, 'super1');
  assert.match(avisos[0].dados.dedupe_key, /^auth-monitor:cadastro_pendente_confirmacao:/);
  assert.equal(avisos[0].dados.metadata.modulo, 'observabilidade');
  assert.ok(!avisos[0].dados.mensagem.includes('joao@gmail.com'));
});

test('falha de login isolada não alerta; ao cruzar o limiar alerta', async () => {
  const avisos = [];
  const deps = (n) => ({
    supabase: fakeSupabase({ falhasNaJanela: n }),
    notificar: async () => { avisos.push(1); return { id: 'n' }; },
  });
  await registrarEventoAuth({ tipo: 'login_falha', email: 'x@y.com' }, deps(1));
  assert.equal(avisos.length, 0);
  await registrarEventoAuth({ tipo: 'login_falha', email: 'x@y.com' }, deps(5));
  assert.equal(avisos.length, 1);
});

test('sem tabela (migration pendente) falha aberta, nunca lança', async () => {
  const supabase = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
      insert: () => ({ select: () => ({ single: async () => ({ data: null, error: new Error('relation does not exist') }) }) }),
    }),
  };
  const r = await registrarEventoAuth({ tipo: 'login_falha', email: 'x@y.com' }, { supabase });
  assert.equal(r.registrado, false);
});

test('agrupa ocorrências da mesma pessoa/tipo mirando a mais recente', () => {
  const lista = agruparEventosAuth([
    { id: '2', tipo: 'login_falha', email_hash: 'h1', status: 'aberto', created_at: '2026-12-15T03:00:00Z' },
    { id: '1', tipo: 'login_falha', email_hash: 'h1', status: 'aberto', created_at: '2026-12-15T02:00:00Z' },
    { id: '3', tipo: 'esqueceu_senha', email_hash: 'h1', status: 'aberto', created_at: '2026-12-15T04:00:00Z' },
  ]);
  assert.equal(lista.length, 2);
  const falha = lista.find((e) => e.tipo === 'login_falha');
  assert.equal(falha.ocorrencias, 2);
  assert.equal(falha.id, '2');
});
