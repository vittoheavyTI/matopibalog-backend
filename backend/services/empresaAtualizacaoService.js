'use strict';

// Validação PURA do PUT /painel-admin/empresas/:id (sem I/O, testável).
//
// Fecha o truque plano×tipo: o tipo que decide a elegibilidade do plano é
// SEMPRE o gravado no banco — `tipo` no corpo é ignorado (o PUT nunca o
// gravou, então confiar nele permitia vestir a conta de autônomo só para
// passar na trava e gravar plano incompatível).
//
// "Sem plano" não atribui nem limpa em silêncio: plano_id vazio/null só
// limpa o plano quando vem acompanhado de `remover_plano: true` explícito.
// Sem isso, o plano atual é preservado (formulário que não carregou os
// planos não pode zerar a conta ao salvar o nome).

const { documentoValido, apenasDigitos } = require('../utils/documento');

const STATUS_EMPRESA = ['ativo', 'trial', 'suspenso', 'bloqueado', 'expirado', 'cancelado'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function erro(message) {
  return { erro: { status: 400, message } };
}

// Dígitos nacionais de um telefone BR: remove DDI 55 (12–13 dígitos) e
// tronco 0 (11–12 dígitos). Espelha painel_web/src/utils/telefone.ts.
function digitosTelefoneNacional(valor) {
  const digitos = String(valor == null ? '' : valor).replace(/\D/g, '');
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) {
    return digitos.slice(2);
  }
  if ((digitos.length === 11 || digitos.length === 12) && digitos.startsWith('0')) {
    return digitos.slice(1);
  }
  return digitos;
}

/**
 * Monta o patch validado a partir do corpo, SEM plano_id (a rota resolve o
 * plano contra o banco). Retorna { patch, plano: { informado, remover } }
 * ou { erro: { status, message } } com mensagem pt-BR pronta para a tela.
 */
function validarAtualizacaoEmpresa(body) {
  const b = body && typeof body === 'object' ? body : {};
  const patch = {};

  if (b.nome !== undefined) {
    if (typeof b.nome !== 'string' || b.nome.trim() === '') {
      return erro('Informe o nome da conta.');
    }
    if (b.nome.trim().length > 160) {
      return erro('O nome da conta deve ter no máximo 160 caracteres.');
    }
    patch.nome = b.nome.trim();
  }

  if (b.cnpj !== undefined) {
    if (b.cnpj !== null && typeof b.cnpj !== 'string') {
      return erro('Documento inválido.');
    }
    // Troca de documento passa pelo dígito verificador (vazio limpa) —
    // mesma regra que o PUT já tinha antes deste lote.
    if (b.cnpj && apenasDigitos(b.cnpj) && !documentoValido(b.cnpj)) {
      return erro('Documento (CPF/CNPJ) inválido. Confira os dígitos e tente novamente.');
    }
    patch.cnpj = typeof b.cnpj === 'string' ? b.cnpj.trim() : b.cnpj;
  }

  if (b.email !== undefined) {
    if (b.email !== null && typeof b.email !== 'string') {
      return erro('E-mail de contato inválido.');
    }
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    if (email !== '' && (email.length > 254 || !EMAIL_RE.test(email))) {
      return erro('E-mail de contato inválido. Confira o endereço informado.');
    }
    patch.email_contato = email;
  }

  if (b.telefone !== undefined) {
    if (b.telefone !== null && typeof b.telefone !== 'string') {
      return erro('Telefone de contato inválido.');
    }
    const telefone = typeof b.telefone === 'string' ? b.telefone.trim() : '';
    if (telefone !== '') {
      const digitos = digitosTelefoneNacional(telefone);
      if (digitos.length !== 10 && digitos.length !== 11) {
        return erro('Telefone de contato inválido. Informe DDD + número, por exemplo (77) 9 9999-1234.');
      }
    }
    // Formato salvo preservado: grava como veio (mascarado ou dígitos).
    patch.telefone_contato = telefone;
  }

  if (b.status !== undefined) {
    if (!STATUS_EMPRESA.includes(b.status)) {
      return erro(`Status inválido. Use um destes: ${STATUS_EMPRESA.join(', ')}.`);
    }
    patch.status = b.status;
  }

  const planoInformado = b.plano_id !== undefined
    && b.plano_id !== null
    && String(b.plano_id).trim() !== '';

  return {
    patch,
    plano: {
      informado: planoInformado,
      // Só limpa com pedido explícito; vazio sozinho preserva o atual.
      remover: !planoInformado && b.remover_plano === true,
    },
  };
}

module.exports = { STATUS_EMPRESA, digitosTelefoneNacional, validarAtualizacaoEmpresa };
