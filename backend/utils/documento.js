'use strict';

// Validação de dígito verificador (checksum) de CPF/CNPJ no backend.
// Antes só o COMPRIMENTO era conferido na aquisição: documento com dígito
// errado criava a conta e só quebrava depois (billing/Asaas, contrato).
// O frontend já valida; o backend é a defesa principal.

function apenasDigitos(valor) {
  return String(valor || '').replace(/\D+/g, '');
}

function cpfValido(valor) {
  const cpf = apenasDigitos(valor);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  for (const tamanho of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < tamanho; i++) soma += Number(cpf[i]) * (tamanho + 1 - i);
    const digito = ((soma * 10) % 11) % 10;
    if (digito !== Number(cpf[tamanho])) return false;
  }
  return true;
}

function cnpjValido(valor) {
  const cnpj = apenasDigitos(valor);
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
  const digito = (base) => {
    let soma = 0;
    let peso = base.length - 7;
    for (let i = 0; i < base.length; i++) {
      soma += Number(base[i]) * peso;
      peso = peso === 2 ? 9 : peso - 1;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(cnpj.slice(0, 12)) === Number(cnpj[12])
    && digito(cnpj.slice(0, 13)) === Number(cnpj[13]);
}

// Documento de cobrança: CPF (11) ou CNPJ (14), com checksum. Vazio não é
// válido aqui — quem aceita ausência decide antes de chamar.
function documentoValido(valor) {
  const d = apenasDigitos(valor);
  if (d.length === 11) return cpfValido(d);
  if (d.length === 14) return cnpjValido(d);
  return false;
}

module.exports = { apenasDigitos, cpfValido, cnpjValido, documentoValido };
