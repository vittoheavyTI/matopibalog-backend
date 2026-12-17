export type RascunhoResolucao = {
  resolucao: string;
  motivoAssumir: string;
};

export type RascunhosResolucao = Record<string, RascunhoResolucao>;

export const CHAVE_RASCUNHOS_RESOLUCAO = 'matopiba:rascunhos-resolucao-tickets';

const vazio: RascunhoResolucao = { resolucao: '', motivoAssumir: '' };

export function rascunhoResolucao(
  rascunhos: RascunhosResolucao,
  ticketId: string,
): RascunhoResolucao {
  return rascunhos[ticketId] || vazio;
}

export function atualizarRascunhoResolucao(
  rascunhos: RascunhosResolucao,
  ticketId: string,
  patch: Partial<RascunhoResolucao>,
): RascunhosResolucao {
  return {
    ...rascunhos,
    [ticketId]: { ...rascunhoResolucao(rascunhos, ticketId), ...patch },
  };
}

export function limparRascunhoResolucao(
  rascunhos: RascunhosResolucao,
  ticketId: string,
): RascunhosResolucao {
  if (!(ticketId in rascunhos)) return rascunhos;
  const proximos = { ...rascunhos };
  delete proximos[ticketId];
  return proximos;
}

export function carregarRascunhosResolucao(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): RascunhosResolucao {
  try {
    const bruto = storage?.getItem(CHAVE_RASCUNHOS_RESOLUCAO);
    if (!bruto) return {};
    const parsed = JSON.parse(bruto);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([ticketId, valor]) => {
        if (!valor || typeof valor !== 'object') return [];
        const item = valor as Partial<RascunhoResolucao>;
        return [[ticketId, {
          resolucao: typeof item.resolucao === 'string' ? item.resolucao : '',
          motivoAssumir: typeof item.motivoAssumir === 'string' ? item.motivoAssumir : '',
        }]];
      }),
    );
  } catch {
    return {};
  }
}

export function salvarRascunhosResolucao(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  rascunhos: RascunhosResolucao,
) {
  try {
    if (!storage) return;
    if (Object.keys(rascunhos).length === 0) storage.removeItem(CHAVE_RASCUNHOS_RESOLUCAO);
    else storage.setItem(CHAVE_RASCUNHOS_RESOLUCAO, JSON.stringify(rascunhos));
  } catch {
    // O estado em memória continua preservando o texto nesta sessão.
  }
}
