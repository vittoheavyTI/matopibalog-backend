import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DashboardEditavel, layoutPadrao, posicaoLivre, MODELOS, escalaGauge } from './DashboardEditavel';

vi.mock('../api', () => ({
  default: {
    get: vi.fn(() => Promise.resolve({
      data: { items: [
        { status: 'aberta', sla_vencido: true, sla_due_at: new Date().toISOString() },
        { status: 'agendada', sla_vencido: false },
      ] },
    })),
  },
}));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true, isSuper: true }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'a@b.c', empresa_id: 'e1', is_super_admin: true } }),
}));

const props = {
  motoristasEmViagem: 5, motoristasBloqueados: 1, empresasEmFrete: 2,
  onAbrirPendencias: vi.fn(),
};

describe('Dashboard editável', () => {
  beforeEach(() => localStorage.clear());

  it('modelos incluem relógios, gráficos, medidor e contadores', () => {
    const tipos = MODELOS.map((m) => m.tipo);
    expect(tipos).toContain('relogio-analogico');
    expect(tipos).toContain('barras');
    expect(tipos).toContain('donut');
    expect(tipos).toContain('medidor');
    expect(tipos).toContain('contador-cor');
    expect(tipos).toContain('contador-gradiente');
    expect(tipos).toContain('contador-anel');
    expect(tipos).toContain('barras-horizontais');
    expect(tipos).toContain('area');
    expect(tipos).toContain('contador-relogio');
    expect(tipos).toContain('velocimetro');
    expect(escalaGauge(3)).toBe(10);
    expect(escalaGauge(37)).toBe(50);
    expect(escalaGauge(120)).toBe(200);
    // Toda opção pertence a uma categoria do seletor de tipo.
    expect(MODELOS.every((m) => m.categoria)).toBe(true);
  });

  it('posição livre não colide com o layout padrão', () => {
    const padrao = layoutPadrao();
    const pos = posicaoLivre(padrao, 3, 2);
    const cand = { x: pos.x, y: pos.y, w: 3, h: 2 };
    for (const w of padrao) {
      const colide = cand.x < w.x + w.w && cand.x + cand.w > w.x && cand.y < w.y + w.h && cand.y + cand.h > w.y;
      expect(colide).toBe(false);
    }
  });

  it('renderiza widgets padrão e abre a biblioteca para adicionar', async () => {
    render(<DashboardEditavel {...props} />);
    expect(await screen.findByText('Meu painel')).toBeInTheDocument();
    expect(screen.getAllByTestId('dashboard-widget').length).toBe(layoutPadrao().length);
    fireEvent.click(screen.getByRole('button', { name: /Editar painel/ }));
    fireEvent.click(screen.getByRole('button', { name: /Adicionar card/ }));
    expect(screen.getByRole('dialog', { name: /Biblioteca de cards/ })).toBeInTheDocument();
    // Seletor de tipo primeiro; só então aparecem as opções daquele tipo,
    // cada uma com a prévia visual pronta do card.
    expect(screen.queryByRole('radio', { name: /Relógio digital/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Tipo de card/), { target: { value: 'relogios' } });
    fireEvent.click(screen.getByRole('radio', { name: /Relógio digital/ }));
    fireEvent.change(screen.getByLabelText(/Título do card/), { target: { value: 'Hora da operação' } });
    fireEvent.click(screen.getByRole('button', { name: /Aplicar no painel/ }));
    expect(screen.getByText('Hora da operação')).toBeInTheDocument();
    expect(screen.getAllByTestId('dashboard-widget').length).toBe(layoutPadrao().length + 1);
    const salvo = JSON.parse(localStorage.getItem('matopiba-dashboard-layout-v1:e1:u1') || '[]');
    expect(salvo.some((w: any) => w.titulo === 'Hora da operação')).toBe(true);
  });

  it('remover e restaurar padrão funcionam', async () => {
    render(<DashboardEditavel {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar painel/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Remover/ })[0]);
    expect(screen.getAllByTestId('dashboard-widget').length).toBe(layoutPadrao().length - 1);
    fireEvent.click(screen.getByRole('button', { name: /Restaurar padrão/ }));
    expect(screen.getAllByTestId('dashboard-widget').length).toBe(layoutPadrao().length);
  });
});
