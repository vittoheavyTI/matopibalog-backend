import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';
import { Sidebar } from './Sidebar';
import api from '../api';

// MATRIZ NAVEGAÇÃO × PERMISSÃO × ROTA.
//
// REG-001 passou por CI verde porque ninguém exercitava a navegação como um
// CONTRATO. Estes testes tratam menu e rotas como duas metades da mesma coisa e
// falham quando elas divergem — que é a classe inteira do achado, não o caso dele.
//
// O backend continua sendo a autoridade real de permissão; nada aqui afrouxa
// autorização. O que se prova é COERÊNCIA: o que o menu oferece, a rota aceita; o
// que o menu esconde por permissão, a rota não entrega por URL.

vi.mock('../api', () => ({ default: { get: vi.fn(), put: vi.fn() } }));

const authState: { user: Record<string, unknown> | null } = { user: null };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }));
vi.mock('../hooks/useContratacaoStatus', () => ({
  useContratacaoStatus: () => ({ pendenciaObrigatoria: false }),
}));
vi.mock('../hooks/usePortalGovernanca', () => ({
  usePortalGovernanca: () => ({ governanca: null, loading: false }),
}));

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const APP_TSX = fs.readFileSync(
  path.resolve(__dirname, '..', 'App.tsx'),
  'utf8',
);

/** Rotas absolutas declaradas em App.tsx, com a permissão que as guarda (se houver). */
function rotasDeclaradas(): Map<string, string[] | null> {
  const rotas = new Map<string, string[] | null>();
  let prefixo = '';
  for (const linha of APP_TSX.split(/\r?\n/)) {
    const aninhada = linha.match(/<Route path="([^"]+)">\s*$/);
    if (aninhada) { prefixo = '/' + aninhada[1].replace(/^\//, ''); continue; }
    if (/^\s*<\/Route>/.test(linha)) { prefixo = ''; continue; }
    const m = linha.match(/path="([^"]+)"/);
    if (!m) continue;
    const bruto = m[1];
    if (bruto === '*' || bruto === 'index') continue;
    const absoluta = (bruto.startsWith('/') ? bruto : `${prefixo}/${bruto}`).replace(/\/+/g, '/');
    const guarda = linha.match(/PermissionRoute permission="([^"]+)"/);
    const guardaAny = linha.match(/PermissionRoute permissions=\{\[([^\]]+)\]\}/);
    const chaves = guarda ? [guarda[1]]
      : guardaAny ? Array.from(guardaAny[1].matchAll(/'([^']+)'/g)).map((m) => m[1])
      : null;
    rotas.set(absoluta, chaves);
  }
  return rotas;
}

function renderSidebar(rota = '/') {
  return render(
    <MemoryRouter initialEntries={[rota]}>
      <Sidebar />
    </MemoryRouter>,
  );
}

function destinosVisiveis(): string[] {
  // O link ↗ de modo de trabalho (Lote 7) é o MESMO destino do item, só em
  // outra aba sem sidebar — não é item de menu duplicado (REG-001).
  return Array.from(document.querySelectorAll('a'))
    .map((a) => a.getAttribute('href') || '')
    .filter(Boolean)
    .filter((href) => !href.includes('modo=trabalho'));
}

/** Sidebar enxuta do super-admin (2026-12-17): famílias vivem em submenu
 * fechado. A matriz continua valendo para TODOS os destinos: expande um
 * submenu por vez (modo único recolhe o anterior) e une os destinos. */
function destinosSuperExpandindo(): string[] {
  const todos = new Set(destinosVisiveis());
  for (const nome of ['Relatórios', 'Comercial', 'Financeiro', 'Sistema']) {
    const botao = screen.queryByRole('button', { name: `Expandir submenu ${nome}` });
    if (botao) {
      fireEvent.click(botao);
      for (const d of destinosVisiveis()) todos.add(d);
    }
  }
  return [...todos];
}

// Personas por PERMISSÃO EFETIVA (a autoridade V9), não por `role` legado.
const PERSONAS: Record<string, Record<string, boolean>> = {
  Administrador: {
    'fleet.view': true, 'campaign.view': true, 'partner_network.view': true,
    'reports.operational.view': true, 'reports.financial.view': true, 'freight.view': true,
    'drivers.view': true, 'users.view': true, 'permissions.manage': true,
    'company.settings.view': true, 'finance.saas.view': true,
    'shipper_portal.requests.review': true, 'estrutura_operacional.gerenciar': true,
  },
  'Gerente de Frota': {
    'fleet.view': true, 'campaign.view': true, 'freight.view': true,
    'reports.operational.view': true, 'drivers.view': true, 'audit.view': true,
  },
  Operador: { 'freight.view': true, 'drivers.view': true },
  Financeiro: { 'finance.saas.view': true, 'reports.financial.view': true, 'drivers.view': true },
  Motorista: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockApi.get.mockResolvedValue({ data: {} });
  authState.user = null;
});

