import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'g-1', nome: 'Gerente Teste', email: 'gerente@empresa', is_super_admin: false, empresa_nome: 'Empresa Teste' },
  }),
}));

import api from '../api';
import { AuditoriaOperadores } from './AuditoriaOperadores';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const evento = {
  id: 'e1', created_at: '2026-12-14T13:00:00Z', actor_name: 'Ana Operadora',
  actor_role: 'operador', action: 'update', module: 'fretes',
  entity_type: 'fretes', entity_id: 'f1', method: 'PATCH', path: '/fretes/f1',
  status_code: 200, success: true, reason: 'Correção de placa', ip: '10.0.0.1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Auditoria de Operadores (Lote 2)', () => {
  test('lista registros com total real e paginação', async () => {
    mockApi.get.mockResolvedValue({
      data: { eventos: [evento], total: 60, offset: 0, limite: 25, escopo: 'operacional' },
    });
    render(<MemoryRouter><AuditoriaOperadores /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Ana Operadora')).toBeInTheDocument());
    expect(screen.getByText(/60 registro\(s\) · página 1 de 3/)).toBeInTheDocument();
    expect(screen.getByText(/módulos operacionais/)).toBeInTheDocument();
    // Chamada com offset/limite e período padrão.
    const params = mockApi.get.mock.calls[0][1].params;
    expect(params.limite).toBe(25);
    expect(params.offset).toBe(0);
    expect(params.de).toBeTruthy();
    expect(params.ate).toBeTruthy();
  });

  test('erro da API mostra retry (erro ≠ vazio)', async () => {
    mockApi.get.mockRejectedValue({ response: { data: { message: 'Permissão insuficiente para esta ação.' } } });
    render(<MemoryRouter><AuditoriaOperadores /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Permissão insuficiente para esta ação.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /tentar novamente/i })).toBeInTheDocument();
  });

  test('período invertido valida na tela e desabilita exportações', async () => {
    mockApi.get.mockResolvedValue({ data: { eventos: [], total: 0, escopo: 'completo' } });
    render(<MemoryRouter><AuditoriaOperadores /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Nenhum registro/)).toBeInTheDocument());
    const datas = document.querySelectorAll('input[type="date"]');
    fireEvent.change(datas[0], { target: { value: '2026-12-20' } });
    fireEvent.change(datas[1], { target: { value: '2026-12-10' } });
    await waitFor(() => expect(screen.getByText(/data inicial é posterior/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /gerar pdf da auditoria/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /exportar csv/i })).toBeDisabled();
  });
});
