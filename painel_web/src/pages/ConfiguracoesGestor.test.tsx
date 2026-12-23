import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Configuracoes } from './Configuracoes';

const mockApi = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ default: mockApi }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      nome: 'TESTE Gestor da Empresa', email: 'gestor@teste.local', role: 'gestor',
      is_super_admin: false,
      effective_permissions: { 'company.settings.view': true, 'permissions.manage': true },
    },
  }),
}));

describe('Configurações como Gestor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/auth/me') return Promise.resolve({ data: { nome: 'TESTE Gestor', email: 'gestor@teste.local', telefone: null } });
      if (url === '/configuracoes/empresa') return Promise.resolve({ data: { nome: 'TESTE-PERFIS', cnpj: null, telefone: null, email: null, endereco: null, cep: null, cidade: null, estado: null, exige_aprovacao_gestor_frete: true } });
      if (url === '/configuracoes/portal-governanca') return Promise.resolve({ data: { permissoes: { empresa: true }, entitlements: {} } });
      if (url === '/configuracoes/codigo-convite') return Promise.resolve({ data: { codigo_convite: 'ABC123' } });
      return Promise.resolve({ data: {} });
    });
  });

  test('abre sem erro inesperado', async () => {
    render(<MemoryRouter initialEntries={['/configuracoes']}><Configuracoes /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Configurações' })).toBeInTheDocument();
    expect(await screen.findByDisplayValue('TESTE-PERFIS')).toBeInTheDocument();
  });
});
