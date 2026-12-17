import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// 2026-12-14 — escopo por empresa em Relatórios/Auditoria (super-admin com
// Todas as empresas; cliente só a dele, sem seletor) e período início/fim
// validado no Histórico de Fretes.

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
const authState: { user: Record<string, unknown> | null } = { user: null };
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));
vi.mock('../components/FreteEpodOcorrencias', () => ({
  FreteEpodOcorrencias: ({ freteId }: { freteId: string }) => (
    <div>Comprovação de entrega do frete {freteId}</div>
  ),
}));

import api from '../api';
import { Relatorios } from './Relatorios';
import { AuditoriaOperadores } from './AuditoriaOperadores';
import { ResumoMotorista } from './ResumoMotorista';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const EMP_A = '11111111-1111-4111-8111-111111111111';
const EMP_B = '22222222-2222-4222-8222-222222222222';
const empresas = [
  { id: EMP_A, nome: 'Transportes Alfa', tipo: 'empresa' },
  { id: EMP_B, nome: 'Transportes Beta', tipo: 'empresa' },
];
const motorista = (id: string, nome: string, emp: string, empNome: string) => ({
  id, usuarios: { nome }, percentual_comissao: 10, paga_comissao: true,
  empresa_tipo: 'empresa', empresas: { nome: empNome, tipo: 'empresa' }, empresa_id: emp,
});

function mockPadrao() {
  mockApi.get.mockImplementation((url: string, opts?: any) => {
    if (url.startsWith('/painel-admin/empresas')) return Promise.resolve({ data: empresas });
    if (url === '/admin/motoristas') {
      const emp = opts?.params?.empresa_id;
      const todos = [motorista('m-a', 'Motorista Alfa', EMP_A, 'Transportes Alfa'), motorista('m-b', 'Motorista Beta', EMP_B, 'Transportes Beta')];
      return Promise.resolve({ data: emp ? todos.filter((m) => m.empresa_id === emp) : todos });
    }
    if (url.startsWith('/relatorios/auditoria-operadores')) {
      return Promise.resolve({ data: { eventos: [], total: 0, offset: 0, limite: 25, escopo: 'completo' } });
    }
    return Promise.resolve({ data: [] });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPadrao();
});

describe('Centro de Relatórios — escopo por empresa', () => {
  test('super-admin: seletor com Todas as empresas; escolher empresa filtra motorista e dados', async () => {
    authState.user = { uid: 's-1', nome: 'Super', is_super_admin: true };
    render(<MemoryRouter><Relatorios /></MemoryRouter>);
    const seletor = await screen.findByLabelText('Empresa');
    expect(screen.getByRole('option', { name: 'Todas as empresas' })).toBeInTheDocument();
    await waitFor(() => expect(mockApi.get.mock.calls.some(([u]) => String(u).startsWith('/fretes'))).toBe(true));
    // Todas: dados sem empresa_id.
    const fretesTodas = mockApi.get.mock.calls.filter(([u]) => String(u).startsWith('/fretes')).map(([u]) => String(u));
    expect(fretesTodas.every((u) => !u.includes('empresa_id='))).toBe(true);

    fireEvent.change(seletor, { target: { value: EMP_A } });
    await waitFor(() => {
      const chamadasMotoristas = mockApi.get.mock.calls.filter(([u]) => u === '/admin/motoristas');
      expect(chamadasMotoristas[chamadasMotoristas.length - 1][1]?.params?.empresa_id).toBe(EMP_A);
    });
    await waitFor(() => {
      const fretes = mockApi.get.mock.calls.filter(([u]) => String(u).startsWith('/fretes')).map(([u]) => String(u));
      expect(fretes[fretes.length - 1]).toContain(`empresa_id=${EMP_A}`);
    });
  });

  test('cliente: sem seletor de empresa e sem empresa_id nas chamadas', async () => {
    authState.user = { uid: 'u-1', nome: 'Admin', is_super_admin: false, empresa_nome: 'Transportes Alfa' };
    render(<MemoryRouter initialEntries={[`/relatorios?empresa=${EMP_B}`]}><Relatorios /></MemoryRouter>);
    await waitFor(() => expect(mockApi.get.mock.calls.some(([u]) => String(u).startsWith('/fretes'))).toBe(true));
    expect(screen.queryByLabelText('Empresa')).toBeNull();
    expect(screen.queryByText(/Transportes Beta/)).toBeNull();
    const urls = mockApi.get.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes('empresa_id='))).toBe(false);
    expect(urls.some((u) => u.startsWith('/painel-admin/empresas'))).toBe(false);
  });
});

