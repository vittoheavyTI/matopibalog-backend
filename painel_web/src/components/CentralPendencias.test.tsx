import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CentralPendencias } from './CentralPendencias';

vi.mock('../api', () => ({
  default: { get: vi.fn(), patch: vi.fn() },
}));

import api from '../api';

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };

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
  mockApi.get.mockResolvedValue({ data: { items: [item], state_available: true } });
  mockApi.patch.mockResolvedValue({ data: {} });
});

afterEach(() => cleanup());

describe('Central de Pendências', () => {
  test('card flutuante mostra contador e painel permite assumir e adiar com motivo', async () => {
    const onResolver = vi.fn();
    render(<CentralPendencias canManage onResolver={onResolver} />);

    const card = await screen.findByRole('button', { name: /Abrir central de pendências, 1 abertas/ });
    fireEvent.click(card);
    expect(await screen.findByText('CRLV 2026')).toBeInTheDocument();
    expect(screen.getByText(/SLA até/)).toBeInTheDocument();
    expect(screen.getByText(/Sem responsável/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Assumir' }));
    await waitFor(() => expect(mockApi.patch).toHaveBeenCalledWith(
      '/fleet/pendencias/fleet%3Adocuments_expired%3Adoc-1', { action: 'assume' },
    ));

    fireEvent.change(screen.getByLabelText(/Data e hora para CRLV 2026/), { target: { value: '2026-12-12T10:00' } });
    const adiar = screen.getByRole('button', { name: 'Adiar' });
    expect(adiar).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/aguardando retorno/), { target: { value: 'Aguardando despachante' } });
    expect(adiar).not.toBeDisabled();
    fireEvent.click(adiar);
    await waitFor(() => expect(mockApi.patch).toHaveBeenCalledWith(
      '/fleet/pendencias/fleet%3Adocuments_expired%3Adoc-1',
      { action: 'snooze', snoozed_until: '2026-12-12T10:00', reason: 'Aguardando despachante' },
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Resolver' }));
    expect(onResolver).toHaveBeenCalledWith('documents_expired');
  });

  test('sem fleet.manage só visualiza e resolve', async () => {
    render(<CentralPendencias canManage={false} onResolver={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Abrir central de pendências/ }));
    expect(await screen.findByText('CRLV 2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assumir' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolver' })).toBeInTheDocument();
  });
});
