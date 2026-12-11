import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PendenciasDashboardCards } from './PendenciasDashboardCards';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
const mockCan = vi.fn();
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: mockCan, canAny: () => false, isSuper: false, template: null }),
}));

import api from '../api';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const agora = Date.now();
const item = (patch: Record<string, unknown>) => ({
  key: 'k', source: 'fleet', code: 'x', entity_id: '1', titulo: 'T', detalhe: 'D',
  prioridade: 'alta', status: 'aberta', sla_due_at: new Date(agora).toISOString(), sla_vencido: false, ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockCan.mockReturnValue(true);
  mockApi.get.mockResolvedValue({
    data: {
      items: [
        item({ sla_vencido: true, sla_due_at: new Date(agora - 86400000).toISOString() }),
        item({ sla_due_at: new Date(agora + 2 * 86400000).toISOString() }),
        item({ status: 'adiada', sla_due_at: new Date(agora + 20 * 86400000).toISOString() }),
      ],
    },
  });
});

afterEach(() => cleanup());

describe('Cards de pendências do Dashboard', () => {
  test('contadores no padrão de métrica do Financeiro e clique abre a central no período', async () => {
    const onAbrir = vi.fn();
    render(<PendenciasDashboardCards onAbrir={onAbrir} />);

    const grid = screen.getByTestId('pendencias-dashboard-grid');
    expect(grid.style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(min(160px, 100%), 1fr))');
    const cards = screen.getAllByTestId('pendencias-dashboard-card');
    expect(cards).toHaveLength(4);
    for (const card of cards) {
      // Padrão único de métrica (design do Financeiro): âncora escura + cards brancos
      expect(card.className).toContain('rounded-3xl');
    }
    expect(cards[0].className).toContain('vidro-forte-matopiba');

    expect(await screen.findByRole('button', { name: /Pendências abertas: 2/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /SLA vencido: 1/ }));
    expect(onAbrir).toHaveBeenCalledWith('hoje');
    fireEvent.click(screen.getByRole('button', { name: /Agendadas ou adiadas: 1/ }));
    expect(onAbrir).toHaveBeenCalledWith('mes');
  });

  test('refreshKey recarrega os contadores após assumir/adiar na central', async () => {
    const { rerender } = render(<PendenciasDashboardCards onAbrir={vi.fn()} refreshKey={0} />);
    expect(await screen.findByRole('button', { name: /Pendências abertas: 2/ })).toBeInTheDocument();
    mockApi.get.mockResolvedValue({
      data: { items: [item({ status: 'adiada', sla_due_at: new Date(agora + 20 * 86400000).toISOString() })] },
    });
    rerender(<PendenciasDashboardCards onAbrir={vi.fn()} refreshKey={1} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Pendências abertas: 0/ })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Agendadas ou adiadas: 1/ })).toBeInTheDocument();
    expect(mockApi.get).toHaveBeenCalledTimes(2);
  });

  test('sem fleet.view não renderiza nem busca', () => {
    mockCan.mockReturnValue(false);
    render(<PendenciasDashboardCards onAbrir={vi.fn()} />);
    expect(screen.queryByTestId('pendencias-dashboard-grid')).not.toBeInTheDocument();
    expect(mockApi.get).not.toHaveBeenCalled();
  });
});