describe('Auditoria de Operadores — mesmo escopo', () => {
  test('super-admin nasce em Todas as empresas e envia empresa_id=todas', async () => {
    authState.user = { uid: 's-1', nome: 'Super', is_super_admin: true };
    render(<MemoryRouter><AuditoriaOperadores /></MemoryRouter>);
    const seletor = await screen.findByLabelText('Empresa') as HTMLSelectElement;
    expect(seletor.value).toBe('todas');
    await waitFor(() => {
      const chamadas = mockApi.get.mock.calls.filter(([u]) => String(u).startsWith('/relatorios/auditoria'));
      expect(chamadas.length).toBeGreaterThan(0);
      expect(chamadas[chamadas.length - 1][1].params.empresa_id).toBe('todas');
    });
  });

  test('cliente: sem seletor e sem empresa_id', async () => {
    authState.user = { uid: 'u-1', nome: 'Admin', is_super_admin: false, empresa_nome: 'Transportes Alfa' };
    render(<MemoryRouter initialEntries={[`/relatorios/auditoria-operadores?empresa=${EMP_B}`]}><AuditoriaOperadores /></MemoryRouter>);
    await waitFor(() => expect(mockApi.get.mock.calls.some(([u]) => String(u).startsWith('/relatorios/auditoria'))).toBe(true));
    expect(screen.queryByLabelText('Empresa')).toBeNull();
    const chamadas = mockApi.get.mock.calls.filter(([u]) => String(u).startsWith('/relatorios/auditoria'));
    expect(chamadas.every(([, o]) => !o?.params?.empresa_id)).toBe(true);
  });
});

describe('Histórico de Fretes — período início/fim', () => {
  test('datas recortam a consulta; início > fim valida e limpa', async () => {
    authState.user = { uid: 'u-1', nome: 'Admin', is_super_admin: false, empresa_nome: 'Transportes Alfa' };
    render(<MemoryRouter><ResumoMotorista /></MemoryRouter>);
    const inicio = await screen.findByLabelText('Data inicial do período');
    const fim = screen.getByLabelText('Data final do período');
    await waitFor(() => expect(mockApi.get.mock.calls.some(([u]) => String(u).startsWith('/fretes'))).toBe(true));

    fireEvent.change(inicio, { target: { value: '2026-11-10' } });
    fireEvent.change(fim, { target: { value: '2026-12-05' } });
    await waitFor(() => {
      const fretes = mockApi.get.mock.calls.filter(([u]) => String(u).startsWith('/fretes')).map(([u]) => String(u));
      const ultima = decodeURIComponent(fretes[fretes.length - 1]);
      expect(ultima).toContain('data_inicio=2026-11-10');
      expect(ultima).toContain('data_fim=2026-12-05');
    });

    fireEvent.change(inicio, { target: { value: '2026-12-20' } });
    await waitFor(() => expect(screen.getByText(/data inicial é posterior à data final/)).toBeInTheDocument());
  });
});

describe('Histórico de Fretes — comprovação de entrega no detalhe', () => {
  test('abrir a viagem finalizada mostra o POD no detalhe', async () => {
    authState.user = { uid: 'u-1', nome: 'Admin', is_super_admin: false, empresa_nome: 'Transportes Alfa' };
    const hoje = new Date().toISOString();
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/admin/motoristas') {
        return Promise.resolve({ data: [motorista('m-a', 'Motorista Alfa', EMP_A, 'Transportes Alfa')] });
      }
      if (url.startsWith('/fretes?')) {
        return Promise.resolve({
          data: [{
            id: 'frete-e2e', motorista_id: 'm-a', status: 'finalizado', data: hoje,
            origem: 'Origem', destino: 'Destino', placa: 'E2E484A7',
            valor_frete: 5000, km_inicial: 100000, km_final: 100650,
            motoristas: { usuarios: { nome: 'Motorista Alfa' } },
          }],
        });
      }
      return Promise.resolve({ data: [] });
    });
    render(<MemoryRouter><ResumoMotorista /></MemoryRouter>);
    const linhaMotorista = await screen.findByTitle('Ver fretes deste motorista');
    fireEvent.click(linhaMotorista);
    const viagem = await screen.findByText('Origem → Destino');
    fireEvent.click(viagem);
    expect(await screen.findByText('Comprovação de entrega do frete frete-e2e')).toBeInTheDocument();
  });
});
