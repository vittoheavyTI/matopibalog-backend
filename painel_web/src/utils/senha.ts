export const MENSAGEM_SENHA = 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.';
export const AJUDA_SENHA = 'Pelo menos 8 caracteres, com letras e números.';
export function senhaValida(senha: string) {
  return senha.length >= 8 && /[A-Za-zÀ-ÿ]/.test(senha) && /\d/.test(senha);
}
