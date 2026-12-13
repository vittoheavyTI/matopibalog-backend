import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SaudeOperacao } from './SaudeOperacao';

const getMock = vi.fn(async (url: string) => {
  if (url.endsWith('/resumo')) {
    return {
      data: {
        disponivel: true,
        escopo: 'plataforma',
        servicos: [
          { chave: 'api', rotulo: 'API', status: 'ok', detalhe: 'Respondendo' },
          { chave: 'alerta_email', rotulo: 'Alerta por e-mail', status: 'atencao', detalhe: 'Não configurado' },
        ],
        ultimas24h: { total: 1, abertos: 1, porSeveridade: { critica: 0, alta: 1, media: 0 }, alertasEnviados: 0 },
      },
    };
  }
  return {
    data: {
      disponivel: true,
      incidentes: [{
        id: 'inc-1', severity: 'alta', kind: 'erro_5xx', method: 'GET', path: '/fretes',
        status_code: 500, message: 'Erro ao listar fretes', status: 'aberto',
        alert_status: 'sem_configuracao', created_at: '2026-12-13T03:00:00Z',
      }],
    },
  };
});
const patchMock = vi.fn(async () => ({ data: { incidente: { id: 'inc-1', status: 'resolvido' } } }));
const postMock = vi.fn(async () => ({ data: { registrado: true, alert_status: 'sem_configuracao', alert_detail: 'OBS_ALERT_EMAILS não configurado' } }));

vi.mock('../api', () => ({
  default: {
    get: (...args: any[]) => getMock(...(args as [string])),
    patch: (...args: any[]) => patchMock(...(args as [])),
    post: (...args: any[]) => postMock(...(args as [])),
  },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { is_super_admin: true } }),
}));

describe('Saúde da Operação', () => {
  it('mostra semáforo, incidente e resolve pelo botão', async () => {
    render(<SaudeOperacao />);
    expect(await screen.findByText('Saúde da Operação')).toBeTruthy();
    expect(await screen.findByText('Alerta por e-mail')).toBeTruthy();
    expect(await screen.findByText(/Erro ao listar fretes/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar resolvido' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(await screen.findByText('Incidente marcado como resolvido.')).toBeTruthy();
  });

  it('super-admin gera incidente de teste e vê o estado do alerta', async () => {
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Gerar incidente de teste/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(await screen.findByText(/Incidente de teste registrado/)).toBeTruthy();
  });
});
