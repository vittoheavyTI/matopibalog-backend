import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import PortalLayout from './PortalLayout';

vi.mock('./PortalAuthContext', () => ({
  usePortalAuth: () => ({
    usuario: { id: '1', nome: 'TESTE Embarcador', email: 'emb@teste.local' },
    embarcador: { id: '1', nome: 'TESTE Embarcador' },
    transportadoras: [], transportadoraAtiva: null,
    selecionarTransportadora: vi.fn(), sair: vi.fn(),
  }),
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
    expect(screen.getByRole('link', { name: /Pendências/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Pedidos e pendências' })).toBeTruthy();
    expect(screen.getByText('TE')).toBeTruthy();
    // Itens com o mesmo contorno/relevo do painel: classes da sidebar,
    // ativo com filete dourado e raio do tema.
    const pedidos = screen.getAllByRole('link', { name: /Pedidos/ }).find((a) => a.className.includes('sidebar-link-matopiba'));
    expect(pedidos?.className).toContain('sidebar-link-ativo-matopiba');
    expect((pedidos as HTMLElement).style.borderRadius).toContain('--tema-sidebar-raio');
    const inicio = screen.getByRole('link', { name: /Início/ });
    expect(inicio.className).toContain('sidebar-link-matopiba');
    expect(inicio.className).not.toContain('sidebar-link-ativo-matopiba');
  });
});
