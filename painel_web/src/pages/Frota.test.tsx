import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Frota } from './Frota';

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const mockCan = vi.fn();
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: mockCan, canAny: () => false, isSuper: false, template: null }),
}));

import api from '../api';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const overview = {
  summary: {
    assets_total: 1,
    assets_active: 1,
    assets_available: 0,
    compositions_active: 1,
    tires_installed: 1,
    tires_stock: 0,
    maintenance_open: 1,
    maintenance_scheduled: 1,
    documents_attention: 1,
    active_freight_assignments: 0,
  },
  attention: [{ code: 'maintenance_open', label: 'Manutenções abertas', count: 1 }, { code: 'maintenance_scheduled', label: 'Manutenções agendadas', count: 1 }],
  assets: [{ id: 'asset-1', asset_type: 'tractor', internal_identifier: 'CAV-01', plate: 'ABC1D23', brand: 'Volvo', model: 'FH', status: 'active' }],
  compositions: [{ id: 'comp-1', code: 'COMP-01', name: 'Bitrem graos', status: 'active', vehicle_composition_members: [{ id: 'm1', asset_id: 'asset-1', member_role: 'primary_power' }] }],
  tires: [{ id: 'tire-1', fire_number: 'PN-001', brand: 'Michelin', model: 'X', size: '295', status: 'installed', current_asset_id: 'asset-1' }],
  maintenance: [{ id: 'mnt-1', asset_id: 'asset-1', maintenance_type: 'preventive', category: 'oil', status: 'open', supplier: 'Oficina Central', work_order: 'OS-1', notes: 'Troca programada', created_at: '2026-12-11T10:00:00Z' }, { id: 'mnt-2', asset_id: 'asset-1', maintenance_type: 'preventive', category: 'brake', status: 'scheduled', supplier: 'Oficina Central', work_order: 'OS-2', scheduled_at: '2026-12-20T10:00:00Z' }],
  documents: [{ id: 'doc-1', asset_id: 'asset-1', document_type: 'CRLV', storage_path: 'https://example.test/doc.pdf', status: 'active', expires_at: '2026-09-01' }],
  driver_assignments: [{ id: 'drv-1', driver_id: 'driver-1', composition_id: 'comp-1' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCan.mockImplementation((key: string) => ['fleet.manage', 'fleet.delete'].includes(key));
  mockApi.get.mockImplementation((url: string) => {
    if (url === '/fleet/overview') return Promise.resolve({ data: overview });
    if (url === '/admin/motoristas') return Promise.resolve({ data: [{ id: 'driver-1', usuarios: { nome: 'Ana Motorista' } }] });
    if (url === '/fleet/audit') return Promise.resolve({ data: { events: [{ id: 'e1', entity: 'Ativo', label: 'CAV-01', action: 'Criado/registrado', occurred_at: '2026-12-11T10:00:00Z', actor_name: 'Ana Motorista' }] } });
    return Promise.resolve({ data: [] });
  });
});

afterEach(() => {
  cleanup();
});

describe('Frota operacional', () => {
  test('renderiza resumo, pendencias, composicoes, ativos, pneus e manutencoes', async () => {
    render(<Frota />);

    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/fleet/overview', expect.any(Object)));

    expect(screen.getByRole('heading', { name: 'Frota' })).toBeInTheDocument();
    expect(screen.getByText('Ativos operando')).toBeInTheDocument();
    // Números alinhados por geometria fixa, não só por classes utilitárias:
    // todos os 8 cards têm a mesma linha de título, slot de ícone e rodapé.
    // Grade adaptativa: largura mínima por card independe de sidebar/tela,
    // para o título nunca quebrar além de duas linhas.
    const grid = screen.getByTestId('fleet-summary-grid');
    expect(grid.style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(min(160px, 100%), 1fr))');
    const cards = screen.getAllByTestId('fleet-summary-card');
    expect(cards).toHaveLength(8);
    for (const card of cards) {
      expect(card.style.display).toBe('grid');
      expect(card.style.gridTemplateRows).toBe('36px 1fr');
      expect(card.style.height).toBe('100%');
      expect(card.style.minHeight).toBe('104px');
      const header = card.firstElementChild as HTMLElement;
      expect(header.style.height).toBe('36px');
      const slot = header.querySelector('[data-testid="fleet-summary-icon-slot"]') as HTMLElement;
      expect(slot.style.width).toBe('20px');
      expect(slot.style.height).toBe('20px');
      expect(slot.style.flexBasis).toBe('20px');
      const icon = slot.querySelector('svg');
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute('width')).toBe('18');
      expect(icon?.getAttribute('height')).toBe('18');
      const title = header.lastElementChild as HTMLElement;
      expect(title.style.minHeight).toBe('32px');
      expect(title.style.lineHeight).toBe('16px');
      const value = card.lastElementChild as HTMLElement;
      expect(value.style.alignSelf).toBe('end');
      expect(value.style.lineHeight).toBe('32px');
    }
    expect(screen.getAllByText('Manutenções abertas').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Manutenções agendadas').length).toBeGreaterThan(0);
    expect(screen.getByText(/OS: OS-1/)).toBeInTheDocument();
    expect(screen.getByText(/Agendada para/)).toBeInTheDocument();
    expect(screen.getAllByText('Ana Motorista').length).toBeGreaterThan(1);
    expect(screen.getByText('Histórico e auditoria')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Baixar relatório da frota/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Arquivar/ })).toBeInTheDocument();
    expect(screen.getByText('COMP-01')).toBeInTheDocument();
    expect(screen.getAllByText(/ABC1D23 - CAV-01/).length).toBeGreaterThan(0);
    expect(screen.getByText('PN-001')).toBeInTheDocument();
    expect(screen.getByText('Troca programada')).toBeInTheDocument();
    expect(screen.getByText('Cadastrar ativo')).toBeInTheDocument();
  });

  test('mostra empty state e oculta acoes de escrita sem fleet.manage', async () => {
    mockCan.mockReturnValue(false);
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/fleet/overview') return Promise.resolve({ data: undefined });
      return Promise.resolve({ data: [] });
    });

    render(<Frota />);

    expect(await screen.findByText('Cadastre o primeiro ativo', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Depois monte uma composição para transformar a base da Fleet Foundation em operação diária.')).toBeInTheDocument();
    expect(screen.queryByText('Cadastrar ativo')).not.toBeInTheDocument();
  });
  test('botao Comecar pela frota rola ate o cadastro e foca o identificador', async () => {
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/fleet/overview') return Promise.resolve({ data: undefined });
      return Promise.resolve({ data: [] });
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(<Frota />);
    const botao = await screen.findByRole('button', { name: /Começar pela frota/ });
    fireEvent.click(botao);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(screen.getByPlaceholderText('Identificador interno')).toHaveFocus();
  });

  test('erro no overview nao mostra empty state', async () => {
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/fleet/overview') return Promise.reject(new Error('Erro ao processar frota.'));
      return Promise.resolve({ data: [] });
    });
    render(<Frota />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Cadastre o primeiro ativo')).not.toBeInTheDocument();
  });

  test('detalhe da composicao permite adicionar membro e remover so com permissao elevada', async () => {
    const apiMock = api as unknown as { post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/fleet/overview') return Promise.resolve({ data: overview });
      if (url === '/admin/motoristas') return Promise.resolve({ data: [{ id: 'driver-1', usuarios: { nome: 'Ana Motorista' } }] });
      if (url === '/fleet/compositions/comp-1') return Promise.resolve({ data: { composition: overview.compositions[0], members: [{ id: 'm1', asset_id: 'asset-1', member_role: 'primary_power' }], driver_assignments: [], freight_assignments: [] } });
      return Promise.resolve({ data: { events: [] } });
    });
    apiMock.post.mockResolvedValue({ data: {} });
    render(<Frota />);
    const detalhar = await screen.findAllByRole('button', { name: /Detalhar/ });
    fireEvent.click(detalhar[0]);
    expect(await screen.findByLabelText('Buscar ativo para adicionar à composição')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Remover membro/ })).toBeInTheDocument();
  });

  test('pendencias sao clicaveis, listam itens e resolvem manutencao e documento', async () => {
    const apiMock = api as unknown as { patch: ReturnType<typeof vi.fn> };
    apiMock.patch.mockResolvedValue({ data: {} });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const dados = {
      ...overview,
      attention: [
        { code: 'assets_without_assignment', label: 'Ativos sem composição ou motorista', count: 1 },
        { code: 'maintenance_open', label: 'Manutenções abertas', count: 1 },
        { code: 'documents_expired', label: 'Documentos vencidos', count: 1 },
      ],
      compositions: [],
      driver_assignments: [],
      documents: [{ id: 'doc-1', asset_id: 'asset-1', document_type: 'CRLV', nome_documento: 'CRLV 2026', storage_path: 'x', status: 'active', expires_at: '2020-01-01' }],
    };
    mockApi.get.mockImplementation((url: string) => {
      if (url === '/fleet/overview') return Promise.resolve({ data: dados });
      if (url === '/admin/motoristas') return Promise.resolve({ data: [{ id: 'driver-1', usuarios: { nome: 'Ana Motorista' } }] });
      return Promise.resolve({ data: { events: [] } });
    });
    Element.prototype.scrollIntoView = vi.fn();
    render(<Frota />);

    const cardManutencao = await screen.findByRole('button', { name: /Manutenções abertas/ });
    expect(cardManutencao).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(cardManutencao);
    expect(cardManutencao).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(/Óleo · OS OS-1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Concluir' }));
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledWith('/fleet/maintenance/mnt-1', { status: 'completed' }, expect.anything()));

    fireEvent.click(screen.getByRole('button', { name: /Documentos vencidos/ }));
    expect(await screen.findByText('CRLV 2026')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Substituir documento' }));
    expect(await screen.findByDisplayValue('CRLV')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ativos sem composição ou motorista/ }));
    // 'Montar composição'/'Atribuir motorista' também são abas do formulário: a ação da pendência vem antes das abas no DOM.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Montar composição' })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Atribuir motorista' })[0]);
    await waitFor(() => expect((screen.getByRole('option', { name: 'Ativo isolado' }) as HTMLOptionElement).selected).toBe(true));
  });
  test('documento fica dentro de cadastrar ativo, outro e digitavel e motorista tem busca', async () => {
    render(<Frota />);
    expect(await screen.findByText('Documentos do ativo (opcional)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adicionar documento' })).not.toBeInTheDocument();
    // Um só bloco de documentos: sem duplicar campos nem botão de enviar.
    expect(screen.getAllByPlaceholderText('Tipo de documento')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Enviar documento/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Documento para ativo já cadastrado' }));
    expect(await screen.findByRole('button', { name: /Enviar documento/ })).toBeInTheDocument();
    expect(screen.getAllByPlaceholderText('Tipo de documento')).toHaveLength(1);
    expect(screen.queryByPlaceholderText('Identificador interno')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Novo ativo' }));
    fireEvent.click(screen.getByRole('button', { name: /Atribuir motorista/ }));
    const busca = await screen.findByLabelText('Buscar motorista');
    fireEvent.focus(busca); fireEvent.change(busca, { target: { value: 'Ana' } });
    expect(await screen.findByRole('button', { name: 'Ana Motorista' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Registrar manutenção/ }));
    expect(await screen.findByLabelText('Parte ou peça da manutenção')).toBeInTheDocument();
  });

});
