'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { empresaIdValido, chaveDedupeModoTrabalho, montarNotificacaoModoTrabalho } = require('../services/modoTrabalhoService');

const ID = '123e4567-e89b-12d3-a456-426614174000';

test('empresaIdValido aceita UUID e rejeita texto livre (nunca chega ao Postgres)', () => {
  assert.equal(empresaIdValido(ID), true);
  assert.equal(empresaIdValido('abc'), false);
  assert.equal(empresaIdValido(''), false);
  assert.equal(empresaIdValido(null), false);
});

test('dedupe: duplo clique na mesma janela gera a mesma chave; janela seguinte, outra', () => {
  const base = { empresaId: ID, atorId: 'super-1' };
  assert.equal(
    chaveDedupeModoTrabalho({ ...base, agora: 1_700_000_000_000 }),
    chaveDedupeModoTrabalho({ ...base, agora: 1_700_000_030_000 }),
  );
  assert.notEqual(
    chaveDedupeModoTrabalho({ ...base, agora: 1_700_000_000_000 }),
    chaveDedupeModoTrabalho({ ...base, agora: 1_700_000_120_000 }),
  );
  assert.notEqual(
    chaveDedupeModoTrabalho({ ...base, agora: 1_700_000_000_000 }),
    chaveDedupeModoTrabalho({ empresaId: ID, atorId: 'super-2', agora: 1_700_000_000_000 }),
  );
});

test('notificação nomeia a conta e tranquiliza sobre permissões', () => {
  const n = montarNotificacaoModoTrabalho({ empresa: { id: ID, nome: 'Transportes X' }, atorNome: 'Jordão' });
  assert.equal(n.tipo, 'modo_trabalho_assumido');
  assert.match(n.mensagem, /Transportes X/);
  assert.match(n.mensagem, /Nenhuma permissão/);
  assert.equal(n.entidade_id, ID);
});
