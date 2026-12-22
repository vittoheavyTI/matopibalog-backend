import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MesaAprovacoesGestor } from './MesaAprovacoesGestor';

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock('../api', () => ({
  default: {
    get: (...a: any[]) => getMock(...a),
    post: (...a: any[]) => postMock(...a),
  },
}));

const recente = (status: string, aceitos: any[] = []) => ({
  tipo: 'chamada', id: 'c1', origem: 'Luís Eduardo Magalhães, Bahia',
  destino: 'Salvador, Bahia', aprovacao_status: 'aprovada',
  decidida_por_nome: 'TESTE Gestor da Empresa', decidida_em: '2026-12-22T05:14:00Z',
  status_efetivo: status, caminhoes_necessarios: 1,
  confirmados: aceitos.length, aguardando_resposta: aceitos.length ? 0 : 3,
  recusados: 0, aceitos,
});

describe('MesaAprovacoesGestor — botão Atualizar', () => {
  beforeEach(() => { getMock.mockReset(); postMock.mockReset(); });

  it('clique busca dados frescos, mostra Atualizando… desabilitado e horário', async () => {
    let resolverSegunda: (v: any) => void = () => {};
    getMock
      .mockResolvedValueOnce({ data: { itens: [], recentes: [recente('aberta')] } })
      .mockImplementationOnce(() => new Promise((res) => { resolverSegunda = res; }));
    render(<MesaAprovacoesGestor />);
    await waitFor(() => expect(screen.getByText(/Chamada aberta/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Atualizar/ }));
    const botao = await screen.findByRole('button', { name: /Atualizando/ }) as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(getMock).toHaveBeenLastCalledWith('/fretes/aprovacoes/pendentes');
    resolverSegunda({ data: { itens: [], recentes: [recente('preenchida',
      [{ motorista_nome: 'TESTE Motorista', placa: 'TST1A12', frete_status: 'ativo' }])] } });
    await waitFor(() => expect(screen.getByText(/Aceitou: TESTE Motorista/)).toBeTruthy());
    expect(screen.getByText(/Atualizado às/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /Atualizar/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('auditoria: re-chamada e inserção manual aparecem no acompanhamento', async () => {
    getMock.mockResolvedValueOnce({ data: { itens: [], recentes: [
      { ...recente('expirada'), tentativa_numero: 2, resultado_anterior: 'expirada' },
      { tipo: 'frete', id: 'f1', origem: 'Luís Eduardo Magalhães, Bahia',
        destino: 'Salvador, Bahia', aprovacao_status: 'aprovada',
        decidida_por_nome: 'TESTE Gestor da Empresa', decidida_em: '2026-12-22T06:00:00Z',
        status_efetivo: 'ativo', caminhoes_necessarios: 1, confirmados: 1,
        aguardando_resposta: 0, recusados: 0, aceitos: [],
        insercao_manual: { caminho: 'apos_duas_expiradas', motivo: 'Confirmado por telefone',
          tentativas_expiradas_sem_resposta: 2 } },
    ] } });
    render(<MesaAprovacoesGestor />);
    await waitFor(() => expect(screen.getByText(/Re-chamada — tentativa 2/)).toBeTruthy());
    expect(screen.getByText(/Inserção manual de motorista após duas chamadas expiradas/)).toBeTruthy();
    expect(screen.getByText(/Confirmado por telefone/)).toBeTruthy();
  });

  it('erro na atualização é visível e mantém os dados exibidos', async () => {
    getMock
      .mockResolvedValueOnce({ data: { itens: [], recentes: [recente('expirada')] } })
      .mockRejectedValueOnce({ response: { data: { message: 'Falha temporária ao atualizar.' } } });
    render(<MesaAprovacoesGestor />);
    await waitFor(() => expect(screen.getByText(/Chamada expirada/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Atualizar/ }));
    await waitFor(() => expect(screen.getAllByText(/Falha temporária ao atualizar/).length).toBeGreaterThan(0));
    expect(screen.getByText(/Chamada expirada/)).toBeTruthy();
  });

  it('acompanhamento: cadeia de re-chamadas é um card só com histórico', async () => {
    const tentativa = (n: number, status: string) => ({
      ...recente(status), id: `c${n}`, tentativa_numero: n,
      ...(n > 1 ? { chamada_anterior_id: `c${n - 1}`,
        resultado_anterior: n === 3 ? 'cancelada' : 'expirada' } : {}),
      decidida_em: `2026-12-22T0${n}:00:00Z`,
    });
    getMock.mockResolvedValueOnce({ data: { itens: [], recentes: [
      tentativa(3, 'aberta'), tentativa(2, 'cancelada'), tentativa(1, 'expirada'),
    ] } });
    render(<MesaAprovacoesGestor />);
    await waitFor(() => expect(screen.getByText(/Re-chamada — tentativa 3 de 3/)).toBeTruthy());
    expect(screen.getAllByText('Luís Eduardo Magalhães, Bahia → Salvador, Bahia')).toHaveLength(1);
    expect(screen.getByText(/Histórico das tentativas: tentativa 1 expirada/)).toBeTruthy();
    expect(screen.getByText(/tentativa 3 aberta/)).toBeTruthy();
    expect(screen.getAllByText(/Chamada aberta — aguardando resposta/)).toHaveLength(1);
  });
});
