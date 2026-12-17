'use strict';

// Whitelist de PII por perfil (Frente B item 3) — GET motoristas/usuarios/
// em-viagem devolviam `select('*')`: quem tinha só drivers.view (Operador,
// Comercial) recebia CPF, e-mail, endereço completo e comissão de todos os
// motoristas; users.view recebia a linha inteira de usuarios.
//
// Projeção em camadas, por permissão EFETIVA do ator:
//  - base (drivers.view/users.view): identificação operacional mínima
//    (nome, placa, status, telefone de contato do motorista, foto);
//  - completo (drivers.manage/users.manage ou super-admin): cadastro
//    (CPF, e-mail, endereço) — quem edita precisa ver o que edita;
//  - financeiro (finance.operational.view ou drivers.manage): comissão.
// Campo fora da whitelist nunca sai, mesmo se a tabela ganhar coluna nova.

function pick(obj, campos) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const c of campos) {
    if (obj[c] !== undefined) out[c] = obj[c];
  }
  return out;
}

const MOTORISTA_BASE = [
  'id', 'empresa_id', 'placa_veiculo', 'status_cadastro',
  'pode_finalizar_viagem', 'pode_criar_frete', 'unidade_operacional_id',
  'empresa_tipo',
];
// Telefone do motorista mora em `usuarios` (USUARIO_MOTORISTA_BASE), não em
// `motoristas`; created_at/updated_at não existem nessas tabelas.
const MOTORISTA_COMPLETO = ['cpf', 'financial_visibility_mode'];
const MOTORISTA_FINANCEIRO = ['percentual_comissao', 'paga_comissao'];
const USUARIO_MOTORISTA_BASE = ['nome', 'status', 'empresa_id', 'telefone', 'foto_url'];
const USUARIO_MOTORISTA_COMPLETO = ['email', 'cep', 'endereco', 'bairro', 'cidade'];

function projetarMotorista(motorista, { completo = false, financeiro = false } = {}) {
  if (!motorista || typeof motorista !== 'object') return motorista;
  const campos = [...MOTORISTA_BASE];
  if (completo) campos.push(...MOTORISTA_COMPLETO);
  if (financeiro || completo) campos.push(...MOTORISTA_FINANCEIRO);
  const out = pick(motorista, campos);
  if (motorista.usuarios) {
    out.usuarios = pick(motorista.usuarios, completo
      ? [...USUARIO_MOTORISTA_BASE, ...USUARIO_MOTORISTA_COMPLETO]
      : USUARIO_MOTORISTA_BASE);
  }
  if (motorista.empresas) out.empresas = pick(motorista.empresas, ['nome', 'tipo']);
  return out;
}

const USUARIO_BASE = [
  'id', 'nome', 'tipo', 'status', 'empresa_id', 'empresa_tipo', 'foto_url',
  'is_super_admin', 'perfil_acesso_nome', 'perfil_acesso_stable_key', 'escopo_rotulo', 'ajustes_de_acesso',
  'permission_template_id', '_orphan',
];
const USUARIO_COMPLETO = ['email', 'telefone', 'cep', 'endereco', 'bairro', 'cidade', 'permissoes'];

function projetarUsuario(usuario, { completo = false } = {}) {
  if (!usuario || typeof usuario !== 'object') return usuario;
  return pick(usuario, completo ? [...USUARIO_BASE, ...USUARIO_COMPLETO] : USUARIO_BASE);
}

module.exports = { projetarMotorista, projetarUsuario };
