// Atividade real do operador (mouse, teclado, rolagem, toque, foco) conta como
// uso da sessão: preencher um formulário longo sem clicar em botão NÃO pode
// derrubar a sessão. Lógica pura e testável; o AuthContext liga os listeners.

export const JANELA_ATIVIDADE_MS = 5 * 60 * 1000; // atividade recente p/ renovar
export const ANTECEDENCIA_RENOVACAO_MS = 90 * 1000; // renova 90s antes do exp
export const ANTECEDENCIA_AVISO_MS = 2 * 60 * 1000; // avisa 2min antes do exp

export type DecisaoSessao = 'aguardar' | 'renovar' | 'avisar' | 'expirada';

/**
 * Decide o que fazer com a sessão a partir do exp do access token e da última
 * atividade do operador. Sem atividade recente não renova (preserva o idle de
 * segurança no backend); com atividade, renova silenciosamente antes de expirar.
 */
export function decidirSessao(
  { agora, expiraEm, ultimaAtividade }:
  { agora: number; expiraEm: number | null; ultimaAtividade: number },
): DecisaoSessao {
  if (!expiraEm) return 'aguardar';
  const restante = expiraEm - agora;
  if (restante <= 0) return 'expirada';
  const ativoRecente = agora - ultimaAtividade <= JANELA_ATIVIDADE_MS;
  if (restante <= ANTECEDENCIA_RENOVACAO_MS && ativoRecente) return 'renovar';
  if (restante <= ANTECEDENCIA_AVISO_MS && !ativoRecente) return 'avisar';
  return 'aguardar';
}

/** Eventos que contam como atividade do operador (não só clique em botão). */
export const EVENTOS_ATIVIDADE = [
  'pointermove', 'pointerdown', 'keydown', 'scroll', 'touchstart', 'focus',
] as const;
