import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CentralPendencias, paraIsoLocal } from './CentralPendencias';

vi.mock('../api', () => ({
  default: { get: vi.fn(), patch: vi.fn(), put: vi.fn() },
}));

import api from '../api';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn> };

const item = {
  key: 'fleet:documents_expired:doc-1',
  source: 'fleet',
  code: 'documents_expired',
  entity_id: 'doc-1',
  titulo: 'CRLV 2026',
  detalhe: 'ABC1D23 - CAV-01 · documento vencido',
  prioridade: 'alta',
  status: 'aberta',
  sla_due_at: new Date(Date.now() - 86400000).toISOString(),
  sla_vencido: true,
  responsible_name: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  const slaRules = {
      maintenance_open: { sla_days: 3 },
      assets_without_assignment: { sla_days: 7 },
      compositions_without_driver: { sla_days: 7 },
      maintenance_scheduled: { sla_offset_days: 0, fallback_days: 7 },
      documents_expired: { grace_days: 0 },
      documents_expiring: { window_days: 30, priority_days: 7, sla_days_before_expiry: 0 },
  };
  const slaSettings = {
    rules: slaRules,
    defaults: JSON.parse(JSON.stringify(slaRules)),
    configured: false,
    available: true,
  };
  mockApi.get.mockResolvedValue({ data: { items: [item], state_available: true, sla_settings: slaSettings } });
  mockApi.patch.mockResolvedValue({ data: {} });
  mockApi.put.mockResolvedValue({ data: { ...slaSettings, configured: true } });
});

afterEach(() => cleanup());

describe('Central de Pendências', () => {
  test('botão da barra superior mostra contador e painel permite assumir e adiar com motivo', async () => {
    const onResolver = vi.fn();
    const onAtualizar = vi.fn();
    render(<CentralPendencias canManage onResolver={onResolver} onAtualizar={onAtualizar} />);

    const card = await screen.findByRole('button', { name: /Abrir central de pendências, 1 abertas/ });
    fireEvent.click(card);
    expect(await screen.findByText('CRLV 2026')).toBeInTheDocument();
    expect(screen.getByText(/SLA até/)).toBeInTheDocument();
    expect(screen.getByText(/Sem responsável/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Assumir' }));
    await waitFor(() => expect(mockApi.patch).toHaveBeenCalledWith(
      '/fleet/pendencias/fleet%3Adocuments_expired%3Adoc-1', { action: 'assume' },
    ));
    expect(await screen.findByRole('status')).toHaveTextContent('Pendência assumida.');
    expect(onAtualizar).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(/Data e hora para CRLV 2026/), { target: { value: '2026-12-12T09:00' } });
    const adiar = screen.getByRole('button', { name: 'Adiar' });
    expect(adiar).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/aguardando retorno/), { target: { value: 'Aguardando despachante' } });
    expect(adiar).not.toBeDisabled();
    fireEvent.click(adiar);
    await waitFor(() => expect(mockApi.patch).toHaveBeenCalledWith(
      '/fleet/pendencias/fleet%3Adocuments_expired%3Adoc-1',
      { action: 'snooze', snoozed_until: paraIsoLocal('2026-12-12T09:00'), reason: 'Aguardando despachante' },
    ));

    expect(await screen.findByRole('status')).toHaveTextContent('Pendência adiada.');
    expect(onAtualizar).toHaveBeenCalledTimes(2);
    // 09:00 local nunca pode virar 09:00Z (que exibiria 06:00 em -03).
    expect(paraIsoLocal('2026-12-12T09:00')).toBe(new Date('2026-12-12T09:00').toISOString());
    expect(new Date(paraIsoLocal('2026-12-12T09:00')).getHours()).toBe(9);

    // Trava: Resolver não libera nem some com pendência real; explica e só
    // então oferece o fluxo de origem para o responsável conferir/liberar.
    fireEvent.click(screen.getByRole('button', { name: 'Resolver' }));
    expect(onResolver).not.toHaveBeenCalled();
    expect(await screen.findByText(/Ainda há pendência real no sistema/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Abrir no fluxo de origem/ }));
    expect(onResolver).toHaveBeenCalledWith('documents_expired');
  });

  test('Escape fecha o painel', async () => {
    render(<CentralPendencias canManage onResolver={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Abrir central de pendências/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  test('com pendencias.sla.manage edita e salva os prazos da empresa', async () => {
    const onAtualizar = vi.fn();
    render(<CentralPendencias canManage canConfigureSla onResolver={vi.fn()} onAtualizar={onAtualizar} />);
    fireEvent.click(await screen.findByRole('button', { name: /Abrir central de pendências/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prazos (SLA)' }));
    const campo = await screen.findByLabelText(/Manutenção aberta: Prazo após a abertura/);
    expect(campo).toHaveValue(3);
    fireEvent.change(campo, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar prazos' }));
    await waitFor(() => expect(mockApi.put).toHaveBeenCalledWith('/fleet/pendencias/sla', {
      rules: expect.objectContaining({ maintenance_open: { sla_days: 5 } }),
    }));
    expect(await screen.findByRole('status')).toHaveTextContent('Prazos (SLA) da empresa salvos.');
    expect(onAtualizar).toHaveBeenCalled();
  });

  test('sem fleet.manage só visualiza e resolve', async () => {
    render(<CentralPendencias canManage={false} onResolver={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Abrir central de pendências/ }));
    expect(await screen.findByText('CRLV 2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assumir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prazos (SLA)' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolver' })).toBeInTheDocument();
  });
});

describe('Central de Pendências — filtros do resumo', () => {
  test('avisos do topo viram botões de filtro', async () => {
    render(<CentralPendencias canManage onResolver={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Abrir central de pendências/ }));
    const chip = await screen.findByRole('button', { name: '1 com SLA vencido' });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('CRLV 2026')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '0 agendadas ou adiadas' }));
    await waitFor(() => expect(screen.queryByText('CRLV 2026')).not.toBeInTheDocument());
  });
});
