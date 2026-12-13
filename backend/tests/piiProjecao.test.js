'use strict';

// Frente B itens 3+5 — whitelist PII por perfil e erros/logs sem PII.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { projetarMotorista, projetarUsuario } = require('../services/piiProjecao');

const motorista = {
  id: 'm1', empresa_id: 'e1', placa_veiculo: 'ABC1D23', cpf: '12345678901',
  percentual_comissao: 12, status_cadastro: 'aprovado', pode_finalizar_viagem: true,
  unidade_operacional_id: 'uni-a', empresa_tipo: 'transportadora',
  financial_visibility_mode: 'commission_only', coluna_nova_secreta: 'x',
  usuarios: {
    nome: 'Mot', email: 'mot@e.test', status: 'ativo', empresa_id: 'e1',
    telefone: '11999990000', cep: '01001000', endereco: 'Rua A', bairro: 'Centro',
    cidade: 'SP', foto_url: 'https://x/f.jpg', permissoes: { dashboard: true },
  },
  empresas: { nome: 'Transp', tipo: 'transportadora', cnpj: '123' },
};

test('drivers.view (base): sem CPF/e-mail/endereço/comissão/coluna nova', () => {
  const out = projetarMotorista(motorista, {});
  assert.equal(out.cpf, undefined);
  assert.equal(out.percentual_comissao, undefined);
  assert.equal(out.coluna_nova_secreta, undefined);
  assert.equal(out.usuarios.email, undefined);
  assert.equal(out.usuarios.endereco, undefined);
  assert.equal(out.usuarios.cep, undefined);
  assert.equal(out.empresas.cnpj, undefined);
  // operacional mínimo preservado
  assert.equal(out.usuarios.nome, 'Mot');
  assert.equal(out.usuarios.telefone, '11999990000');
  assert.equal(out.placa_veiculo, 'ABC1D23');
});

test('financeiro vê comissão, mas não CPF/e-mail', () => {
  const out = projetarMotorista(motorista, { financeiro: true });
  assert.equal(out.percentual_comissao, 12);
  assert.equal(out.cpf, undefined);
  assert.equal(out.usuarios.email, undefined);
});

test('drivers.manage (completo) vê cadastro para editar', () => {
  const out = projetarMotorista(motorista, { completo: true });
  assert.equal(out.cpf, '12345678901');
  assert.equal(out.usuarios.email, 'mot@e.test');
  assert.equal(out.usuarios.endereco, 'Rua A');
  assert.equal(out.percentual_comissao, 12);
});

test('users.view (base) sem e-mail/endereço/permissões legadas; users.manage completo', () => {
  const usuario = {
    id: 'u1', nome: 'Ana', tipo: 'admin', status: 'ativo', empresa_id: 'e1',
    email: 'ana@e.test', telefone: '11988880000', cep: '01001000', endereco: 'Rua B',
    bairro: 'Centro', cidade: 'SP', permissoes: { usuarios: true },
    perfil_acesso_nome: 'Operador', ajustes_de_acesso: 1, senha_hash: 'segredo',
  };
  const base = projetarUsuario(usuario, {});
  assert.equal(base.email, undefined);
  assert.equal(base.endereco, undefined);
  assert.equal(base.permissoes, undefined);
  assert.equal(base.senha_hash, undefined);
  assert.equal(base.perfil_acesso_nome, 'Operador');
  const completo = projetarUsuario(usuario, { completo: true });
  assert.equal(completo.email, 'ana@e.test');
  assert.equal(completo.senha_hash, undefined);
});

test('adminController: projeção ligada e sem eco de message/log com PII', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'controllers/adminController.js'), 'utf8');
  assert.match(src, /projetarMotorista\(m, \{/);
  assert.match(src, /projetarUsuario\(u, \{ completo: camadas\.completoUsuarios \}\)/);
  assert.doesNotMatch(src, /message: '[^']*: ' \+ \(error\.message/);
  assert.doesNotMatch(src, /\$\{authError\.message\}`/);
  assert.doesNotMatch(src, /console\.log\([^)]*\{ email, nome/);
  assert.doesNotMatch(src, /console\.log\([^)]*\bcpf,/);
  const empresa = fs.readFileSync(path.join(__dirname, '..', 'services/empresaService.js'), 'utf8');
  assert.doesNotMatch(empresa, /código \$\{empresa\.codigo_convite\}/);
});
