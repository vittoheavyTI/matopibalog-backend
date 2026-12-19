import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import api from '../api';

// Regressão REG-001 — DUPLICATE_FINANCIAL_NAV_AND_ACTIVE_STATE.
//
// O produto tinha DOIS itens de navegação apontando para o mesmo pathname
// (`/minhas-faturas` e `/minhas-faturas?aba=contratacao`). O `isActive` do
// react-router compara PATHNAME, ignorando a query string — então os dois
// acendiam ao mesmo tempo e o usuário via duas seções "onde estou".
//
// Estes testes não guardam a cor: guardam a INVARIANTE de navegação
// `ONE_PRIMARY_NAV_ITEM_ACTIVE` e a decisão de produto
// `FINANCIAL_SIDEBAR_SINGLE_ENTRY`. Servem para qualquer item futuro.

vi.mock('../api', () => ({ default: { get: vi.fn(), put: vi.fn() } }));

const authState: { user: Record<string, unknown> | null } = { user: null };
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));

const contratacaoState = { pendenciaObrigatoria: false };
vi.mock('../hooks/useContratacaoStatus', () => ({
  useContratacaoStatus: () => contratacaoState,
}));

vi.mock('../hooks/usePortalGovernanca', () => ({
  usePortalGovernanca: () => ({ governanca: null, loading: false }),
}));

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const CLASSE_ATIVA = 'sidebar-link-ativo-matopiba';

/** Todos os links primários da Sidebar que estão marcados como ativos. */
function itensAtivos(): HTMLAnchorElement[] {
  return Array.from(document.querySelectorAll('a'))
    .filter((a) => a.className.includes(CLASSE_ATIVA)) as HTMLAnchorElement[];
}

function renderSidebar(rota: string) {
  return render(
    <MemoryRouter initialEntries={[rota]}>
      <Sidebar />
    </MemoryRouter>,
  );
}

function adminComFinanceiro(over: Record<string, unknown> = {}) {
  return {
    uid: 'u-1',
    nome: 'Admin',
    role: 'admin',
    is_super_admin: false,
    empresa_id: 'emp-1',
    effective_permissions: { 'finance.saas.view': true },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockApi.get.mockResolvedValue({ data: {} });
  authState.user = adminComFinanceiro();
  contratacaoState.pendenciaObrigatoria = false;
});

describe('REG-001 — um único item de navegação ativo', () => {
  test('/minhas-faturas acende exatamente 1 item', () => {
    renderSidebar('/minhas-faturas');
    expect(itensAtivos()).toHaveLength(1);
  });

  test('/minhas-faturas?aba=contratacao acende exatamente 1 item', () => {
    contratacaoState.pendenciaObrigatoria = true;
    renderSidebar('/minhas-faturas?aba=contratacao');
    // Antes da correção: 2 (Faturas / Regularização + Contratação), porque o
    // isActive do react-router compara pathname e ignora `?aba=`.
    expect(itensAtivos()).toHaveLength(1);
  });

  test('nenhuma rota do cliente acende dois itens ao mesmo tempo', () => {
    contratacaoState.pendenciaObrigatoria = true;
    authState.user = adminComFinanceiro({
      effective_permissions: {
        'finance.saas.view': true,
        'fleet.view': true,
        'campaign.view': true,
        'partner_network.view': true,
        'reports.operational.view': true,
        'reports.financial.view': true,
        'freight.view': true,
        'drivers.view': true,
        'users.view': true,
        'permissions.manage': true,
        'company.settings.view': true,
        'shipper_portal.requests.review': true,
      },
    });
    const rotas = [
      '/', '/relatorios', '/relatorios/viagens', '/relatorios/resumo',
      '/relatorios/rentabilidade', '/relatorios/acerto-motoristas',
      '/relatorios/torre-controle', '/rota', '/frota', '/campanhas-escoamento',
      '/rede-parceiros', '/solicitacoes-embarcadores', '/motoristas', '/admins',
      '/perfis-permissoes', '/minhas-faturas', '/minhas-faturas?aba=contratacao',
      '/configuracoes',
    ];
    for (const rota of rotas) {
      const { unmount } = renderSidebar(rota);
      const ativos = itensAtivos().map((a) => a.getAttribute('href'));
      expect(ativos.length, `${rota} acendeu ${ativos.length} itens: ${ativos.join(', ')}`).toBeLessThanOrEqual(1);
      unmount();
    }
  });

  test('rota sem item de menu correspondente não acende nada', () => {
    renderSidebar('/rota-que-nao-existe');
    expect(itensAtivos()).toHaveLength(0);
  });
});

