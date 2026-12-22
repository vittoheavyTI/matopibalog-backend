import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  avaliarErroResposta: vi.fn(() => ({ sessaoExpirada: false, rateLimited: false })),
  newClientRequestId: () => 'test-id',
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 's1', nome: 'Super', is_super_admin: true } }),
}));
vi.mock('./TorreControle', () => ({
  TorreControle: ({ empresaIdFixa }: any) => <div>Torre embutida da empresa {empresaIdFixa}</div>,
}));

import api from '../api';
import { PainelEmpresaDetalhe } from './PainelEmpresaDetalhe';

const mockApi = api as unknown as { get: any; post: any };
const ID = '123e4567-e89b-12d3-a456-426614174000';
const empresa = {
  id: ID, nome: 'Transportes X', tipo: 'transportadora', status: 'trial',
  cnpj: '12.345.678/0001-90', plano_id: 'p1', planos: { nome: 'Pro', preco_mensal: 499 },
  billing_status: 'pendente_assinatura', trial_ends_at: '2020-01-01', quantidade_contratada: 10,
};

function mockar() {
  mockApi.get.mockImplementation((url: string) => {
    if (url === `/painel-admin/empresas/${ID}`) return Promise.resolve({ data: empresa });
    if (url.startsWith('/admin/usuarios')) return Promise.resolve({ data: [] });
    if (url.startsWith('/admin/motoristas')) return Promise.resolve({ data: [{ id: 'm1' }, { id: 'm2' }] });
    if (url.startsWith('/relatorios/torre-controle')) return Promise.resolve({ data: { resumo: { fretes_total: 9, em_andamento: 3, finalizados: 5, criticos: 2, atencao: 1, ok: 4, informativos: 2 } } });
    if (url.startsWith('/relatorios/auditoria-operadores')) return Promise.resolve({ data: { eventos: [] } });
    return Promise.resolve({ data: [] });
  });
  mockApi.post.mockResolvedValue({ data: { ok: true } });
}

function renderDetalhe(rota = `/painel-administrativo/empresas/${ID}`) {
  return render(
    <MemoryRouter initialEntries={[rota]}>
      <Routes>
        <Route path="/painel-administrativo/empresas/:id" element={<PainelEmpresaDetalhe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => { vi.clearAllMocks(); mockar(); });

describe('Subpágina da empresa (Lote 4)', () => {
  test('métricas, gráfico, pendências clicáveis e Torre embutida filtrada', async () => {
    renderDetalhe();
    expect(await screen.findByText('Transportes X')).toBeInTheDocument();
    expect(screen.getByText(/Torre embutida da empresa/)).toBeInTheDocument();
    // pendências derivadas: sem admin, trial vencido, assinatura pendente, críticos
    expect(screen.getByText('Sem administrador')).toBeInTheDocument();
    expect(screen.getAllByText(/Trial vencido/).length).toBeGreaterThan(0);
    // gráfico clicável leva à Torre filtrada por nível + empresa travada
    const criticos = screen.getByRole('link', { name: /críticos: 2/i });
    expect(criticos.getAttribute('href')).toContain(`empresa=${ID}`);
    expect(criticos.getAttribute('href')).toContain('nivel=critico');
    // atalhos travados
    expect(screen.getByRole('link', { name: /histórico de fretes \(travado/i }).getAttribute('href'))
      .toBe(`/relatorios/resumo?empresa=${ID}`);
    expect(screen.getByRole('link', { name: /acerto de motoristas \(travado/i }).getAttribute('href'))
      .toBe(`/relatorios/acerto-motoristas?empresa=${ID}`);
    // Frota, Mesa e Configurações também travadas nesta empresa
    expect(screen.getByRole('link', { name: /frota \(travado/i }).getAttribute('href'))
      .toBe(`/frota?empresa=${ID}`);
    expect(screen.getByRole('link', { name: /mesa de frete \(travado/i }).getAttribute('href'))
      .toBe(`/mesa-frete?empresa=${ID}`);
    expect(screen.getByRole('link', { name: /configurações desta empresa/i }).getAttribute('href'))
      .toBe(`/configuracoes?empresa=${ID}`);
  });

  test('modo de trabalho é link real em outra aba e registra ao clicar (duplo clique não duplica)', async () => {
    renderDetalhe();
    const link = await screen.findByRole('link', { name: /assumir trabalho em outra aba/i });
    expect(link.getAttribute('href')).toBe(`/painel-administrativo/empresas/${ID}?empresa=${ID}&modo=trabalho`);
    expect(link.getAttribute('target')).toBe('_blank');
    fireEvent.click(link);
    fireEvent.click(link);
    await waitFor(() => expect(mockApi.post).toHaveBeenCalledTimes(1));
    expect(mockApi.post).toHaveBeenCalledWith(`/painel-admin/empresas/${ID}/modo-trabalho`);
  });

  test('abas por deep-link e ações agrupadas por risco com rótulo na Conta', async () => {
    renderDetalhe(`/painel-administrativo/empresas/${ID}?aba=conta`);
    expect(await screen.findByText('Zona de risco')).toBeInTheDocument();
    expect(screen.getByText('Ações sensíveis')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /suspender empresa/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /arquivar conta/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /excluir empresa/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /salvar dados da conta/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Financeiro' }));
    expect(await screen.findByRole('button', { name: /contratação comercial/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /gerenciar trial/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /prazo de suspensão/i })).toBeInTheDocument();
  });

  test('empresa inexistente mostra erro com voltar, não página em branco', async () => {
    mockApi.get.mockImplementation((url: string) =>
      url === `/painel-admin/empresas/${ID}`
        ? Promise.reject({ response: { status: 404 } })
        : Promise.resolve({ data: [] }));
    renderDetalhe();
    expect(await screen.findByText(/empresa não encontrada/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /voltar para empresas/i })).toBeInTheDocument();
  });
});