describe('coerência menu × rota', () => {
  test('todo item de menu do cliente aponta para uma rota declarada', () => {
    const rotas = rotasDeclaradas();
    authState.user = {
      uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1',
      effective_permissions: PERSONAS.Administrador,
    };
    renderSidebar();
    for (const destino of destinosVisiveis()) {
      const pathname = destino.split('?')[0];
      expect(rotas.has(pathname) || pathname === '/', `menu aponta para rota inexistente: ${pathname}`).toBe(true);
    }
  });

  test('todo item de menu do super-admin aponta para uma rota declarada', () => {
    const rotas = rotasDeclaradas();
    authState.user = { uid: 's-1', role: 'admin', is_super_admin: true };
    renderSidebar();
    for (const destino of destinosSuperExpandindo()) {
      const pathname = destino.split('?')[0];
      expect(rotas.has(pathname) || pathname === '/', `menu super aponta para rota inexistente: ${pathname}`).toBe(true);
    }
  });

  test('nenhum destino de menu se repete (nem por pathname)', () => {
    for (const [nome, permissoes] of Object.entries(PERSONAS)) {
      authState.user = {
        uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1',
        effective_permissions: permissoes,
      };
      const { unmount } = renderSidebar();
      const pathnames = destinosVisiveis().map((d) => d.split('?')[0]);
      const repetidos = pathnames.filter((p, i) => pathnames.indexOf(p) !== i);
      expect(repetidos, `${nome} tem destino repetido: ${repetidos.join(', ')}`).toHaveLength(0);
      unmount();
    }
  });
});

describe('coerência permissão × visibilidade', () => {
  test('item visível para uma persona nunca é guardado por permissão que ela não tem', () => {
    const rotas = rotasDeclaradas();
    for (const [nome, permissoes] of Object.entries(PERSONAS)) {
      authState.user = {
        uid: 'u-1', role: 'operador', is_super_admin: false, empresa_id: 'e-1',
        effective_permissions: permissoes,
      };
      const { unmount } = renderSidebar();
      for (const destino of destinosVisiveis()) {
        const guarda = rotas.get(destino.split('?')[0]);
        if (!guarda) continue;
        expect(
          guarda.some((chave) => permissoes[chave] === true),
          `${nome}: menu mostra ${destino}, mas a rota exige "${guarda.join(' ou ')}" — item visível que sempre daria acesso restrito`,
        ).toBe(true);
      }
      unmount();
    }
  });

  test('persona sem permissão nenhuma não vê áreas privilegiadas', () => {
    authState.user = {
      uid: 'u-1', role: 'motorista', is_super_admin: false, empresa_id: 'e-1',
      effective_permissions: PERSONAS.Motorista,
    };
    renderSidebar();
    const destinos = destinosVisiveis();
    for (const proibido of [
      '/perfis-permissoes', '/admins', '/frota', '/rede-parceiros',
      '/minhas-faturas', '/relatorios/rentabilidade', '/relatorios/acerto-motoristas',
      '/solicitacoes-embarcadores', '/campanhas-escoamento', '/relatorios/torre-controle',
      '/relatorios/auditoria-operadores',
    ]) {
      expect(destinos, `motorista não deveria ver ${proibido}`).not.toContain(proibido);
    }
  });

  test('super-admin não recebe o menu do cliente e vice-versa', () => {
    authState.user = { uid: 's-1', role: 'admin', is_super_admin: true };
    const { unmount } = renderSidebar();
    const destinosSuper = destinosSuperExpandindo();
    expect(destinosSuper).not.toContain('/minhas-faturas');
    expect(destinosSuper.some((d) => d.startsWith('/painel-administrativo/'))).toBe(true);
    unmount();

    authState.user = {
      uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1',
      effective_permissions: PERSONAS.Administrador,
    };
    renderSidebar();
    const destinosCliente = destinosVisiveis();
    expect(destinosCliente.some((d) => d.startsWith('/painel-administrativo/'))).toBe(false);
    expect(destinosCliente).toContain('/minhas-faturas');
  });
});

