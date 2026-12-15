const test = require('node:test');
const assert = require('node:assert/strict');

const {
  planoComAdministrador,
  planoAutonomoCompativel,
  selecionarPlanoAutonomo,
} = require('../utils/planoAutonomo');

const SOLO = {
  id: 'solo',
  nome: 'Autônomo Solo',
  categoria: 'autonomo',
  ativo: true,
  recursos: ['Gestão de fretes e despesas', 'App do motorista'],
};
const COM_ADMIN = {
  id: 'admin',
  nome: 'Autônomo + Admin',
  categoria: 'autonomo',
  ativo: true,
  recursos: ['Tudo do Autônomo Solo', 'Administrador no painel web'],
};

test('separa autônomo puro de autônomo com administrador', () => {
  assert.equal(planoComAdministrador(SOLO), false);
  assert.equal(planoComAdministrador(COM_ADMIN), true);
  assert.equal(planoAutonomoCompativel(SOLO, false), true);
  assert.equal(planoAutonomoCompativel(SOLO, true), false);
  assert.equal(planoAutonomoCompativel(COM_ADMIN, false), false);
  assert.equal(planoAutonomoCompativel(COM_ADMIN, true), true);
});

test('fallback escolhe o plano do tipo de conta, não o mais barato', () => {
  assert.equal(selecionarPlanoAutonomo([SOLO, COM_ADMIN], false).id, 'solo');
  assert.equal(selecionarPlanoAutonomo([SOLO, COM_ADMIN], true).id, 'admin');
});

test('plano de empresa ou inativo nunca é compatível com autônomo', () => {
  assert.equal(planoAutonomoCompativel({ ...SOLO, categoria: 'empresa' }, false), false);
  assert.equal(planoAutonomoCompativel({ ...COM_ADMIN, ativo: false }, true), false);
});

test('campo explícito futuro tem prioridade sobre nome e recursos', () => {
  assert.equal(planoComAdministrador({ ...COM_ADMIN, com_administrador: false }), false);
  assert.equal(planoComAdministrador({ ...SOLO, com_administrador: true }), true);
});
