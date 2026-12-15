'use strict';

// Regressão PGRST201 (2026-12-15): a migration 107 criou a segunda FK
// empresas -> planos (tipo_pendente_plano_id), então todo embed PostgREST
// de `planos` a partir de `empresas` ficou ambíguo e o Supabase passou a
// responder PGRST201 ("Could not embed because more than one relationship
// was found"). Todo embed precisa do hint da FK original do plano vigente:
// planos!empresas_plano_id_fkey(...). A resposta mantém a chave `planos`.
//
// Este teste varre o backend (JS de runtime e testes) e falha se qualquer
// embed voltar sem hint. SQL/migrations e tests-pg ficam fora: lá
// REFERENCES planos(id) é DDL, não embed PostgREST.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BACKEND = path.join(__dirname, '..');
const SEM_HINT = /(?<![\w])planos\(/g;
const COM_HINT = /planos!empresas_plano_id_fkey\(/g;

function arquivosJs(dir) {
  const encontrados = [];
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === 'node_modules') continue;
    const completo = path.join(dir, entrada.name);
    if (entrada.isDirectory()) encontrados.push(...arquivosJs(completo));
    else if (entrada.isFile() && entrada.name.endsWith('.js') && completo !== __filename) {
      encontrados.push(completo);
    }
  }
  return encontrados;
}

test('nenhum embed de planos sem hint da FK empresas_plano_id_fkey no backend', () => {
  const ofensores = [];
  let comHint = 0;
  for (const arquivo of arquivosJs(BACKEND)) {
    const linhas = fs.readFileSync(arquivo, 'utf8').split('\n');
    linhas.forEach((linha, indice) => {
      comHint += (linha.match(COM_HINT) || []).length;
      if (SEM_HINT.test(linha)) {
        ofensores.push(`${path.relative(BACKEND, arquivo)}:${indice + 1}: ${linha.trim()}`);
      }
      SEM_HINT.lastIndex = 0;
    });
  }
  assert.deepEqual(
    ofensores,
    [],
    'Embed de planos sem hint gera PGRST201 desde a migration 107; ' +
      'use planos!empresas_plano_id_fkey(...):\n' + ofensores.join('\n'),
  );
  // Os 17 embeds corrigidos (painel-admin, pagamentos, tickets e services)
  // precisam continuar existindo com hint — sumir com o embed também quebra
  // a resposta (chave `planos`) das telas e serviços que a consomem.
  assert.ok(comHint >= 17, `esperados ao menos 17 embeds com hint, encontrados ${comHint}`);
});
