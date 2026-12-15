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
  if (url.includes('/auth-monitoramento')) {
    return { data: {
      disponivel: true,
      resumo: { pendentesConfirmacao: 1, falhasLogin24h: 2, eventos24h: 3 },
      eventos: [{
        id: 'ev1', tipo: 'cadastro_pendente_confirmacao', severidade: 'alta',
        email_mascarado: 'jo***@gmail.com', client_type: 'android', status: 'aberto',
        created_at: '2026-12-15T03:00:00Z', ultima_em: '2026-12-15T03:00:00Z', ocorrencias: 1,
        detalhe: 'Cadastro de autônomo aguardando confirmação de e-mail.',
        contato: { nome: 'João Motora', email: 'joao@gmail.com', telefone: null, tipo: 'motorista' },
        empresa: { nome: 'João (Autonomo)', tipo: 'autonomo' },
      }],
    } };
  }
  if (url.includes('/incidentes/inc-1')) {
    return { data: {
      incidente: { id: 'inc-1', correlation_id: 'corr-1', alert_status: 'sem_configuracao', alert_detail: 'OBS_ALERT_EMAILS não configurado' },
      empresa: { id: 'e1', nome: 'Empresa Teste' },
      usuario: { id: 'u1', nome: 'Operador', email: 'op@teste.com' },
      ocorrencias: [{ id: 'inc-1', created_at: '2026-12-13T03:00:00Z', status_code: 500, message: 'Erro ao listar fretes' }],
      total_ocorrencias: 3, primeira_em: '2026-12-13T02:00:00Z', ultima_em: '2026-12-13T03:00:00Z',
      sugestao: 'Erro 5xx: conferir logs do backend.',
    } };
  }
  return {
    data: {
      disponivel: true,
      incidentes: [{
        id: 'inc-1', severity: 'alta', kind: 'erro_5xx', method: 'GET', path: '/fretes',
        status_code: 500, message: 'Erro ao listar fretes', status: 'aberto',
        alert_status: 'sem_configuracao', created_at: '2026-12-13T03:00:00Z',
        fingerprint: 'fp1', ocorrencias: 3, duracao_max_ms: 9000,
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
    expect(await screen.findByText(/3 ocorrências agrupadas/)).toBeTruthy();
    fireEvent.click(screen.getByText(/Erro ao listar fretes/));
    expect(await screen.findByText(/Empresa Teste/)).toBeTruthy();
    expect(await screen.findByText(/Sugestão:/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resolver grupo (3)' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(await screen.findByText(/Grupo de 3 ocorrências/)).toBeTruthy();
  });

  it('mostra acesso e validações com contato e ações de liberação', async () => {
    render(<SaudeOperacao />);
    expect(await screen.findByText('Acesso e validações')).toBeTruthy();
    expect(await screen.findByText(/Cadastro aguardando confirmação/)).toBeTruthy();
    expect(await screen.findByText(/João Motora/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reenviar confirmação/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Liberar conta' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Marcar contatado' })).toBeTruthy();
  });

  it('super-admin gera incidente de teste e vê o estado do alerta', async () => {
    render(<SaudeOperacao />);
    fireEvent.click(await screen.findByRole('button', { name: /Gerar incidente de teste/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(await screen.findByText(/Incidente de teste registrado/)).toBeTruthy();
  });
});
