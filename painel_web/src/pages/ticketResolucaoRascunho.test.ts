import { describe, expect, it } from 'vitest';
import {
  atualizarRascunhoResolucao,
  carregarRascunhosResolucao,
  CHAVE_RASCUNHOS_RESOLUCAO,
  limparRascunhoResolucao,
  rascunhoResolucao,
  salvarRascunhosResolucao,
} from './ticketResolucaoRascunho';

describe('rascunho de resolução do ticket', () => {
  it('preserva texto por ticket ao remontar o modal depois de assumir', () => {
    let rascunhos = atualizarRascunhoResolucao({}, 'ticket-1', {
      resolucao: 'Resolução digitada antes de assumir',
    });
    rascunhos = atualizarRascunhoResolucao(rascunhos, 'ticket-2', {
      resolucao: 'Outro chamado',
    });

    // Nova leitura do estado da página, como na remontagem do formulário.
    expect(rascunhoResolucao(rascunhos, 'ticket-1').resolucao)
      .toBe('Resolução digitada antes de assumir');
    expect(rascunhoResolucao(rascunhos, 'ticket-2').resolucao).toBe('Outro chamado');
  });

  it('persiste na sessão e limpa só depois de resolver', () => {
    const dados = new Map<string, string>();
    const storage = {
      getItem: (chave: string) => dados.get(chave) ?? null,
      setItem: (chave: string, valor: string) => { dados.set(chave, valor); },
      removeItem: (chave: string) => { dados.delete(chave); },
    };
    const rascunhos = atualizarRascunhoResolucao({}, 'ticket-1', {
      resolucao: 'Texto preservado',
      motivoAssumir: 'SLA vencido',
    });

    salvarRascunhosResolucao(storage, rascunhos);
    expect(dados.has(CHAVE_RASCUNHOS_RESOLUCAO)).toBe(true);
    expect(carregarRascunhosResolucao(storage)).toEqual(rascunhos);

    salvarRascunhosResolucao(storage, limparRascunhoResolucao(rascunhos, 'ticket-1'));
    expect(carregarRascunhosResolucao(storage)).toEqual({});
  });
});
