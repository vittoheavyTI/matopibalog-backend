import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Rentabilidade from './Rentabilidade';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));

const item = (id: string, resultado: number, custo: number) => ({
  frete_id: id, status: 'finalizado', realizada: true, receita_realizada: 1000,
  custos: { combustivel: custo, pedagio: 0, outras_despesas: 0, comissao: 0, total: custo },
  resultado_operacional: resultado, margem_percentual: resultado / 10, dados_completos: resultado >= 0,
  alertas: resultado < 0 ? ['lancamentos_pendentes'] : [], data: '2026-12-01', origem: 'A', destino: 'B',
  motorista_id: 'm1', motorista_nome: 'Motorista Teste',
});

describe('Rentabilidade — cards clicáveis com resolução', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(api.get).mockResolvedValue({ data: {
      resumo: { receita_realizada: 2000, custo_direto: 1500, resultado_operacional: 500, margem_percentual: 25, viagens_finalizadas: 2, viagens_em_andamento: 0, viagens_dados_incompletos: 1 },
      itens: [item('f1', 800, 200), item('f2', -300, 1300)],
    } });
  });

  it('card de prejuízo filtra e card de maior custo expande a composição', async () => {
    render(<Rentabilidade />);
    const prejuizo = await screen.findByRole('button', { name: /Resultado operacional.*Ver viagens com prejuízo/ });
    fireEvent.click(prejuizo);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/relatorios/rentabilidade', expect.objectContaining({
      params: expect.objectContaining({ resultado: 'prejuizo' }),
    })));
    fireEvent.click(await screen.findByRole('button', { name: /Custo direto.*Ver maior custo/ }));
    expect(await screen.findByText('Composição do custo')).toBeTruthy();
  });

  it('barra do gráfico e alerta de incompletas levam ao item', async () => {
    render(<Rentabilidade />);
    fireEvent.click(await screen.findByRole('button', { name: /viagem com informações incompletas.*Ver e resolver/ }));
    expect(await screen.findByText('Composição do custo')).toBeTruthy();
  });
});