describe('REG-001 — entrada financeira única na Sidebar', () => {
  test('com contratação pendente existe UM item financeiro, com badge de ação', () => {
    contratacaoState.pendenciaObrigatoria = true;
    renderSidebar('/minhas-faturas');

    const financeiros = Array.from(document.querySelectorAll('a'))
      .filter((a) => (a.getAttribute('href') || '').startsWith('/minhas-faturas'));
    expect(financeiros).toHaveLength(1);

    expect(screen.getByText('Faturas / Regularização')).toBeInTheDocument();
    expect(screen.queryByText('Contratação')).not.toBeInTheDocument();
    expect(screen.getByText('Ação necessária')).toBeInTheDocument();
  });

  test('sem contratação pendente o badge não aparece', () => {
    contratacaoState.pendenciaObrigatoria = false;
    renderSidebar('/minhas-faturas');

    expect(screen.getByText('Faturas / Regularização')).toBeInTheDocument();
    expect(screen.queryByText('Ação necessária')).not.toBeInTheDocument();
  });

  test('sem finance.saas.view não aparece item financeiro nenhum (banner global conduz)', () => {
    contratacaoState.pendenciaObrigatoria = true;
    authState.user = adminComFinanceiro({ effective_permissions: {} });
    renderSidebar('/');

    const financeiros = Array.from(document.querySelectorAll('a'))
      .filter((a) => (a.getAttribute('href') || '').startsWith('/minhas-faturas'));
    expect(financeiros).toHaveLength(0);
    expect(screen.queryByText('Contratação')).not.toBeInTheDocument();
  });

  test('super-admin não recebe item de contratação do cliente', () => {
    contratacaoState.pendenciaObrigatoria = true;
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true };
    renderSidebar('/');

    expect(screen.queryByText('Contratação')).not.toBeInTheDocument();
    expect(screen.queryByText('Faturas / Regularização')).not.toBeInTheDocument();
    expect(itensAtivos()).toHaveLength(1); // Dashboard
  });

  test('Mesa de Frete oculta do super-admin, visível com freight.create (Comercial/Gestor)', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true };
    const { unmount } = renderSidebar('/');
    expect(screen.queryByText('Mesa de Frete')).not.toBeInTheDocument();
    unmount();

    authState.user = adminComFinanceiro({ effective_permissions: { 'freight.create': true } });
    renderSidebar('/');
    expect(screen.getByRole('link', { name: /Mesa de Frete/ }).getAttribute('href')).toBe('/mesa-frete');
  });
});

