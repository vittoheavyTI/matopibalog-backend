'use strict';
// Regra única de senha nova: alfanumérica, mínimo 8, sem símbolo/maiúscula obrigatórios.
const MENSAGEM_SENHA = 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.';
function senhaValida(senha) {
  const s = String(senha || '');
  return s.length >= 8 && /[A-Za-zÀ-ÿ]/.test(s) && /\d/.test(s);
}
module.exports = { MENSAGEM_SENHA, senhaValida };
