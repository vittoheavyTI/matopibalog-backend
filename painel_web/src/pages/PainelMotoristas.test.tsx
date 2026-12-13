import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PainelMotoristas } from './PainelMotoristas';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }));
const mockApi = api as unknown as { get: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };

const pendente = {
  id: 'm1', status_cadastro: 'pendente', cpf: '000.000.000-00',
  usuarios: { nome: 'Ana Motorista', email: 'ana@exemplo.com' },
  empresas: { nome: 'Empresa Alfa', tipo: 'transportadora' },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.get.mockImplementation((url: string) =>
    Promise.resolve({ data: url.includes('em-viagem') ? [] : [pendente] }));
});

describe('PainelMotoristas — feedback aprovar/reprovar (Frente A)', () => {
  test('aprovar confirma sucesso com o nome', async () => {
    mockApi.patch.mockResolvedValue({ data: {} });
    render(<PainelMotoristas />);
    fireEvent.click(await screen.findByRole('button', { name: /Aprovar/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('Motorista Ana Motorista aprovado.');
    expect(mockApi.patch).toHaveBeenCalledWith('/painel-admin/motoristas/m1/aprovar');
  });

  test('reprovar com erro do servidor mostra alerta (não silencia)', async () => {
    mockApi.patch.mockRejectedValue({ response: { data: { message: 'Motorista com frete ativo não pode ser reprovado.' } } });
    render(<PainelMotoristas />);
    fireEvent.click(await screen.findByRole('button', { name: /Reprovar/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Motorista com frete ativo não pode ser reprovado.');
    await waitFor(() => expect(screen.getByRole('button', { name: /Reprovar/ })).not.toBeDisabled());
  });
});
