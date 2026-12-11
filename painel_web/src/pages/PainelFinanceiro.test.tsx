import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PainelFinanceiro } from './PainelFinanceiro';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
vi.mock('./PainelAssinaturas', () => ({ PainelAssinaturas: () => <div>Assinaturas stub</div> }));
vi.mock('./Faturas', () => ({ Faturas: () => <div>Faturas stub</div> }));

const conta = (id: string, nome: string, preco: number, status = 'ativo') => ({
  id, nome, tipo: 'empresa', cnpj: '00.000.000/0001-00', status,
  billing_status: 'ativo', asaas_subscription_id: `sub-${id}`,
  planos: { nome: 'Empresa Start', preco_mensal: preco },
});

describe('Financeiro — dashboard de métricas', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: [
      conta('1', 'Empresa Alfa', 299.9), conta('2', 'Empresa Beta', 599.8),
      conta('3', 'Empresa Suspensa', 299.9, 'suspenso'),
    ] });
  });

  it('mostra âncora MRR, ticket médio, gráficos e cards que resolvem', async () => {
    render(<MemoryRouter><PainelFinanceiro /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /MRR contratado.*Ver assinaturas/ })).toBeTruthy();
    expect(screen.getByText(/Ticket médio mensal/)).toBeTruthy();
    expect(screen.getByLabelText('Gráfico de MRR por conta')).toBeTruthy();
    expect(screen.getByText('MRR por plano')).toBeTruthy();
    expect(screen.getByText(/Contas por status/)).toBeTruthy();
    // Sem botões redundantes duplicando as abas (feedback do Jordão)
    expect(screen.queryByLabelText('Ações rápidas do financeiro')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assinaturas →' })).toBeNull();
    // Donut de status com legenda clicável
    expect(screen.getByRole('img', { name: /ativo: 2/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /suspenso: 1 contas\. Resolver alertas/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Inadimplência \/ Alertas.*Resolver alertas/ }));
    expect(await screen.findByText('Contas que exigem atenção')).toBeTruthy();
    expect(screen.getByRole('button', { name: /MRR em risco.*Ver faturas para regularizar/ })).toBeTruthy();
    expect(screen.getByLabelText('Gráfico de valor mensal por conta em alerta')).toBeTruthy();
    expect(screen.getAllByText('Empresa Suspensa').length).toBeGreaterThan(0);
  });
});
