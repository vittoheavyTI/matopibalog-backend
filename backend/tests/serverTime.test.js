'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  timezoneValido,
  resolverTimezoneOperacao,
  montarServerTime,
  limparCacheServerTime,
} = require('../services/serverTimeService');

// Fake mínimo do query builder do Supabase usado pelo serviço.
function fakeDb(tabelas) {
  return {
    from(tabela) {
      const linhas = tabelas[tabela] || [];
      const filtros = [];
      const query = {
        select() { return query; },
        eq(coluna, valor) { filtros.push((l) => l[coluna] === valor); return query; },
        not(coluna, _op, valor) { filtros.push((l) => l[coluna] !== valor); return query; },
        order() { return query; },
        limit() { return Promise.resolve({ data: filtrar().slice(0, 1), error: null }); },
        maybeSingle() { return Promise.resolve({ data: filtrar()[0] || null, error: null }); },
      };
      function filtrar() { return linhas.filter((l) => filtros.every((f) => f(l))); }
      return query;
    },
  };
}

test('timezoneValido aceita IANA e rejeita lixo', () => {
  assert.equal(timezoneValido('America/Sao_Paulo'), 'America/Sao_Paulo');
  assert.equal(timezoneValido('America/Manaus'), 'America/Manaus');
  assert.equal(timezoneValido('Fuso/Invalido'), null);
  assert.equal(timezoneValido(''), null);
  assert.equal(timezoneValido(null), null);
});

test('fuso do usuário vence os demais', async () => {
  const db = fakeDb({
    usuarios: [{ id: 'u1', empresa_id: 'e1', timezone: 'America/Manaus' }],
    unidades_operacionais: [{ id: 'un1', empresa_id: 'e1', status: 'ativo', is_default: true, timezone: 'America/Sao_Paulo' }],
  });
  const r = await resolverTimezoneOperacao(db, { usuarioId: 'u1' });
  assert.deepEqual(r, { timezone: 'America/Manaus', source: 'usuario' });
});

test('sem fuso do usuário usa unidade padrão da empresa', async () => {
  const db = fakeDb({
    usuarios: [{ id: 'u1', empresa_id: 'e1' }],
    unidades_operacionais: [
      { id: 'un1', empresa_id: 'e1', status: 'ativo', is_default: false, timezone: 'America/Fortaleza' },
      { id: 'un2', empresa_id: 'e1', status: 'ativo', is_default: true, timezone: 'America/Cuiaba' },
    ],
  });
  const r = await resolverTimezoneOperacao(db, { usuarioId: 'u1' });
  assert.deepEqual(r, { timezone: 'America/Cuiaba', source: 'unidade_padrao_empresa' });
});

test('unidade selecionada vence a padrão, mas não vaza de outra empresa', async () => {
  const db = fakeDb({
    usuarios: [{ id: 'u1', empresa_id: 'e1' }],
    unidades_operacionais: [
      { id: 'un1', empresa_id: 'e1', status: 'ativo', is_default: true, timezone: 'America/Sao_Paulo' },
      { id: 'un2', empresa_id: 'e2', status: 'ativo', is_default: false, timezone: 'America/Manaus' },
    ],
  });
  const r = await resolverTimezoneOperacao(db, { usuarioId: 'u1', unidadeSelecionadaId: 'un2' });
  assert.deepEqual(r, { timezone: 'America/Sao_Paulo', source: 'unidade_padrao_empresa' });
});

test('sem nada configurado cai no padrão America/Sao_Paulo', async () => {
  const db = fakeDb({ usuarios: [{ id: 'u1', empresa_id: 'e1' }] });
  const r = await resolverTimezoneOperacao(db, { usuarioId: 'u1' });
  assert.deepEqual(r, { timezone: 'America/Sao_Paulo', source: 'padrao' });
});

test('montarServerTime devolve instante do servidor e fuso', async () => {
  const db = fakeDb({ usuarios: [{ id: 'u1', empresa_id: 'e1', fuso_horario: 'America/Belem' }] });
  const agora = new Date('2026-12-13T02:31:00.000Z');
  const payload = await montarServerTime(db, { usuarioId: 'u1' }, agora);
  assert.equal(payload.server_time, '2026-12-13T02:31:00.000Z');
  assert.equal(payload.server_epoch_ms, agora.getTime());
  assert.equal(payload.timezone, 'America/Belem');
  assert.equal(payload.timezone_source, 'usuario');
});

test('montarServerTime cacheia o fuso: 2ª chamada não relê o banco', async () => {
  limparCacheServerTime();
  let consultas = 0;
  const base = fakeDb({
    usuarios: [{ id: 'u-cache', empresa_id: 'e1' }],
    unidades_operacionais: [{ id: 'un1', empresa_id: 'e1', status: 'ativo', is_default: true, timezone: 'America/Cuiaba' }],
  });
  const db = { from(tabela) { consultas += 1; return base.from(tabela); } };
  const p1 = await montarServerTime(db, { usuarioId: 'u-cache' }, new Date('2026-12-16T16:00:00.000Z'));
  const consultasPrimeira = consultas;
  assert.ok(consultasPrimeira > 0);
  const p2 = await montarServerTime(db, { usuarioId: 'u-cache' }, new Date('2026-12-16T16:01:00.000Z'));
  assert.equal(consultas, consultasPrimeira, 'cache deve evitar novas consultas');
  assert.equal(p1.timezone, 'America/Cuiaba');
  assert.equal(p2.timezone, 'America/Cuiaba');
  // O instante continua fresco mesmo com fuso cacheado.
  assert.equal(p2.server_time, '2026-12-16T16:01:00.000Z');
  limparCacheServerTime();
});

test('precedência preservada com ondas paralelas: unidade do usuário vence a padrão', async () => {
  const db = fakeDb({
    usuarios: [{ id: 'u1', empresa_id: 'e1' }],
    usuario_operacional_memberships: [{ usuario_id: 'u1', unidade_operacional_id: 'un-user', is_primary: true, status: 'ativo' }],
    unidades_operacionais: [
      { id: 'un-user', empresa_id: 'e1', status: 'ativo', is_default: false, timezone: 'America/Manaus' },
      { id: 'un-padrao', empresa_id: 'e1', status: 'ativo', is_default: true, timezone: 'America/Cuiaba' },
    ],
    empresas: [{ id: 'e1', timezone: 'America/Fortaleza' }],
  });
  const r = await resolverTimezoneOperacao(db, { usuarioId: 'u1' });
  assert.deepEqual(r, { timezone: 'America/Manaus', source: 'unidade_usuario' });
});