describe('Sidebar glass aprovada', () => {
  test('marca, pílula ativa e recolher preservam navegação', () => {
    renderSidebar('/');
    expect(screen.getByText('Matopiba Log')).toBeInTheDocument();
    expect(screen.getByText('Operação sob controle')).toBeInTheDocument();
    const dashboard = screen.getByRole('link', { name: /Dashboard/ });
    expect(dashboard.style.borderRadius).toContain('--tema-sidebar-raio');
    expect(dashboard.className).toContain(CLASSE_ATIVA);
    // Botão Recolher do rodapé saiu: quem recolhe/fixa é o alfinete no canto.
    expect(screen.queryByText('Recolher')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recolher menu' }));
    expect(screen.getByRole('button', { name: 'Fixar menu aberto' })).toBeInTheDocument();
    expect(localStorage.getItem('matopibalog_sidebar_recolhida')).toBe('1');
    expect(screen.getByTitle('Dashboard').getAttribute('href')).toBe('/');
  });
});

describe('Sidebar submenus expansíveis', () => {
  const salvarTemaSidebar = (extra: Record<string, unknown>) => {
    localStorage.setItem('matopibalog_tema_interface', JSON.stringify({
      matopibaLogTema: 4,
      desktop: {
        nome: 'Teste', fundo: '#f6f4ef', menu: '#eef5ee', card: '#ffffff',
        texto: '#1c2b22', textoSuave: '#57503f', acento: '#1f6630',
        botao: '#185428', borda: '#ddd6c6', ...extra,
      },
    }));
  };

  test('ocultos por título: grupo ativo abre, abrir outro recolhe o anterior (único)', () => {
    authState.user = adminComFinanceiro({ effective_permissions: { 'finance.saas.view': true, 'users.view': true } });
    salvarTemaSidebar({ sidebarSubmenus: 'expansivel', sidebarSubmenuModo: 'unico' });
    renderSidebar('/');
    // Grupo da página atual (Operação/Dashboard) aberto; Cadastros oculto.
    expect(screen.getByRole('link', { name: /Dashboard/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Usuários/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir submenu Cadastros' }));
    expect(screen.getByRole('link', { name: /Usuários/ })).toBeInTheDocument();
    // Único: o anterior recolheu.
    expect(screen.queryByRole('link', { name: /Dashboard/ })).not.toBeInTheDocument();
    // Recolher manualmente também funciona.
    fireEvent.click(screen.getByRole('button', { name: 'Recolher submenu Cadastros' }));
    expect(screen.queryByRole('link', { name: /Usuários/ })).not.toBeInTheDocument();
  });

  test('múltiplo: mantém abertos até recolher manualmente', () => {
    authState.user = adminComFinanceiro({ effective_permissions: { 'finance.saas.view': true, 'users.view': true } });
    salvarTemaSidebar({ sidebarSubmenus: 'expansivel', sidebarSubmenuModo: 'multiplo' });
    renderSidebar('/');
    fireEvent.click(screen.getByRole('button', { name: 'Expandir submenu Cadastros' }));
    expect(screen.getByRole('link', { name: /Usuários/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Dashboard/ })).toBeInTheDocument();
  });

  test('sempre visíveis é o padrão (títulos sem botão)', () => {
    authState.user = adminComFinanceiro({ effective_permissions: { 'finance.saas.view': true, 'users.view': true } });
    renderSidebar('/');
    expect(screen.getByRole('link', { name: /Usuários/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submenu Cadastros/ })).not.toBeInTheDocument();
  });
});

describe('Histórico volta ao menu do super-admin; Acerto segue fora (2026-12-14)', () => {
  test('super-admin vê Histórico abaixo de Auditoria e não vê Acerto', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/');
    // Sidebar enxuta: Histórico vive no submenu Relatórios (fechado por padrão).
    fireEvent.click(screen.getByRole('button', { name: 'Expandir submenu Relatórios' }));
    const historico = screen.getByRole('link', { name: /histórico de fretes/i });
    expect(historico).toBeInTheDocument();
    expect(historico.getAttribute('href')).toBe('/relatorios/resumo');
    expect(screen.queryByRole('link', { name: /acerto de motoristas/i })).toBeNull();
    // Relatórios e Auditoria seguem no menu do super-admin, Histórico logo abaixo da Auditoria
    expect(screen.getByRole('link', { name: /^relatórios$/i })).toBeInTheDocument();
    const auditoria = screen.getByRole('link', { name: /auditoria de operadores/i });
    expect(auditoria.compareDocumentPosition(historico) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('link', { name: /empresas e autônomos/i })).toBeInTheDocument();
  });

  test('cliente com reports.financial.view continua vendo os dois', () => {
    authState.user = adminComFinanceiro({ effective_permissions: { 'reports.financial.view': true } });
    renderSidebar('/');
    expect(screen.getByRole('link', { name: /histórico de fretes/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /acerto de motoristas/i })).toBeInTheDocument();
  });
});

describe('Conversas entre Fila de tickets e Saúde da Operação (2026-12-16)', () => {
  test('super-admin vê Conversas depois da Fila e Saúde logo depois; cliente sem servico nao ve', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    const { unmount } = renderSidebar('/');
    const links = Array.from(document.querySelectorAll('a'))
      .filter((a) => !(a.getAttribute('href') || '').includes('modo=trabalho'));
    const fila = links.findIndex((a) => a.getAttribute('href') === '/tickets');
    const saude = links.findIndex((a) => a.getAttribute('href') === '/saude-operacao');
    expect(fila).toBeGreaterThanOrEqual(0);
    const conversas = links.findIndex((a) => a.getAttribute('href') === '/conversas');
    expect(conversas).toBe(fila + 1);
    expect(saude).toBe(conversas + 1);
    expect(screen.getByRole('link', { name: /saúde da operação/i })).toBeInTheDocument();
    unmount();

    authState.user = adminComFinanceiro();
    renderSidebar('/');
    expect(screen.queryByRole('link', { name: /saúde da operação/i })).toBeNull();
  });
});

describe('Integrações dentro de Configurações (2026-12-14)', () => {
  test('super-admin não vê Integrações na sidebar; Configurações segue', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/');
    expect(screen.queryByRole('link', { name: /^integrações$/i })).toBeNull();
    expect(screen.getByRole('link', { name: /^configurações$/i })).toBeInTheDocument();
  });
});

describe('Sidebar super-admin sem título Visão (2026-12-16)', () => {
  test('sem espaço/nome Visão nem item Visão Geral; Dashboard segue no topo', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/');
    expect(screen.queryByText(/^vis[aã]o$/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /submenu vis[aã]o/i })).toBeNull();
    const dashboard = screen.getByRole('link', { name: /^dashboard$/i });
    expect(screen.queryByRole('link', { name: /^vis[aã]o geral$/i })).toBeNull();
    const empresas = screen.getByRole('link', { name: /empresas e autônomos/i });
    expect(dashboard.compareDocumentPosition(empresas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Sidebar enxuta do super-admin: sem títulos de seção.
    expect(screen.queryByText(/empresas & operação/i)).toBeNull();
  });
});

describe('Perfis e Permissões somente dentro de Configurações (2026-12-17)', () => {
  test('cliente com permissions.manage não vê item nem título de seção na sidebar', () => {
    authState.user = adminComFinanceiro({
      effective_permissions: { 'company.settings.view': true, 'permissions.manage': true },
    });
    renderSidebar('/configuracoes');
    expect(screen.queryByRole('link', { name: /^perfis e permissões$/i })).toBeNull();
    expect(document.querySelectorAll('.sidebar-titulo-matopiba')).not.toContainEqual(
      expect.objectContaining({ textContent: 'Configurações' }),
    );
    expect(screen.getByRole('link', { name: /^configurações$/i })).toBeInTheDocument();
  });

  test('super-admin também não vê item nem título de seção na sidebar', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/');
    expect(screen.queryByRole('link', { name: /^perfis e permissões$/i })).toBeNull();
    expect(Array.from(document.querySelectorAll('.sidebar-titulo-matopiba')).map((e) => e.textContent)).not.toContain('Configurações');
    expect(screen.getByRole('link', { name: /^configurações$/i })).toBeInTheDocument();
  });
});

