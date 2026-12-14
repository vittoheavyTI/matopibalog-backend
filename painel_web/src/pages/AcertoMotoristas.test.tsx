import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  avaliarErroResposta: vi.fn(() => ({ sessaoExpirada: false, rateLimited: false })),
  newClientRequestId: () => 'test-id',
}));
const authState: { user: any } = { user: { uid: 's1', is_super_admin: true } };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }));

import api from '../api';
import { AcertoMotoristas } from './AcertoMotoristas';

const mockApi = api as unknown as { get: any };
const ID = '123e4567-e89b-12d3-a456-426614174000';
const OUTRA = '223e4567-e89b-12d3-a456-426614174000';

beforeEach(() => {
  vi.clearAllMocks();
  authState.user = { uid: 's1', is_super_admin: true };
  mockApi.get.mockImplementation((url: string) => {
    if (url.startsWith('/painel-admin/empresas')) {
      return Promise.resolve({ data: [{ id: OUTRA, nome: 'Outra Conta' }, { id: ID, nome: 'Transportes X' }] });
    }
    if (url.startsWith('/relatorios/acerto-motoristas')) {
      return Promise.resolve({ data: { resumo: null, motoristas: [] } });
    }
    return Promise.resolve({ data: [] });
  });
});

describe('Acerto de Motoristas — deep-link ?empresa= travado (Lote 3)', () => {
  test('super-admin vindo da subpágina: seletor travado na empresa do link, API filtrada nela', async () => {
    render(<MemoryRouter initialEntries={[`/relatorios/acerto-motoristas?empresa=${ID}`]}><AcertoMotoristas /></MemoryRouter>);
    const seletor = await screen.findByLabelText(/empresa fixada pela subpágina/i);
    await waitFor(() => expect((seletor as HTMLSelectElement).value).toBe(ID));
    expect(seletor).toBeDisabled();
    expect(screen.getByRole('link', { name: /voltar à empresa/i }).getAttribute('href'))
      .toBe(`/painel-administrativo/empresas/${ID}`);
    await waitFor(() => {
      const chamada = mockApi.get.mock.calls.find((c: any[]) => String(c[0]).startsWith('/relatorios/acerto-motoristas'));
      expect(chamada?.[1]?.params?.empresa_id).toBe(ID);
    });
  });

  test('sem deep-link o seletor segue livre (primeira empresa)', async () => {
    render(<MemoryRouter initialEntries={['/relatorios/acerto-motoristas']}><AcertoMotoristas /></MemoryRouter>);
    const seletor = await screen.findByLabelText(/^empresa$/i);
    expect(seletor).not.toBeDisabled();
  });

  test('cliente ignora ?empresa= e não vê seletor de empresa', async () => {
    authState.user = { uid: 'u1', is_super_admin: false, empresa_id: OUTRA };
    render(<MemoryRouter initialEntries={[`/relatorios/acerto-motoristas?empresa=${ID}`]}><AcertoMotoristas /></MemoryRouter>);
    expect(await screen.findByText('Acerto de Motoristas')).toBeInTheDocument();
    expect(screen.queryByLabelText(/empresa fixada/i)).toBeNull();
    await waitFor(() => {
      const chamada = mockApi.get.mock.calls.find((c: any[]) => String(c[0]).startsWith('/relatorios/acerto-motoristas'));
      expect(chamada?.[1]?.params?.empresa_id).toBeUndefined();
    });
  });
});
