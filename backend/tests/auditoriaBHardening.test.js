'use strict';

// Auditoria Frente B (2026-12-13) — hardening: CSV da auditoria de operadores
// sem formula injection e trilha de auditoria sem CPF/chave Pix em payload.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// auditoriaController importa o supabase real na carga; mock mínimo.
const supabasePath = require.resolve('../config/supabase');
const originalCache = require.cache[supabasePath];
require.cache[supabasePath] = {
  id: supabasePath, filename: supabasePath, loaded: true,
  exports: { from: () => ({}) },
};
const { csvEscape } = require('../controllers/auditoriaController');
if (originalCache) require.cache[supabasePath] = originalCache;
else delete require.cache[supabasePath];

const { sanitize } = require('../middlewares/operatorAudit');

test('csvEscape neutraliza formula injection', () => {
  assert.equal(csvEscape('=2+2'), "'=2+2");
  assert.equal(csvEscape('+cmd'), "'+cmd");
  assert.equal(csvEscape('-cmd'), "'-cmd");
  assert.equal(csvEscape('@cmd'), "'@cmd");
  assert.equal(csvEscape('\t=cmd'), "'\t=cmd");
});

test('csvEscape preserva texto comum e escapa separador/aspas', () => {
  assert.equal(csvEscape('Frete criado'), 'Frete criado');
  assert.equal(csvEscape('a;b'), '"a;b"');
  assert.equal(csvEscape('a"b'), '"a""b"');
  assert.equal(csvEscape(null), '');
});

test('sanitize redige CPF, CNPJ e chave Pix do payload auditado', () => {
  const limpo = sanitize({
    nome: 'Motorista',
    cpf: '12345678901',
    cnpj: '12345678000199',
    chave_pix: 'exemplo@pix',
    senha: 'segredo',
    valor: 100,
  });
  assert.equal(limpo.nome, 'Motorista');
  assert.equal(limpo.valor, 100);
  assert.equal(limpo.cpf, '[redigido]');
  assert.equal(limpo.cnpj, '[redigido]');
  assert.equal(limpo.chave_pix, '[redigido]');
  assert.equal(limpo.senha, '[redigido]');
});
