import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MesaFrete } from './MesaFrete';

vi.mock('../api', () => ({
  default: {
    post: vi.fn(),
    // ChamadaMotoristas e MesaFreteGerencial listam ao montar.
    get: vi.fn().mockResolvedValue({ data: { itens: [], resumo: null } }),
  },
  newClientRequestId: () => 'req-teste',
}));

// Permissões efetivas do perfil simulado (mesmas chaves dos templates).
const permissoes = vi.hoisted(() => ({ atuais: new Set<string>(), superAdmin: false }));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({
    can: (key: string) => permissoes.superAdmin || permissoes.atuais.has(key),
    canAny: (...keys: string[]) =>
      permissoes.superAdmin || keys.some((k) => permissoes.atuais.has(k)),
    isSuper: permissoes.superAdmin,
    template: null,
  }),
}));

const renderMesa = (rota = '/mesa-frete') =>
  render(<MemoryRouter initialEntries={[rota]}><MesaFrete /></MemoryRouter>);

describe('MesaFrete', () => {
  beforeEach(() => {
    permissoes.atuais = new Set(['freight.create']);
    permissoes.superAdmin = false;
  });

  it('rota inteligente como etapa e lançamento inline na Mesa (sem ir a Relatórios)', () => {
    renderMesa();
    expect(screen.getByRole('heading', { name: 'Mesa de Frete' })).toBeTruthy();
    expect(screen.getByText(/1\. Estimar rota e custos/)).toBeTruthy();
    expect(screen.getByLabelText('Origem')).toBeVisible();
    expect(screen.getByRole('button', { name: /Lançar frete na Mesa/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Lançar frete/ })).toBeNull();
  });

  it('comercial/operador: só Comercial e Operação, sem empilhar gerencial', () => {
    permissoes.atuais = new Set([
      'freight.create', 'reports.operational.view', 'shipper_portal.requests.review',
    ]);
    renderMesa();
    expect(screen.getByRole('tab', { name: /Comercial\/Analista/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Operação\/Torre/ })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Gestor/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Financeiro\/Fiscal/ })).toBeNull();
    expect(screen.queryByText('Comando da operação')).toBeNull();
    // Chamada existe, mas na etapa da Operação (oculta até trocar de aba).
    expect(screen.getByLabelText('Origem')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: /Operação\/Torre/ }));
    expect(screen.getByLabelText('Origem')).not.toBeVisible();
    expect(screen.getByRole('link', { name: /Acompanhar na Torre de Controle/ })).toBeVisible();
  });

  it('gestor (launch.approve): ganha a etapa Aprovar e comandar', () => {
    permissoes.atuais = new Set([
      'freight.create', 'launch.approve', 'reports.operational.view',
    ]);
    renderMesa('/mesa-frete?etapa=gestor');
    expect(screen.getByRole('tab', { name: /Gestor/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Comando da operação')).toBeVisible();
    expect(screen.getByLabelText('Origem')).not.toBeVisible();
  });

  it('financeiro/fiscal: etapa de fechamento com atalhos por permissão', () => {
    permissoes.atuais = new Set([
      'freight.create', 'finance.tax.view', 'reports.financial.view',
    ]);
    renderMesa('/mesa-frete?etapa=financeiro');
    expect(screen.getByRole('link', { name: /Fiscal operacional/ }).getAttribute('href'))
      .toBe('/financeiro/fiscal');
    expect(screen.getByRole('link', { name: /Acerto de Motoristas/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /Histórico de Fretes/ })).toBeVisible();
  });

  it('etapa sem permissão na URL cai na etapa Comercial', () => {
    renderMesa('/mesa-frete?etapa=gestor');
    expect(screen.getByRole('tab', { name: /Comercial\/Analista/ }).getAttribute('aria-selected'))
      .toBe('true');
    expect(screen.getByLabelText('Origem')).toBeVisible();
  });
});
