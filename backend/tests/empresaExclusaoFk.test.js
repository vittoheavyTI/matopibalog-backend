const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { conflitoFk } = require('../utils/pgError');

// Incidente 2026-12-24: DELETE /painel-admin/empresas/:id retornou 500
// 'Erro ao excluir empresa.' para conta com registros vinculados (FK 23503
// sem mapeamento). Correção: FK → 409 orientando arquivar, nunca cascade.

const MSG = 'Esta conta possui registros vinculados e não pode ser excluída. Arquive a conta para preservar os registros vinculados.';

test('conflitoFk: 23503 → 409 com orientação de arquivar', () => {
  const r = conflitoFk({
    code: '23503',
    message: 'update or delete on table "empresas" violates foreign key constraint "usuarios_empresa_id_fkey" on table "usuarios"',
    details: 'Key (id)=(21e4160b-862b-47af-a63f-66325f12d958) is still referenced from table "usuarios".',
  }, MSG);
  assert.equal(r.status, 409);
  assert.equal(r.message, MSG);
});

test('conflitoFk: só mensagem de foreign key (sem code) → 409', () => {
  const r = conflitoFk({ message: 'foreign key violation' }, MSG);
  assert.equal(r.status, 409);
  assert.equal(r.message, MSG);
});

test('conflitoFk: mensagem NÃO expõe detalhes técnicos', () => {
  const r = conflitoFk({
    code: '23503',
    message: 'violates foreign key constraint "usuarios_empresa_id_fkey"',
    details: 'Key (id)=(x) is still referenced.',
  }, MSG);
  const msg = r.message.toLowerCase();
  assert.ok(!msg.includes('foreign key'), 'não pode vazar texto do Postgres');
  assert.ok(!msg.includes('23503'), 'não pode vazar código SQL');
  assert.ok(!msg.includes('usuarios_empresa_id_fkey'), 'não pode vazar constraint');
});

test('conflitoFk: erro que NÃO é FK não é mascarado (retorna null → segue 500)', () => {
  assert.equal(conflitoFk({ code: '23505', message: 'duplicate key' }, MSG), null);
  assert.equal(conflitoFk({ code: '22P02', message: 'invalid input syntax for type uuid' }, MSG), null);
  assert.equal(conflitoFk({ message: 'connection timeout' }, MSG), null);
  assert.equal(conflitoFk(null, MSG), null);
  assert.equal(conflitoFk(undefined, MSG), null);
});

test('rota DELETE /empresas/:id mapeia FK→409, guarda id malformado e preserva 409 de contratos/500', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'painel-admin.js'), 'utf8');
  const inicio = src.indexOf("router.delete('/empresas/:id'");
  assert.ok(inicio >= 0, 'handler DELETE /empresas/:id existe');
  const trecho = src.slice(inicio, src.indexOf('\n});', inicio));
  assert.ok(trecho.includes('idUuidValido(req.params.id)'), 'id malformado → 400 antes do banco');
  assert.ok(trecho.includes('conflitoFk(error,'), 'FK mapeada via conflitoFk');
  assert.ok(trecho.includes('Arquive a conta para preservar os registros vinculados'), 'mensagem orienta arquivar');
  assert.ok(trecho.includes("status(409)"), '409 de contratos preservado');
  assert.ok(trecho.includes("status(500).json({ message: 'Erro ao excluir empresa.' })"), '500 só para erro inesperado');
  assert.equal((trecho.match(/\.delete\(\)/g) || []).length, 1, 'só o delete da empresa — nunca apagar registros filhos');
});
