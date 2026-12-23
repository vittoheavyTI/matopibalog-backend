'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const path=require('path');
test('importação: lote interrompido, capacidade fail-closed, linha original e comissão',()=>{
 const s=fs.readFileSync(path.join(__dirname,'../controllers/importacaoMotoristasController.js'),'utf8');
 assert.ok(s.includes("codigo:'lote_em_processamento'"));
 assert.ok(s.includes('Não foi possível conferir a capacidade do plano'));
 assert.ok(s.includes('x.linha=original'));
 assert.ok(s.includes('comissão do lote entre 1% e 100%'));
 const ui=fs.readFileSync(path.join(__dirname,'../../painel_web/src/components/ImportarMotoristasModal.tsx'),'utf8');
 assert.ok(ui.includes('revalidar(prev.map'));
 assert.ok(ui.includes('CPF inválido.'));
});

test('importação: CPF duplicado não vaza constraint na linha', () => {
  const ctrl = require('../services/importacaoMotoristas');
  const msg = ctrl.mensagemErroLinha({ code: '23505', message: 'duplicate key value violates unique constraint "motoristas_cpf_key"' });
  assert.match(msg, /CPF já está cadastrado/);
  assert.doesNotMatch(msg, /constraint|duplicate key/);
  assert.doesNotMatch(ctrl.mensagemErroLinha({ code: '42P01', message: 'relation "x" does not exist' }), /relation/);
  assert.equal(ctrl.mensagemErroLinha(new Error('E-mail já cadastrado.')), 'E-mail já cadastrado.');
});