describe('matriz inversa — escondido no menu não pode ficar sem guarda (Frente A)', () => {
  // O sentido que faltava: item escondido por permissão, mas rota aberta por URL.
  const GUARDAS_ESPERADAS: Record<string, string[]> = {
    '/motoristas': ['drivers.view'],
    '/admins': ['users.view'],
    '/configuracoes': ['company.settings.view'],
    '/operacional': ['estrutura_operacional.gerenciar'],
    '/minhas-faturas': ['finance.saas.view', 'company.settings.manage'],
    '/relatorios/auditoria-operadores': ['audit.view', 'permissions.manage'],
  };

  test('rotas privilegiadas declaram PermissionRoute com a chave do menu/API', () => {
    const rotas = rotasDeclaradas();
    for (const [rota, chaves] of Object.entries(GUARDAS_ESPERADAS)) {
      expect(rotas.get(rota), `${rota} sem PermissionRoute (menu esconde, URL entrega)`).toEqual(chaves);
    }
  });

  test('persona sem permissão não vê os itens E as rotas seguem guardadas', () => {
    const rotas = rotasDeclaradas();
    authState.user = {
      uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1',
      effective_permissions: {},
    };
    renderSidebar();
    const destinos = destinosVisiveis();
    for (const rota of Object.keys(GUARDAS_ESPERADAS)) {
      expect(destinos, `sem permissão não deveria ver ${rota}`).not.toContain(rota);
      expect(rotas.get(rota), `${rota} escondida mas sem guarda`).not.toBeNull();
    }
  });

  test('sem effective_permissions o Sidebar nega (role admin legado não abre menu)', () => {
    authState.user = { uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1' };
    renderSidebar();
    const destinos = destinosVisiveis();
    for (const proibido of [
      '/motoristas', '/admins', '/configuracoes', '/minhas-faturas', '/frota',
      '/perfis-permissoes', '/mesa-frete', '/campanhas-escoamento', '/rede-parceiros',
    ]) {
      expect(destinos, `sem effective_permissions não deveria ver ${proibido}`).not.toContain(proibido);
    }
  });

  test('super-admin sem Visão Geral no menu; rota antiga e PainelRelatorios redirecionam', () => {
    authState.user = { uid: 's-1', role: 'admin', is_super_admin: true };
    renderSidebar();
    const destinosSuper = destinosSuperExpandindo();
    expect(destinosSuper).not.toContain('/painel-administrativo/visao-geral');
    expect(APP_TSX).not.toContain("import('./pages/PainelVisaoGeral')");
    expect(APP_TSX).toContain('path="visao-geral" element={<Navigate to="/" replace />}');
    // Lote 2: super-admin tem Relatórios e Auditoria de Operadores no menu.
    expect(destinosSuper).toContain('/relatorios');
    expect(destinosSuper).toContain('/relatorios/auditoria-operadores');
    // 2026-12-14: Histórico de Fretes volta ao menu do super-admin;
    // Acerto de Motoristas segue fora (só subpágina da empresa).
    expect(destinosSuper).toContain('/relatorios/resumo');
    expect(destinosSuper).not.toContain('/relatorios/acerto-motoristas');
    expect(APP_TSX).not.toContain("import('./pages/PainelRelatorios')");
    expect(APP_TSX).toContain('path="relatorios" element={<Navigate to="/relatorios" replace />}');
  });

  test('URL desconhecida tem 404 amigável, não redirect silencioso ao Dashboard', () => {
    expect(APP_TSX).toContain('path="*" element={<PaginaNaoEncontrada />}');
    expect(APP_TSX).not.toContain('path="*" element={<Navigate to="/"');
  });
});

describe('regra de active state', () => {
  test('itens que são prefixo de outros declaram `end` (senão o pai acende junto)', () => {
    authState.user = {
      uid: 'u-1', role: 'admin', is_super_admin: false, empresa_id: 'e-1',
      effective_permissions: PERSONAS.Administrador,
    };
    // `/relatorios` é prefixo de `/relatorios/viagens`: navegar ao filho não pode
    // acender o pai. Sem `end`, acenderia — a mesma família do REG-001.
    const { unmount } = renderSidebar('/relatorios/viagens');
    const ativos = Array.from(document.querySelectorAll('a'))
      .filter((a) => a.className.includes('sidebar-link-ativo-matopiba'))
      .map((a) => a.getAttribute('href'));
    expect(ativos).toEqual(['/relatorios/viagens']);
    unmount();
  });
});
