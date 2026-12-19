import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DashboardEditavel, layoutPadrao, posicaoLivre, MODELOS, escalaGauge, corrigirTituloWidget, normalizarTitulosWidgets, dicaMetrica, classeNumeroContador } from './DashboardEditavel';

const { getMock, putMock, deleteMock } = vi.hoisted(() => ({
  getMock: vi.fn((url: string) => Promise.resolve({
  data: url === '/dashboard/layout'
    ? { available: true, pessoal: null, empresa: null, efetivo: null, fonte: null }
    : { escopo: 'plataforma', metricas: {
        pendencias_abertas: 8, sla_vencido: 1, vencem_7_dias: 5,
        agendadas_adiadas: 2, motoristas_em_viagem: 3,
        motoristas_bloqueados: 4, empresas_em_frete: 3,
      } },
})),
  putMock: vi.fn(() => Promise.resolve({ data: {} })),
  deleteMock: vi.fn(() => Promise.resolve({ data: {} })),
}));
vi.mock('../api', () => ({
  default: { get: getMock, put: putMock, delete: deleteMock },
}));
const permissoesMock = vi.hoisted(() => ({ can: (_k: string): boolean => true, isSuper: true as boolean }));
vi.mock('../hooks/usePermissions', () => ({
  // Identidade NOVA de `can` a cada render, de propósito: é a regressão do
  // loop fetch+render de 2026-12-15. O componente não pode depender disso.
  usePermissions: () => ({ can: (k: string) => permissoesMock.can(k), isSuper: permissoesMock.isSuper }),
}));
const authMock = vi.hoisted(() => ({
  user: { uid: 'u1', email: 'a@b.c', empresa_id: 'e1' as string | null, is_super_admin: true },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: authMock.user }),
}));

const props = {
  motoristasEmViagem: 5, motoristasBloqueados: 1, empresasEmFrete: 2,
  onAbrirPendencias: vi.fn(),
};

describe('Dashboard editável', () => {
  beforeEach(() => {
    localStorage.clear(); getMock.mockClear(); putMock.mockClear(); deleteMock.mockClear();
    permissoesMock.can = () => true; permissoesMock.isSuper = true;
    authMock.user = { uid: 'u1', email: 'a@b.c', empresa_id: 'e1', is_super_admin: true };
  });

  it('cliente não vê Meu painel nem Editar painel; analista vê os dois', async () => {
    permissoesMock.isSuper = false;
    permissoesMock.can = () => false;
    const { container, unmount } = render(<DashboardEditavel {...props} />);
    expect(screen.queryByText('Meu painel')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Editar painel/ })).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
    unmount();
    permissoesMock.can = (k: string) => k === 'tickets.view_all';
    render(<DashboardEditavel {...props} />);
    expect(await screen.findByText('Meu painel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Editar painel/ })).toBeInTheDocument();
  });

  it('corrige FRTES salvo no layout da conta (produção 2026-12-14)', () => {
    expect(corrigirTituloWidget('EMPRESAS COM FRTES ATIVOS')).toBe('EMPRESAS COM FRETES ATIVOS');
    expect(corrigirTituloWidget('Empresas com frtes ativos')).toBe('Empresas com fretes ativos');
    expect(corrigirTituloWidget('Fretes ativos')).toBe('Fretes ativos');
  });

  it('converte card salvo "Pendências do sistema" para incidentes da Saúde', () => {
    const [w] = normalizarTitulosWidgets([{
      id: 'w-saude', tipo: 'contador', metrica: 'pendencias-abertas',
      titulo: 'PENDÊNCIAS DO SISTEMA', cor: '#185428', x: 6, y: 2, w: 3, h: 3,
    }]);
    expect(w.metrica).toBe('incidentes-saude');
    expect(w.titulo).toBe('Incidentes abertos · Saúde (24 h)');
    expect(w.x).toBe(6);
  });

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

  it('layout padrão segue a opção A: barras, medidor de empresas e anel de motoristas', () => {
    const padrao = layoutPadrao();
    expect(padrao).toHaveLength(7);
    expect(padrao.find((w) => w.metrica === 'empresas-em-frete')?.tipo).toBe('medidor');
    expect(padrao.find((w) => w.metrica === 'motoristas-em-viagem')?.tipo).toBe('contador-anel');
    expect(padrao.find((w) => w.titulo === 'Chamados e SLA')?.tipo).toBe('barras');
    expect(dicaMetrica('pendencias-abertas', 0)).toBe('Nenhum chamado aguardando');
    expect(dicaMetrica('motoristas-em-viagem', 3)).toBe('Acompanhar na Torre');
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
    fireEvent.click(screen.getByRole('button', { name: /Usar modelo\/padrão/ }));
    expect(screen.getAllByTestId('dashboard-widget').length).toBe(layoutPadrao().length);
  });
});

