// Busca compartilhada do painel (padrão-ouro: Motoristas).
// Texto compara sem acento e sem caixa; documento/telefone comparam só
// dígitos. Cada página continua decidindo QUAIS campos entram — aqui vive
// só o "como comparar", para nenhuma tela divergir da outra.

/** Minúsculas, sem acentos e sem espaços nas pontas. */
export function normalizarBusca(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Só os dígitos de um valor (CPF/CNPJ/telefone/placa numérica). */
export function digitosBusca(s: unknown): string {
  return String(s ?? '').replace(/\D/g, '');
}

/**
 * O termo corresponde a algum dos campos?
 * - `camposTexto`: substring sem acento/caixa (nome, e-mail, origem...).
 * - `camposDigitos`: substring só de dígitos, exigindo 3+ dígitos no termo
 *   (evita "1" casar com todo CPF/telefone da lista).
 * Termo vazio corresponde a tudo (busca limpa não filtra nada).
 */
export function correspondeBusca(
  busca: string,
  camposTexto: Array<unknown> = [],
  camposDigitos: Array<unknown> = [],
): boolean {
  const termo = normalizarBusca(busca);
  if (!termo) return true;
  if (camposTexto.some((c) => normalizarBusca(c).includes(termo))) return true;
  const digitos = digitosBusca(termo);
  if (digitos.length >= 3 && camposDigitos.some((c) => digitosBusca(c).includes(digitos))) {
    return true;
  }
  return false;
}
