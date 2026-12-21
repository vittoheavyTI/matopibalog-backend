import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  avaliarErroResposta: vi.fn(() => ({ sessaoExpirada: false, rateLimited: false })),
  newClientRequestId: () => 'test-id',
}));

const permissao = { podeGerenciar: false };
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => permissao.podeGerenciar }),
}));

import api from '../api';
import { Motoristas } from './Motoristas';

const mockApi = api as unknown as { get: any };

beforeEach(() => {
  vi.clearAllMocks();
  permissao.podeGerenciar = false;
  mockApi.get.mockImplementation((url: string) => {
    if (url.startsWith('/admin/motoristas')) {
      return Promise.resolve({
        data: [{
          id: 'mot-1',
          usuarios: { nome: 'TESTE Motorista', email: 'teste@exemplo.com', telefone: '' },
          cpf: '000.000.000-00',
          placa_veiculo: 'TST1A11',
          percentual_comissao: 12,
          status_cadastro: 'aprovado',
          pode_finalizar_viagem: false,
        }],
      });
    }
    return Promise.resolve({ data: { ilimitado: true, limite: null, totalAtual: 1, planoAtual: null } });
  });
});

describe('Motoristas — linha clicável abre o cadastro', () => {
  test('sem permissão de gerenciar (Comercial): clicar na linha abre cadastro somente leitura', async () => {
    render(<MemoryRouter><Motoristas /></MemoryRouter>);
    const nome = await screen.findByText('TESTE Motorista');
    fireEvent.click(nome);
    expect(await screen.findByText('Cadastro: TESTE Motorista')).toBeInTheDocument();
    expect(screen.queryByText('Salvar Alterações')).toBeNull();
    expect(screen.getByDisplayValue('TESTE Motorista')).toBeDisabled();
    expect(screen.getByText('Fechar')).toBeInTheDocument();
  });

  test('com permissão de gerenciar: clicar na linha abre edição com salvar', async () => {
    permissao.podeGerenciar = true;
    render(<MemoryRouter><Motoristas /></MemoryRouter>);
    const nome = await screen.findByText('TESTE Motorista');
    fireEvent.click(nome);
    expect(await screen.findByText('Editar Cadastro: TESTE Motorista')).toBeInTheDocument();
    expect(screen.getByText('Salvar Alterações')).toBeInTheDocument();
    expect(screen.getByDisplayValue('TESTE Motorista')).not.toBeDisabled();
  });
});
