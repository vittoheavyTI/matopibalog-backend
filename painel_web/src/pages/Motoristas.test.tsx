import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isSuper: false, template: null }),
}));

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

import api from '../api';
import { Motoristas } from './Motoristas';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const motorista = (id: string, nome: string, extra: any = {}) => ({
  id,
  cpf: '12345678900',
  placa_veiculo: 'ABC1D23',
  percentual_comissao: 12,
  paga_comissao: true,
  status_cadastro: 'aprovado',
  empresa_tipo: 'transportadora',
  usuarios: { nome, email: `${id}@teste.com`, telefone: '77999991234' },
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.get.mockImplementation((url: string) => {
    if (url === '/admin/motoristas') {
      return Promise.resolve({
        data: [
          motorista('m1', 'João da Silva', { pode_finalizar_viagem: true }),
          motorista('m2', 'Maria Souza', { paga_comissao: false, placa_veiculo: 'XYZ9K87' }),
        ],
      });
    }
    return Promise.resolve({ data: { limite: null, totalAtual: 2, planoAtual: 'Teste', ilimitado: true } });
  });
});

describe('Motoristas — busca e comissão', () => {
  test('busca filtra por nome sem acento e limpar restaura', async () => {
    render(<MemoryRouter><Motoristas /></MemoryRouter>);
    expect(await screen.findByText('João da Silva')).toBeInTheDocument();
    expect(screen.getByText('Maria Souza')).toBeInTheDocument();
    expect(screen.getByText('Não paga')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Pesquisar motorista'), { target: { value: 'joao' } });
    expect(screen.getByText('João da Silva')).toBeInTheDocument();
    expect(screen.queryByText('Maria Souza')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Pesquisar motorista'), { target: { value: 'ninguem' } });
    expect(screen.getByText(/Nenhum motorista encontrado para/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Limpar busca' })[0]);
    await waitFor(() => expect(screen.getByText('Maria Souza')).toBeInTheDocument());
  });

  test('cadastro tem chave Paga comissão no padrão switch e percentual', async () => {
    render(<MemoryRouter><Motoristas /></MemoryRouter>);
    expect(await screen.findByText('João da Silva')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Adicionar Motorista/ }));
    const chave = screen.getByRole('switch', { name: 'Paga comissão?' });
    expect(chave.getAttribute('aria-checked')).toBe('true');
    const campo = screen.getByLabelText('Comissão (%)') as HTMLInputElement;
    expect(campo.disabled).toBe(false);
    fireEvent.click(chave);
    expect(chave.getAttribute('aria-checked')).toBe('false');
    expect(campo.disabled).toBe(true);
    expect(campo.value).toBe('12'); // percentual preservado ao desligar
    fireEvent.click(chave);
    expect(chave.getAttribute('aria-checked')).toBe('true');
    expect(campo.disabled).toBe(false);
    expect(campo.value).toBe('12');

    // O seletor de baixo continua no cadastro, no mesmo padrão.
    const finalizar = screen.getByRole('switch', { name: 'Motorista pode finalizar frete pelo app' });
    expect(finalizar.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(finalizar);
    expect(finalizar.getAttribute('aria-checked')).toBe('true');
  });

  test('edição mantém os dois switches: comissão e finalizar frete pelo app', async () => {
    render(<MemoryRouter><Motoristas /></MemoryRouter>);
    expect(await screen.findByText('João da Silva')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Editar' })[0]);
    expect(screen.getByRole('switch', { name: 'Paga comissão?' }).getAttribute('aria-checked')).toBe('true');
    const finalizar = screen.getByRole('switch', { name: 'Motorista pode finalizar frete pelo app' });
    expect(finalizar.getAttribute('aria-checked')).toBe('true'); // valor persistido
    fireEvent.click(finalizar);
    expect(finalizar.getAttribute('aria-checked')).toBe('false');
  });
});
