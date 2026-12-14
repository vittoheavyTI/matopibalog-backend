// Telefone brasileiro — fonte única do painel.
// Máscara/exibição: celular (00) 0 0000-0000, fixo (00) 0000-0000.
// Colar com DDI (+55 ...) ou tronco (0 ...) é tratado: o DDI não vira DDD.
// O formato SALVO não muda neste lote: quem já gravava mascarado continua
// mascarado; quem gravava dígitos com DDI (WhatsApp de suporte) continua
// gravando dígitos — só a exibição/edição passa pela máscara.

/** Placeholder único de todo campo de telefone do painel. */
export const PLACEHOLDER_TELEFONE = '(00) 0 0000-0000';

/**
 * Dígitos nacionais (DDD + número), sem DDI/tronco.
 * 12–13 dígitos começando com 55 → remove o DDI (DDD 55 com 11 dígitos é
 * número nacional válido e NÃO é removido). 11–12 dígitos começando com 0
 * → remove o tronco. O resto volta como veio (quem valida é o chamador).
 */
export function digitosTelefone(valor: unknown): string {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) {
    return digitos.slice(2);
  }
  if ((digitos.length === 11 || digitos.length === 12) && digitos.startsWith('0')) {
    return digitos.slice(1);
  }
  return digitos;
}

/**
 * Máscara progressiva para onChange e exibição de número completo.
 * Aceita colar com DDI: "+55 (77) 9 9999-1234" → "(77) 9 9999-1234".
 */
export function formatPhone(valor: unknown): string {
  const digitos = digitosTelefone(valor).slice(0, 11);
  if (digitos.length === 0) return '';
  if (digitos.length <= 2) return `(${digitos}`;
  if (digitos.length <= 6) return `(${digitos.slice(0, 2)}) ${digitos.slice(2)}`;
  if (digitos.length <= 10) {
    return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 6)}-${digitos.slice(6)}`;
  }
  return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 3)} ${digitos.slice(3, 7)}-${digitos.slice(7, 11)}`;
}

/**
 * Exibição segura: número completo (10/11 dígitos, com ou sem DDI) sai
 * mascarado; valor legado incompleto/estranho sai como está (não esconde
 * dado); vazio sai como `vazio`.
 */
export function exibirTelefone(valor: unknown, vazio = '-'): string {
  const bruto = String(valor ?? '').trim();
  if (!bruto) return vazio;
  const digitos = digitosTelefone(bruto);
  if (digitos.length === 10 || digitos.length === 11) return formatPhone(digitos);
  return bruto;
}

/**
 * Número para wa.me: só dígitos com DDI 55. Aceita mascarado, nacional ou
 * já com DDI. Inválido (curto demais/longo demais) → '' (sem link quebrado).
 */
export function numeroWhatsapp(valor: unknown): string {
  const digitos = digitosTelefone(valor);
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`;
  return '';
}
