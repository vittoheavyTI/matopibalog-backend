import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Frente Q (2026-12-19): o painel pede página/busca/categoria ao servidor e
// mostra contadores/total do envelope — não filtra a lista inteira em memória.

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  avaliarErroResposta: vi.fn(() => ({ sessaoExpirada: false, rateLimited: false })),
  newClientRequestId: () => 'test-id',
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'admin1', is_super_admin: true } }),
}));

import api from '../api';
import { Usuarios } from './Usuarios';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const TODOS = Array.from({ length: 30 }, (_, i) => ({
  id: `u${i + 1}`,
  nome: `Usuário ${String(i + 1).padStart(2, '0')}`,
  email: `u${i + 1}@x.com`,
  tipo: 'admin',
  empresa_id: 'emp-1',
  status: 'ativo',
}));

// Servidor simulado: pagina/busca/contagem como o backend da Frente Q.
function servidor(url: string, config: any = {}) {
  if (url === '/painel-admin/empresas') {
    return Promise.resolve({ data: [{ id: 'emp-1', nome: 'Transportes Cerrado', tipo: 'transportadora' }] });
  }
  if (url !== '/admin/usuarios') return Promise.resolve({ data: [] });
  const params = config.params || {};
  const pagina = params.pagina || 1;
  const limite = params.limite || 25;
  const buscados = params.busca
    ? TODOS.filter((u) => u.nome.toLowerCase().includes(String(params.busca).toLowerCase()))
    : TODOS;
  const totalPaginas = Math.max(1, Math.ceil(buscados.length / limite));
  const paginaEfetiva = Math.min(pagina, totalPaginas);
  return Promise.resolve({
    data: {
      dados: buscados.slice((paginaEfetiva - 1) * limite, paginaEfetiva * limite),
      total: buscados.length,
      pagina: paginaEfetiva,
      limite,
      total_paginas: totalPaginas,
      contagem: {
        todos: buscados.length, admins: buscados.length, vinculados: 0,
        autonomos: 0, superadmins: 0, outros: 0,
      },
    },
  });
}

const chamadasUsuarios = () => mockApi.get.mock.calls.filter(([url]) => url === '/admin/usuarios');

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.get.mockImplementation(servidor);
});

describe('Usuarios — paginação no servidor (Frente Q)', () => {
  test('pede a primeira página com limite e mostra total/páginas do envelope', async () => {
    render(<MemoryRouter><Usuarios /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Usuário 01')).toBeInTheDocument());
    expect(chamadasUsuarios()[0][1].params).toMatchObject({ pagina: 1, limite: 25 });
    expect(screen.getByText(/Página 1 de 2 · 30 usuário\(s\)/)).toBeInTheDocument();
    expect(screen.queryByText('Usuário 26')).toBeNull();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
  });

  test('Próxima pede a página 2 ao servidor', async () => {
    render(<MemoryRouter><Usuarios /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Usuário 01')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await waitFor(() => expect(screen.getByText('Usuário 26')).toBeInTheDocument());
    expect(screen.getByText(/Página 2 de 2 · 30 usuário\(s\)/)).toBeInTheDocument();
    const ultima = chamadasUsuarios().at(-1);
    expect(ultima?.[1].params).toMatchObject({ pagina: 2, limite: 25 });
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
  });

  test('busca vai ao servidor (com respiro) e volta para a primeira página', async () => {
    render(<MemoryRouter><Usuarios /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Usuário 01')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Próxima' }));
    await waitFor(() => expect(screen.getByText('Usuário 26')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Pesquisar usuário'), { target: { value: 'Usuário 07' } });
    await waitFor(() => {
      const ultima = chamadasUsuarios().at(-1);
      expect(ultima?.[1].params).toMatchObject({ pagina: 1, busca: 'Usuário 07' });
    }, { timeout: 3_000 });
    await waitFor(() => expect(screen.getByText('Usuário 07')).toBeInTheDocument());
    expect(screen.queryByText(/Página \d de \d/)).toBeNull();
  });
});
