// Agenda trabalho não-crítico para quando o navegador estiver ocioso, sem
// competir com os dados úteis da primeira pintura pós-login. O timeout
// garante execução mesmo em máquina fraca/aba ocupada. Retorna cancelamento.
export function agendarIdle(callback: () => void, timeoutMs = 2000): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === 'function') {
    const id = w.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(callback, Math.min(timeoutMs, 500));
  return () => window.clearTimeout(id);
}


