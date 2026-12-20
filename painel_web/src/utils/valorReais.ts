// Máscara de reais: digitar só números, o campo se organiza sozinho
// no padrão brasileiro (1.234,56), com os dois últimos dígitos como
// centavos. O valor guardado no formulário continua numérico
// ("1234.56") para não quebrar cálculo nem envio ao backend.
export function mascaraReaisDeDigitos(texto: string): { exibicao: string; numerico: string } {
  const digitos = texto.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 15);
  if (!digitos) return { exibicao: '', numerico: '' };
  const centavos = digitos.padStart(3, '0');
  const inteiro = centavos.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decimal = centavos.slice(-2);
  return { exibicao: `${inteiro},${decimal}`, numerico: `${centavos.slice(0, -2)}.${decimal}` };
}

export function exibicaoReaisDeNumerico(valor: string | number | null | undefined): string {
  if (valor === '' || valor == null) return '';
  const numero = typeof valor === 'number' ? valor : Number(String(valor).replace(',', '.'));
  if (!Number.isFinite(numero)) return String(valor);
  return numero.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