describe('Sidebar enxuta só super-admin/plataforma (2026-12-17)', () => {
  test('super-admin: famílias viram submenu fechado; diretos e Configurações seguem', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/');
    for (const nome of ['Relatórios', 'Comercial', 'Financeiro', 'Sistema']) {
      expect(screen.getByRole('button', { name: `Expandir submenu ${nome}` })).toBeInTheDocument();
    }
    // Filhos ocultos até expandir; nenhuma função removida.
    expect(screen.queryByRole('link', { name: /^planos$/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /^billing$/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /^usuários$/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir submenu Comercial' }));
    expect(screen.getByRole('link', { name: /^planos$/i }).getAttribute('href')).toBe('/painel-administrativo/planos');
    expect(screen.getByRole('link', { name: /funcionalidades e add-ons/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^contratos$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^promoções$/i })).toBeInTheDocument();
    // Diretos do dia a dia + Configurações (Perfis vive dentro dela, não na sidebar).
    for (const nome of [/^dashboard$/i, /empresas e autônomos/i, /^fila de tickets$/i, /^conversas$/i, /saúde da operação/i, /^configurações$/i]) {
      expect(screen.getByRole('link', { name: nome })).toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: /^perfis e permissões$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /submenu configurações/i })).toBeNull();
    // Sem títulos de seção no super-admin.
    expect(document.querySelectorAll('.sidebar-titulo-matopiba')).toHaveLength(0);
  });

  test('super-admin em rota de filho: submenu abre sozinho e filho acende', () => {
    authState.user = { uid: 's-1', nome: 'Super', role: 'admin', is_super_admin: true, effective_permissions: {} };
    renderSidebar('/painel-administrativo/billing');
    const pai = screen.getByRole('button', { name: 'Recolher submenu Financeiro' });
    expect(pai).toBeInTheDocument();
    // Uma seleção só (prévia aprovada): pai com fundo forte, filho só no filete.
    expect(pai.className).toContain(CLASSE_ATIVA);
    const filho = screen.getByRole('link', { name: /^billing$/i });
    expect(filho.className).toContain('sidebar-subitem-ativo-matopiba');
    expect(filho.className).not.toContain(CLASSE_ATIVA);
  });

  test('cliente inalterado: títulos de seção e itens diretos, sem submenu enxuto', () => {
    authState.user = adminComFinanceiro({
      effective_permissions: {
        'finance.saas.view': true, 'reports.financial.view': true,
        'company.settings.view': true, 'permissions.manage': true,
      },
    });
    renderSidebar('/');
    expect(screen.getByText('Operação')).toBeInTheDocument();
    expect(screen.getByText('Financeiro')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^relatórios$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /histórico de fretes/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /expandir submenu (relatórios|comercial|sistema)/i })).toBeNull();
  });
});