describe('Dashboard editável — layout no backend', () => {
  beforeEach(() => {
    localStorage.clear(); getMock.mockClear(); putMock.mockClear(); deleteMock.mockClear();
    permissoesMock.can = () => true; permissoesMock.isSuper = true;
    authMock.user = { uid: 'u1', email: 'a@b.c', empresa_id: 'e1', is_super_admin: true };
  });

  it('migra o layout deste navegador para o pessoal na primeira leitura', async () => {
    const local = [{ ...layoutPadrao()[0], titulo: 'Layout antigo do navegador' }];
    localStorage.setItem('matopiba-dashboard-layout-v1:e1:u1', JSON.stringify(local));
    render(<DashboardEditavel {...props} />);
    expect(await screen.findByText('Layout antigo do navegador')).toBeInTheDocument();
    expect(await screen.findByText(/Layout pessoal salvo na sua conta/)).toBeInTheDocument();
    expect(putMock).toHaveBeenCalledWith('/dashboard/layout/pessoal', { widgets: local });
  });

  it('alternar para o modelo da empresa salva no escopo empresa', async () => {
    render(<DashboardEditavel {...props} />);
    expect(await screen.findByText(/layout padrão do sistema/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Editar painel/ }));
    fireEvent.click(screen.getByRole('button', { name: /Modelo da empresa/ }));
    expect(screen.getByText(/Editando o modelo da empresa/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Remover Chamados abertos/ }));
    await vi.waitFor(() => expect(putMock).toHaveBeenCalledWith(
      '/dashboard/layout/empresa', expect.objectContaining({ widgets: expect.any(Array) })), { timeout: 3000 });
  });
});

describe('Dashboard editável — regressões 2026-12-15', () => {
  beforeEach(() => {
    localStorage.clear(); getMock.mockClear(); putMock.mockClear(); deleteMock.mockClear();
    permissoesMock.can = () => true; permissoesMock.isSuper = true;
    authMock.user = { uid: 'u1', email: 'a@b.c', empresa_id: 'e1', is_super_admin: true };
  });

  it('não entra em loop de fetch/render: pendências buscadas uma vez, mesmo editando', async () => {
    render(<DashboardEditavel {...props} />);
    expect(await screen.findByText('Meu painel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Editar painel/ }));
    fireEvent.click(screen.getByRole('button', { name: /Concluir edição/ }));
    fireEvent.click(screen.getByRole('button', { name: /Editar painel/ }));
    const chamadasPendencias = getMock.mock.calls.filter(([url]) => url === '/dashboard/metricas-painel');
    expect(chamadasPendencias).toHaveLength(1);
  });

  it('card de motoristas/empresas navega; card de pendências abre o destino', async () => {
    const onNavegarMetrica = vi.fn();
    const onAbrirPendencias = vi.fn();
    localStorage.setItem('matopiba-dashboard-layout-v1:e1:u1', JSON.stringify([
      { id: 'w1', tipo: 'contador', metrica: 'motoristas-em-viagem', titulo: 'Motoristas em viagem', cor: '#185428', x: 0, y: 0, w: 3, h: 2 },
      { id: 'w2', tipo: 'contador', metrica: 'pendencias-abertas', titulo: 'Pendências abertas', cor: '#185428', x: 3, y: 0, w: 3, h: 2 },
    ]));
    render(<DashboardEditavel {...props} onNavegarMetrica={onNavegarMetrica} onAbrirPendencias={onAbrirPendencias} />);
    fireEvent.click(await screen.findByRole('button', { name: /Motoristas em viagem/ }));
    expect(onNavegarMetrica).toHaveBeenCalledWith('motoristas-em-viagem');
    fireEvent.click(screen.getByRole('button', { name: /Pendências abertas/ }));
    expect(onAbrirPendencias).toHaveBeenCalledWith('pendencias-abertas');
  });

  it('sem empresa vinculada não oferece Modelo da empresa (só layout pessoal)', async () => {
    authMock.user = { uid: 'u1', email: 'a@b.c', empresa_id: null, is_super_admin: true };
    render(<DashboardEditavel {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar painel/ }));
    expect(screen.queryByRole('button', { name: /Modelo da empresa/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Adicionar card/ })).toBeInTheDocument();
  });
  it('números vêm das métricas da fila/plataforma, não das props nem da frota', async () => {
    render(<DashboardEditavel {...props} />);
    // Chamados abertos=8 e empresas=3 da fonte única (props diziam 2).
    expect((await screen.findAllByText('8')).length).toBeGreaterThan(0);
    expect(getMock.mock.calls.some(([url]) => url === '/fleet/pendencias')).toBe(false);
  });

  it('número do contador em padrão proporcional, encolhendo com os dígitos', () => {
    expect(classeNumeroContador(0)).toContain('text-[2rem]');
    expect(classeNumeroContador(1234)).toContain('text-[1.75rem]');
    expect(classeNumeroContador(123456)).toContain('text-[1.375rem]');
    expect(classeNumeroContador(3, 'anel')).toContain('text-[1.625rem]');
    expect(classeNumeroContador(0)).not.toContain('text-5xl');
  });
});
