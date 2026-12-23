import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import PortalLayout from './PortalLayout';

vi.mock('./PortalAuthContext', () => ({
  usePortalAuth: () => ({
    usuario: { id: '1', nome: 'TESTE Embarcador', email: 'emb@teste.local' },
    embarcador: { id: '1', nome: 'TESTE Embarcador' },
    transportadoras: [], transportadoraAtiva: null,
    selecionarTransportadora: vi.fn(), sair: vi.fn(async () => {}),
    renovarSePreciso: vi.fn(async () => {}), trocarSenha: vi.fn(async () => {}),
  }),
}));

vi.mock('./portalApi', () => ({
  default: {
    get: vi.fn(async (url: string) => (url.includes('notificacoes')
      ? { data: { notificacoes: [{ chave: 'ajustes:1', titulo: 'A transportadora pediu ajustes', mensagem: 'SOL-1', request_id: '1', em: null, acao: 'REVISAR' }], total: 1 } }
      : { data: { pendencias: [{ request_id: '1', reference_code: 'SOL-1', cargo_name: 'Soja', status_rotulo: 'Ajustes solicitados' }], total: 1 } })),
  },
  mensagemDeErro: () => 'erro',
}));

describe('PortalLayout — mesmo shell do painel', () => {
  it('sidebar com seção, ícones, barra superior com saudação, Pendências, sino e avatar', () => {
    render(
      <MemoryRouter initialEntries={['/portal/embarcador/pedidos']}>
        <Routes><Route element={<PortalLayout />}><Route path="/portal/embarcador/pedidos" element={<p>Pedidos</p>} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('Operação')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Pedidos/ }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Bom dia|Boa tarde|Boa noite/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Pendências/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Notificações/ })).toBeTruthy();
    expect(screen.getByText('TE')).toBeTruthy();
  });

  it('sino e Pendências mostram dados reais do servidor (badge + lista)', async () => {
    render(
      <MemoryRouter initialEntries={['/portal/embarcador/pedidos']}>
        <Routes><Route element={<PortalLayout />}><Route path="/portal/embarcador/pedidos" element={<p>Pedidos</p>} /></Route></Routes>
      </MemoryRouter>,
    );
    // Badge de pendências (1 aguardando ação) e sino com não lida.
    expect(await screen.findByRole('button', { name: /Notificações, 1 não lidas/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Pendências/ }));
    expect(await screen.findByText(/SOL-1 · Soja/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Notificações/ }));
    expect(await screen.findByText('A transportadora pediu ajustes')).toBeTruthy();
  });

  // P1-4 (Fase 0): abrir o sino acumula as chaves vistas — substituir a lista
  // apagava o "visto" de outra transportadora/contexto e a notificação já
  // tratada reabria como não lida ao voltar o contexto.
  it('P1-4: vistas do sino acumulam, não substituem', async () => {
    localStorage.setItem('matopibalog_portal_notif_vistas_1', JSON.stringify(['ajustes:999:v1']));
    render(
      <MemoryRouter initialEntries={['/portal/embarcador/pedidos']}>
        <Routes><Route element={<PortalLayout />}><Route path="/portal/embarcador/pedidos" element={<p>Pedidos</p>} /></Route></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Notificações, 1 não lidas/ }));
    const vistas = JSON.parse(localStorage.getItem('matopibalog_portal_notif_vistas_1') || '[]');
    expect(vistas).toContain('ajustes:999:v1');
    expect(vistas).toContain('ajustes:1');
  });
});
