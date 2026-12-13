import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PainelAssinaturas } from './PainelAssinaturas';
import { Faturas } from './Faturas';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const conta = (id: string, nome: string, preco: number, status = 'ativo') => ({
  id, nome, tipo: 'empresa', cnpj: '00.000.000/0001-00', status,
  billing_status: 'ativo', asaas_subscription_id: `sub-${id}`,
  planos: { nome: 'Empresa Start', preco_mensal: preco },
});

describe('Assinaturas — métricas no padrão do Financeiro', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: [
      conta('1', 'Empresa Alfa', 299.9), conta('2', 'Empresa Beta', 599.8),
      conta('3', 'Empresa Trial', 299.9, 'trial'),
    ] });
  });

  it('âncora MRR, cards que filtram, gráfico por plano e donut', async () => {
    render(<PainelAssinaturas embedded />);
    expect(await screen.findByRole('button', { name: /MRR contratado.*Ver assinaturas ativas/ })).toBeTruthy();
    expect(screen.getByLabelText('Gráfico de MRR por plano')).toBeTruthy();
    expect(screen.getByRole('img', { name: /ativo: 2/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Em trial: 1\. Filtrar trial/ }));
    expect(screen.getByText('Empresa Trial')).toBeTruthy();
    expect(screen.queryByText('Empresa Alfa')).toBeNull();
  });

  it('erro mostra alerta com tentar novamente, sem parecer lista vazia', async () => {
    vi.mocked(api.get).mockRejectedValueOnce({ response: { data: { message: 'Falha ao consultar assinaturas.' } } });
    render(<PainelAssinaturas embedded />);
    expect(screen.getByRole('status')).toHaveTextContent(/Carregando assinaturas/);
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao consultar assinaturas.');
    expect(screen.queryByText(/Nenhuma assinatura encontrada/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/ }));
    expect(await screen.findByText('Empresa Alfa')).toBeTruthy();
  });
});

describe('Faturas — métricas no padrão do Financeiro', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation((url: string) => Promise.resolve({
      data: url.includes('cobrancas') ? [
        { id: 'f1', empresa_id: '1', asaas_id: 'pay_1', valor: 299.9, tipo_pagamento: 'PIX', status: 'vencido', invoice_url: '', pix_qr_code: '', due_date: '2026-12-01', pago_em: null, created_at: '2026-11-01', empresas: { nome: 'Empresa Alfa', tipo: 'empresa', status: 'ativo', plano_id: null, planos: { nome: 'Empresa Start' } } },
        { id: 'f2', empresa_id: '2', asaas_id: 'pay_2', valor: 599.8, tipo_pagamento: 'PIX', status: 'pago', invoice_url: '', pix_qr_code: '', due_date: '2026-12-01', pago_em: '2026-12-05', created_at: '2026-11-01', empresas: { nome: 'Empresa Beta', tipo: 'empresa', status: 'ativo', plano_id: null, planos: { nome: 'Empresa Start' } } },
      ] : [],
    }));
  });

  it('âncora a receber, vencidas que filtram, gráfico por conta e donut', async () => {
    render(<MemoryRouter><Faturas embedded /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /A receber.*Ver pendentes/ })).toBeTruthy();
    expect(screen.getByLabelText('Gráfico de valores a receber por conta')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Vencido: 1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Vencidas: 1\. Resolver vencidas/ }));
    expect(screen.getAllByText('Empresa Alfa').length).toBeGreaterThan(0);
    expect(screen.queryByText('Empresa Beta')).toBeNull();
  });
});
