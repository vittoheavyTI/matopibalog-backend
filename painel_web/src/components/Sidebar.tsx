import React, { useState, useEffect, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Users, FileText, Truck, Pin, PinOff, ChevronDown, Upload, X, Check, Trash2, Settings, UserCircle, Receipt, History, Building2, DollarSign, Bell, ClipboardList, Ticket, TrendingUp, TowerControl, Boxes, FileSignature, CreditCard, Network, ShieldCheck, Inbox, Landmark, Route as RouteIcon, Activity, LifeBuoy, ExternalLink, Plus, MessageSquare } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useContratacaoStatus } from '../hooks/useContratacaoStatus';
import { useAreaAuthority } from '../hooks/useAreaAuthority';
import { usePortalGovernanca } from '../hooks/usePortalGovernanca';
import api from '../api';
import { carregarTema, type TemaInterface } from '../theme/interfaceTheme';

const readLocalStorage = (key: string) => (typeof window !== 'undefined' ? localStorage.getItem(key) : null);

export const Sidebar: React.FC = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // Comportamento dos submenus vem do tema (Edição da Interface), ao vivo.
  const [tema, setTema] = useState<TemaInterface>(() => carregarTema());
  const [gruposAbertos, setGruposAbertos] = useState<string[]>(() => {
    try { return JSON.parse(readLocalStorage('matopibalog_sidebar_grupos_abertos') || '[]'); } catch { return []; }
  });
  const [gruposFechados, setGruposFechados] = useState<string[]>(() => {
    try { return JSON.parse(readLocalStorage('matopibalog_sidebar_grupos_fechados') || '[]'); } catch { return []; }
  });
  useEffect(() => {
    const aoAplicar = (e: Event) => setTema((e as CustomEvent<TemaInterface>).detail);
    window.addEventListener('matopibalog:tema-aplicado', aoAplicar);
    return () => window.removeEventListener('matopibalog:tema-aplicado', aoAplicar);
  }, []);
  const [collapsed, setCollapsed] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 768 || readLocalStorage('matopibalog_sidebar_recolhida') === '1' : false));
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 768 : false));
  const [logoBase64, setLogoBase64] = useState<string | null>(() => readLocalStorage('matopibalog_logo'));
  const [logoScale, setLogoScale] = useState<number>(() => Number(readLocalStorage('matopibalog_logo_scale') || 100));
  const [logoY, setLogoY] = useState<number>(() => Number(readLocalStorage('matopibalog_logo_y') || 0));
  // Só sabemos que NÃO há logo depois que o backend confirma. Até lá, marca
  // ML imediata (altura reservada) — nunca a caixa "Adicionar logo" piscando.
  const [logoConfirmada, setLogoConfirmada] = useState<boolean>(() => !!readLocalStorage('matopibalog_logo'));
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Contratação vira etapa CONDICIONAL: só aparece no menu do cliente quando há
  // contrato obrigatório pendente de assinatura (ação necessária). Concluída,
  // some da sidebar. Super-admin não usa este item.
  // §11 — o badge de contratação só existe para quem pode CONSULTAR e AGIR sobre o
  // contrato. Sinalizar uma ação que o usuário não tem autoridade para executar é
  // pior que não sinalizar nada.
  const { podeContratacao } = useAreaAuthority();
  const { pendenciaObrigatoria: contratacaoPendente } = useContratacaoStatus({ enabled: podeContratacao });
  const { governanca } = usePortalGovernanca();
  const [isEditingLogo, setIsEditingLogo] = useState(false);
  const [tempLogo, setTempLogo] = useState<string | null>(null);
  const [tempScale, setTempScale] = useState<number>(100);
  const [tempY, setTempY] = useState<number>(0);

  useEffect(() => {
    const syncViewport = () => {
      const narrow = window.innerWidth < 768;
      setIsNarrow(narrow);
      if (narrow) setCollapsed(true);
    };

    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  useEffect(() => {
    // 1) Leitura imediata do cache local (comportamento atual — mostra sem esperar a rede)
    // 2) Hidrata do backend (fonte durável) para sobreviver a troca de dispositivo /
    // cache limpo. Só sobrescreve quando vier valor real; falha de rede mantém o cache.
    api.get('/configuracoes')
      .then(({ data }) => {
        // Cache autoritativo POR TENANT: a config da empresa LOGADA manda. Com logo
        // → grava; SEM logo → LIMPA o cache. Sem isso, a próxima empresa no mesmo
        // navegador herdaria a logo da anterior (vazamento entre tenants) — inclusive
        // no cabeçalho dos relatórios em PDF, que leem este cache.
        if (data?.sidebarLogo) {
          setLogoBase64(data.sidebarLogo);
          localStorage.setItem('matopibalog_logo', data.sidebarLogo);
          if (data?.sidebarLogoScale !== undefined && data?.sidebarLogoScale !== null) {
            setLogoScale(Number(data.sidebarLogoScale));
            localStorage.setItem('matopibalog_logo_scale', String(data.sidebarLogoScale));
          }
          if (data?.sidebarLogoY !== undefined && data?.sidebarLogoY !== null) {
            setLogoY(Number(data.sidebarLogoY));
            localStorage.setItem('matopibalog_logo_y', String(data.sidebarLogoY));
          }
        }
        setLogoConfirmada(true);
        if (!data?.sidebarLogo) {
          setLogoBase64(null);
          setLogoScale(100);
          setLogoY(0);
          localStorage.removeItem('matopibalog_logo');
          localStorage.removeItem('matopibalog_logo_scale');
          localStorage.removeItem('matopibalog_logo_y');
        }
      })
      .catch(() => { setLogoConfirmada(true); }); // offline / erro → mantém o cache local, não quebra nada
  }, []);

  // Logo da EMPRESA (per-tenant) — branding DOCUMENTAL, usado APENAS nos
  // relatórios/PDFs, NUNCA na Sidebar (que exibe só a logo GLOBAL do sistema).
  // Aqui apenas mantemos o cache dedicado `matopibalog_empresa_logo` correto e
  // multi-tenant, para que os relatórios da empresa logada saiam com a logo certa
  // mesmo sem passar por Configurações. Com logo → grava; SEM → limpa (não herda
  // logo de outra empresa). Sem estado/render aqui: trocar/remover a logo da
  // empresa não altera a Sidebar.
  useEffect(() => {
    api.get('/configuracoes/empresa')
      .then(({ data }) => {
        const logo = data && typeof data.logomarca === 'string' && data.logomarca.trim() ? data.logomarca : null;
        if (logo) localStorage.setItem('matopibalog_empresa_logo', logo);
        else localStorage.removeItem('matopibalog_empresa_logo');
        // Dados da empresa p/ o cabeçalho dos PDFs (identidade do gerador):
        // sem isto, só quem passava por Configurações tinha nome/endereço/
        // CNPJ no comprovante. Cache autoritativo por tenant: sem dados,
        // limpa (não herda empresa anterior no mesmo navegador).
        if (data && typeof data === 'object' && (data.nome || data.cnpj)) {
          const { logomarca: _logo, ...dadosEmpresa } = data;
          localStorage.setItem('matopibalog_company', JSON.stringify(dadosEmpresa));
        } else {
          localStorage.removeItem('matopibalog_company');
        }
      })
      .catch(() => {}); // offline / erro → mantém o cache local
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  const processFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      alert('Por favor, selecione uma imagem válida.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      setTempLogo(base64);
      setTempScale(100);
      setTempY(0);
      setIsEditingLogo(true);
    };
    reader.readAsDataURL(file);
  };

  const handleEditExisting = () => {
    if (logoBase64) {
      setTempLogo(logoBase64);
      setTempScale(logoScale);
      setTempY(logoY);
      setIsEditingLogo(true);
    }
  };

  const saveLogoSettings = () => {
    setLogoBase64(tempLogo);
    setLogoScale(tempScale);
    setLogoY(tempY);
    if (tempLogo) {
      localStorage.setItem('matopibalog_logo', tempLogo);
      localStorage.setItem('matopibalog_logo_scale', tempScale.toString());
      localStorage.setItem('matopibalog_logo_y', tempY.toString());
    }
    setIsEditingLogo(false);

    // Persiste no backend para sobreviver a troca de dispositivo / cache limpo
    const payload: { sidebarLogo?: string; sidebarLogoScale: number; sidebarLogoY: number } = {
      sidebarLogoScale: tempScale,
      sidebarLogoY: tempY,
    };
    if (tempLogo) payload.sidebarLogo = tempLogo;
    api.put('/configuracoes', payload).catch(() => {});
  };

  const removeLogo = () => {
    setLogoBase64(null);
    localStorage.removeItem('matopibalog_logo');
    localStorage.removeItem('matopibalog_logo_scale');
    localStorage.removeItem('matopibalog_logo_y');
    setIsEditingLogo(false);

    // Persiste remoção no backend (string vazia para apagar no servidor)
    api.put('/configuracoes', { sidebarLogo: '', sidebarLogoScale: 100, sidebarLogoY: 0 }).catch(() => {});
  };

  const estruturaLiberada = governanca?.entitlements?.estrutura_operacional?.permitido === true;

  // Navegação AGRUPADA por afinidade (macrofrente IA/Navegação). Rotas e itens
  // preservados — apenas organizados em seções com cabeçalho (oculto quando a
  // sidebar está recolhida). Estrutura Operacional do cliente vive junto de
  // Configurações e só aparece quando elegível; Faturas/Regularização é o hub
  // comercial (a aba "Plano e contratação" continua dentro dela).
  // REG-001 — FINANCIAL_SIDEBAR_SINGLE_ENTRY. Um item de navegação pode sinalizar
  // "ação necessária" SEM virar um segundo item apontando para a mesma rota. O
  // `isActive` do react-router compara PATHNAME e ignora a query string, então
  // `/minhas-faturas` e `/minhas-faturas?aba=contratacao` acendiam JUNTOS e o usuário
  // via duas respostas para "onde estou". Sinalização é propriedade do item, não
  // item novo.
  type ItemNav = { to: string; icon: typeof LayoutDashboard; label: string; badge?: string; trabalho?: boolean; acao?: 'abrir-chamado' };
  // `submenu` (só super-admin/plataforma, Jordão 2026-12-17): o grupo vira
  // um item-pai expansível na sidebar enxuta; cliente nunca usa — os grupos
  // do cliente seguem com título de seção, inalterados.
  type GrupoNav = { titulo: string; itens: ItemNav[]; submenu?: boolean; icon?: typeof LayoutDashboard };

  // P2.9 — gate de menu por permissão efetiva V9 (backend é a autoridade real; isto só
  // esconde itens). Fallback: admin legado enxerga tudo até o efetivo ser populado.
  // Fail-closed: sem effective_permissions, role legado NÃO abre menu
  // (matriz inversa Frente A); super-admin continua vendo tudo.
  const can = (key: string): boolean =>
    user?.is_super_admin === true
    || user?.effective_permissions?.[key] === true;

  const gruposCliente: GrupoNav[] = [
    { titulo: 'Operação', itens: [
      { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
      ...(can('freight.view') ? [{ to: '/relatorios/viagens', icon: Truck, label: 'Gerenciamento de Fretes' }] : []),
      ...(can('fleet.view') ? [
        { to: '/frota', icon: Boxes, label: 'Frota' },
      ] : []),
      // Trabalho que CHEGA de fora fica junto do trabalho operacional, logo
      // antes de Campanhas — que é exatamente no que uma solicitação aceita se
      // transforma. Só aparece para quem tem a permissão de revisão.
      ...(can('shipper_portal.requests.review') ? [
        { to: '/solicitacoes-embarcadores', icon: Inbox, label: 'Solicitações de Embarcadores' },
      ] : []),
      ...(can('campaign.view') ? [
        { to: '/campanhas-escoamento', icon: ClipboardList, label: 'Campanhas de Escoamento' },
      ] : []),
      // A rede fica logo depois de Campanhas porque é dali que ela nasce: a
      // lacuna de capacidade de uma campanha é o que se compartilha.
      ...(can('partner_network.view') ? [
        { to: '/rede-parceiros', icon: Network, label: 'Rede de Parceiros' },
      ] : []),
      ...(can('reports.operational.view') ? [
        { to: '/relatorios/torre-controle', icon: TowerControl, label: 'Torre de Controle' },
      ] : []),
      ...(can('freight.create') ? [
        { to: '/mesa-frete', icon: RouteIcon, label: 'Mesa de Frete' },
        ...(can('compliance.view') ? [{ to: '/integridade-operacional', icon: ShieldCheck, label: 'Integridade Operacional' }] : []),
      ] : []),
      // Histórico e Relatórios calculam comissão/saldo/faturamento: mesma
      // permissão financeira de Rentabilidade/Acerto (rota e menu iguais).
      ...(can('reports.financial.view') ? [
        { to: '/relatorios/resumo', icon: History, label: 'Histórico de Fretes' },
        { to: '/relatorios', icon: FileText, label: 'Relatórios' },
      ] : []),
      // Rentabilidade/Acerto são RELATÓRIOS FINANCEIROS → reports.financial.view.
      ...(can('reports.financial.view') ? [
        { to: '/relatorios/rentabilidade', icon: TrendingUp, label: 'Rentabilidade' },
        { to: '/relatorios/acerto-motoristas', icon: Receipt, label: 'Acerto de Motoristas' },
      ] : []),
      // Auditoria de Operadores: audit.view (admin/gestor/gerentes);
      // permissions.manage como transição pré-migration 106.
      ...((can('audit.view') || can('permissions.manage')) ? [
        { to: '/relatorios/auditoria-operadores', icon: ShieldCheck, label: 'Auditoria de Operadores' },
      ] : []),
    ] },
    { titulo: 'Cadastros', itens: [
      // Motoristas (lista) exige drivers.view; gestão exige drivers.manage (backend).
      ...(can('drivers.view') ? [{ to: '/motoristas', icon: Users, label: 'Motoristas' }] : []),
      ...((can('documents.manage') || can('company.settings.manage')) ? [{ to: '/assinaturas', icon: FileSignature, label: 'Assinaturas' }] : []),
      // Usuários (lista) exige users.view; administração (mutations) exige users.manage.
      ...(can('users.view') ? [{ to: '/admins', icon: UserCircle, label: 'Usuários' }] : []),
    ] },
    // Faturas SaaS / Regularização da própria empresa → finance.saas.view (admin por
    // template; autônomo dono por bypass). Distinto do financeiro operacional dos fretes.
    // É o HUB comercial: a aba "Plano e contratação" já vive dentro dele, então com
    // contrato obrigatório pendente o MESMO item ganha indicador âmbar + "Ação
    // necessária" — nunca um segundo item apontando para a mesma rota.
    ...((can('finance.saas.view') || can('company.settings.manage') || can('finance.tax.view') || can('finance.operational.view')) ? [{ titulo: 'Financeiro', itens: [
      ...((can('finance.saas.view') || can('company.settings.manage')) ? [{
        to: '/minhas-faturas',
        icon: Receipt,
        label: 'Faturas / Regularização',
        ...(contratacaoPendente ? { badge: 'Ação necessária' } : {}),
      }] : []),
      // Preparo da reforma tributária (jan/2027): permissão própria, com
      // fallback de leitura do financeiro operacional pré-migration 096.
      ...((can('finance.tax.view') || can('finance.operational.view')) ? [{
        to: '/financeiro/reforma-tributaria',
        icon: Landmark,
        label: 'Tributação',
      }, {
        to: '/financeiro/fiscal',
        icon: FileText,
        label: 'Fiscal operacional',
      }] : []),
    ] }] : []),
    // Cliente (decisão de Jordão, 2026-12-15): sem setor "Suporte" e sem
    // dois menus — um único item "Suporte Técnico". Analista
    // (tickets.view_all) mantém a fila de trabalho como estava.
    ...(can('tickets.view_all')
      ? [{ titulo: 'Suporte', itens: [
          { to: '/tickets', icon: LifeBuoy, label: 'Fila de tickets', trabalho: true },
          { to: '/conversas', icon: MessageSquare, label: 'Conversas' },
          { to: '/tickets?abrir=1', icon: Plus, label: 'Abrir chamado', acao: 'abrir-chamado' as const },
        ] }]
      : [{ titulo: '', itens: [
          ...(can('conversations.view') ? [{ to: '/conversas', icon: MessageSquare, label: 'Conversas' }] : []),
          { to: '/tickets', icon: LifeBuoy, label: 'Suporte Técnico' },
        ] }]),
    { titulo: '', itens: [
      // Configurações da empresa → company.settings.view.
      // Perfis e Permissões vive somente como aba dentro de Configurações
      // (Jordão, 2026-12-17); sem item próprio na sidebar.
      ...(can('company.settings.view') ? [{ to: '/configuracoes', icon: Settings, label: 'Configurações' }] : []),
      ...((estruturaLiberada && can('estrutura_operacional.gerenciar')) ? [{ to: '/operacional', icon: Network, label: 'Estrutura Operacional' }] : []),
      // Saúde da Operação é exclusiva do super-admin (gruposSuper); nunca no menu da empresa.
    ] },
  ];

  // Super-admin / administradores da plataforma (is_super_admin — único
  // perfil de plataforma no painel): sidebar ENXUTA aprovada por Jordão em
  // 2026-12-17 (prévia sidebar-enxuta). Trabalho diário direto, sem títulos
  // de seção; famílias de consulta/gestão esporádica viram item-pai com
  // submenu (Relatórios, Comercial, Financeiro, Sistema). Nenhuma rota ou
  // função removida — só agrupamento visual. O CLIENTE NÃO muda: gruposCliente
  // segue como está, pois cada perfil de cliente terá funções diferentes
  // (definição posterior, decisão dele na mesma data).
  // Perfis e Permissões do super-admin vive dentro de Configurações, como
  // aba igual às demais subpáginas — nunca item/submenu da sidebar.
  const gruposSuper: GrupoNav[] = [
    { titulo: '', itens: [
      { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
      { to: '/painel-administrativo/empresas', icon: Building2, label: 'Empresas e Autônomos' },
      { to: '/painel-administrativo/operacional', icon: Network, label: 'Estrutura Operacional' },
      { to: '/painel-administrativo/motoristas', icon: Users, label: 'Motoristas / Autônomos' },
      { to: '/assinaturas', icon: FileSignature, label: 'Assinaturas' },
      { to: '/relatorios/torre-controle', icon: TowerControl, label: 'Torre de Controle' },
      { to: '/tickets', icon: LifeBuoy, label: 'Fila de tickets', trabalho: true },
      { to: '/conversas', icon: MessageSquare, label: 'Conversas' },
      // Saúde da Operação logo abaixo de Fila/Conversas (decisão de
      // Jordão, 2026-12-15): continua exclusiva do super-admin.
      { to: '/saude-operacao', icon: Activity, label: 'Saúde da Operação' },
      // Mesa de Frete oculta do super-admin: é página de trabalho da empresa
      // (Comercial/Gestor com freight.create, nos gruposCliente).
    ] },
    // Histórico de Fretes continua acessível ao super-admin (decisão de
    // 2026-12-14), agora dentro do submenu Relatórios, abaixo de Auditoria.
    // Acerto de Motoristas SEGUE fora da sidebar do super-admin (só na
    // subpágina da empresa, travado; rota viva, menu do cliente intacto).
    { titulo: 'Relatórios', submenu: true, icon: FileText, itens: [
      { to: '/relatorios', icon: FileText, label: 'Relatórios' },
      { to: '/relatorios/auditoria-operadores', icon: ShieldCheck, label: 'Auditoria de Operadores' },
      { to: '/relatorios/resumo', icon: History, label: 'Histórico de Fretes' },
    ] },
    { titulo: 'Comercial', submenu: true, icon: ClipboardList, itens: [
      { to: '/painel-administrativo/planos', icon: ClipboardList, label: 'Planos' },
      { to: '/painel-administrativo/funcionalidades', icon: Boxes, label: 'Funcionalidades e Add-ons' },
      { to: '/painel-administrativo/contratos', icon: FileSignature, label: 'Contratos' },
      { to: '/painel-administrativo/promocoes', icon: Ticket, label: 'Promoções' },
    ] },
    { titulo: 'Financeiro', submenu: true, icon: DollarSign, itens: [
      { to: '/painel-administrativo/billing', icon: CreditCard, label: 'Billing' },
      { to: '/painel-administrativo/financeiro', icon: DollarSign, label: 'Financeiro' },
      { to: '/financeiro/reforma-tributaria', icon: Landmark, label: 'Tributação' },
    ] },
    { titulo: 'Sistema', submenu: true, icon: UserCircle, itens: [
      { to: '/painel-administrativo/usuarios', icon: UserCircle, label: 'Usuários' },
      { to: '/painel-administrativo/termos-lgpd', icon: FileText, label: 'Termos LGPD' },
      { to: '/painel-administrativo/notificacoes', icon: Bell, label: 'Notificações' },
      // Integrações saiu da sidebar (decisão de Jordão, 2026-12-14):
      // vive como aba dentro de Configurações, só super-admin, rota viva.
    ] },
    { titulo: '', itens: [
      { to: '/configuracoes', icon: Settings, label: 'Configurações' },
    ] },
  ];

  const grupos = user?.is_super_admin ? gruposSuper : gruposCliente;

  // Item de menu uniforme: mesma fonte/peso/tamanho para todos, espaçamento vertical
  // enxuto (py-2) e ícones alinhados. Evita que os itens fiquem soltos.
  const compact = collapsed || isNarrow;
  // Cores da sidebar vêm dos tokens próprios (--tema-sidebar-*), editáveis
  // na seção separada da Edição da Interface.
  const linkClass = ({ isActive }: { isActive: boolean }, subitem = false) =>
    `sidebar-link-matopiba flex min-h-11 items-center gap-3 font-medium outline-none transition-[background-color,color,transform] duration-200 focus-visible:ring-2 focus-visible:ring-green-600/60 motion-reduce:transition-none ${compact ? 'justify-center px-0 py-2' : 'px-3 py-2'} ${isActive ? (subitem ? 'sidebar-subitem-ativo-matopiba' : 'sidebar-link-ativo-matopiba') : ''}`;

  return (
    <>
      <div
        aria-label="Navegação principal"
        className="sidebar-matopiba"
        style={{
          height: 'calc(100dvh - 24px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          margin: 10,
          position: 'relative',
          borderRadius: 12,
          border: '1px solid var(--tema-sidebar-borda, var(--tema-borda, rgba(255,255,255,0.75)))',
          backgroundColor: 'var(--tema-sidebar-fundo, var(--tema-menu, #eef5ee))',
          backgroundImage: 'var(--tema-sidebar-vidro-veu, none)',
          boxShadow: 'var(--sombra-sidebar)',
          backdropFilter: 'blur(var(--tema-sidebar-vidro-blur, 15px)) saturate(var(--tema-sidebar-vidro-saturacao, 1.27))',
          WebkitBackdropFilter: 'blur(var(--tema-sidebar-vidro-blur, 15px)) saturate(var(--tema-sidebar-vidro-saturacao, 1.27))',
          color: 'var(--tema-sidebar-texto, var(--tema-texto, #1c2b22))',
          width: compact ? 72 : 'var(--tema-sidebar-largura, 232px)',
          transition: 'width 0.3s ease',
        }}
      >
        {/* Alfinete no canto: recolhe o menu ou fixa aberto (substitui o
            botão Recolher do rodapé, removido a pedido de Jordão). */}
        <button
          type="button"
          onClick={() => {
            const proximo = !collapsed;
            setCollapsed(proximo);
            try { localStorage.setItem('matopibalog_sidebar_recolhida', proximo ? '1' : '0'); } catch { /* noop */ }
          }}
          aria-pressed={!compact}
          aria-label={compact ? 'Fixar menu aberto' : 'Recolher menu'}
          title={compact ? 'Fixar menu aberto' : 'Recolher menu'}
          className="sidebar-alfinete-matopiba absolute right-2 top-2 z-10 grid h-11 w-11 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-green-600/60"
        >
          {compact ? <Pin size={18} aria-hidden="true" /> : <PinOff size={18} aria-hidden="true" />}
        </button>

        {/* Logo fixo no topo */}
        <div style={{ flexShrink: 0, padding: compact ? '52px 10px 12px' : '20px 52px 14px 16px', borderBottom: '1px solid var(--tema-sidebar-borda, rgba(24,84,40,0.11))' }}>
          <div
            className={`relative group ${!logoBase64 && user?.is_super_admin ? 'cursor-pointer' : ''}`}
            onClick={() => { if (!logoBase64 && user?.is_super_admin) fileInputRef.current?.click(); }}
            onDoubleClick={() => { if (user?.is_super_admin) handleEditExisting(); }}
            onDragOver={(e) => { if (user?.is_super_admin) e.preventDefault(); }}
            onDrop={(e) => { if (user?.is_super_admin) handleDrop(e); }}
          >
            <input type="file" accept="image/*" ref={fileInputRef} className="hidden" onChange={handleFileChange} />
            {logoBase64 ? (
              <div className="flex items-center justify-center overflow-hidden rounded" style={{ height: compact ? 48 : 80 }}>
                {/* Sidebar exibe SOMENTE a logo GLOBAL do sistema (identidade da aplicação),
                    com a escala/posição salvas. A logo da empresa é branding documental
                    (relatórios/PDFs), nunca aqui. */}
                <img src={logoBase64} alt="Logo" style={{ transform: `scale(${logoScale / 100}) translateY(${logoY}px)`, transformOrigin: 'center' }} className="max-w-full max-h-full object-contain" />
              </div>
            ) : user?.is_super_admin && logoConfirmada ? (
              <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-green-700/30 text-gray-500 transition-colors hover:border-green-700/50 hover:text-green-800" style={{ height: compact ? 52 : 72 }}>
                <Upload size={compact ? 16 : 22} strokeWidth={1.8} />
                {!compact && <span className="mt-1 text-xs font-medium">Adicionar logo</span>}
              </div>
            ) : (
              <div className={`flex items-center ${compact ? 'justify-center' : 'gap-3'}`} style={{ minHeight: compact ? 52 : 56 }}>
                <span aria-hidden="true" className="grid h-11 w-11 flex-none place-items-center rounded-lg bg-green-400 text-base font-extrabold tracking-tight text-green-900">ML</span>
                {!compact && (
                  <span className="min-w-0">
                    <span className="block truncate text-base font-bold leading-tight">Matopiba Log</span>
                    <span className="block text-xs" style={{ color: 'var(--tema-sidebar-texto-suave, #57503f)' }}>Operação sob controle</span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Menu scrollável — scrollbar fina/discreta para o super-admin (lista longa),
            oculta nos demais perfis (menu curto). */}
        <div
          className={
            user?.is_super_admin
              ? '[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-green-700/20 [&::-webkit-scrollbar-thumb]:rounded-full'
              : '[&::-webkit-scrollbar]:hidden'
          }
          style={{
            flex: 1,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: compact ? '10px 10px' : '10px 14px',
            scrollbarWidth: user?.is_super_admin ? 'thin' : 'none',
            scrollbarColor: user?.is_super_admin ? 'rgba(24,84,40,0.25) transparent' : undefined,
          }}
        >
          <nav className="space-y-3" style={{ fontFamily: 'var(--tema-sidebar-fonte, inherit)', fontSize: 'var(--tema-sidebar-fonte-tamanho, 14px)' }}>
            {grupos.filter((grupo) => grupo.itens.length > 0).map((grupo, grupoIndice) => {
              // Grupo sem título não tem cabeçalho para alternar: sempre aberto.
              // Submenu da sidebar enxuta (super-admin) é sempre expansível e
              // fechado por padrão; grupos do cliente seguem a regra do tema.
              const expansivel = !compact && !!grupo.titulo && (grupo.submenu === true || tema.sidebarSubmenus === 'expansivel');
              // Torre (/relatorios/torre-controle) é item direto: não acende/abre o submenu Relatórios.
              const grupoAtivo = grupo.itens.some((i) => location.pathname === i.to || (i.to !== '/' && location.pathname.startsWith(`${i.to}/`) && !(grupo.submenu && location.pathname.startsWith('/relatorios/torre-controle'))));
              const aberto = !expansivel || (!gruposFechados.includes(grupo.titulo)
                && (gruposAbertos.includes(grupo.titulo)
                  || (grupoAtivo && (grupo.submenu === true || tema.sidebarSubmenuModo === 'multiplo' || gruposAbertos.length === 0))));
              const alternarGrupo = () => {
                if (aberto) {
                  // Recolher manual vale mesmo no grupo da página atual.
                  const fechados = [...new Set([...gruposFechados, grupo.titulo])];
                  setGruposFechados(fechados);
                  const abertos = gruposAbertos.filter((t) => t !== grupo.titulo);
                  setGruposAbertos(abertos);
                  try {
                    localStorage.setItem('matopibalog_sidebar_grupos_fechados', JSON.stringify(fechados));
                    localStorage.setItem('matopibalog_sidebar_grupos_abertos', JSON.stringify(abertos));
                  } catch { /* noop */ }
                } else {
                  const fechados = gruposFechados.filter((t) => t !== grupo.titulo);
                  setGruposFechados(fechados);
                  // Único: abrir um recolhe o anterior. Múltiplo: mantém até recolher manualmente.
                  const abertos = tema.sidebarSubmenuModo === 'unico' ? [grupo.titulo] : [...new Set([...gruposAbertos, grupo.titulo])];
                  setGruposAbertos(abertos);
                  try {
                    localStorage.setItem('matopibalog_sidebar_grupos_fechados', JSON.stringify(fechados));
                    localStorage.setItem('matopibalog_sidebar_grupos_abertos', JSON.stringify(abertos));
                  } catch { /* noop */ }
                }
              };
              return (
              <div key={`${grupoIndice}-${grupo.titulo}`} className="space-y-1">
                {!compact && grupo.titulo && grupo.submenu ? (
                  <button
                    type="button"
                    onClick={alternarGrupo}
                    aria-expanded={aberto}
                    aria-label={`${aberto ? 'Recolher' : 'Expandir'} submenu ${grupo.titulo}`}
                    className={`${linkClass({ isActive: grupoAtivo })} w-full text-left`}
                    style={{ borderRadius: 'var(--tema-sidebar-raio, 6px)' }}
                  >
                    <span className="relative flex-shrink-0">
                      {grupo.icon && <grupo.icon size={20} strokeWidth={1.8} aria-hidden="true" />}
                    </span>
                    <span className="flex-1">{grupo.titulo}</span>
                    <ChevronDown size={16} aria-hidden="true" style={{ transform: aberto ? 'rotate(180deg)' : undefined, transition: 'transform 0.2s ease' }} />
                  </button>
                ) : !compact && grupo.titulo && (expansivel ? (
                  <button
                    type="button"
                    onClick={alternarGrupo}
                    aria-expanded={aberto}
                    aria-label={`${aberto ? 'Recolher' : 'Expandir'} submenu ${grupo.titulo}`}
                    className="sidebar-titulo-matopiba flex min-h-11 w-full select-none items-center justify-between px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.09em] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-green-600/60"
                    style={{ color: 'var(--tema-sidebar-titulo-texto, #57503f)', background: 'var(--tema-sidebar-titulo-fundo, transparent)', borderRadius: 'var(--tema-sidebar-raio, 6px)' }}
                  >
                    {grupo.titulo}
                    <ChevronDown size={16} aria-hidden="true" style={{ transform: aberto ? 'rotate(180deg)' : undefined, transition: 'transform 0.2s ease' }} />
                  </button>
                ) : (
                  <p className="sidebar-titulo-matopiba select-none px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.09em]" style={{ color: 'var(--tema-sidebar-titulo-texto, #57503f)', background: 'var(--tema-sidebar-titulo-fundo, transparent)', borderRadius: 'var(--tema-sidebar-raio, 6px)' }}>{grupo.titulo}</p>
                ))}
                {aberto && grupo.itens.map((item) => (
                  <span key={item.acao || item.to} className="relative flex items-center" style={grupo.submenu && !compact ? { marginLeft: 18, paddingLeft: 14, borderLeft: '1px solid rgba(255,255,255,0.18)' } : undefined}>
                  {item.acao === 'abrir-chamado' ? (
                    <button
                      type="button"
                      className={`${linkClass({ isActive: false })} flex-1 text-left`}
                      style={{ borderRadius: 'var(--tema-sidebar-raio, 6px)' }}
                      title={compact ? item.label : undefined}
                      onClick={() => {
                        if (location.pathname === '/tickets') {
                          window.dispatchEvent(new CustomEvent('matopiba:abrir-chamado'));
                        } else {
                          navigate('/tickets?abrir=1');
                        }
                      }}
                    >
                      <span className="relative flex-shrink-0">
                        <item.icon size={20} strokeWidth={1.8} aria-hidden="true" />
                      </span>
                      {!compact && <span className="flex-1">{item.label}</span>}
                    </button>
                  ) : (
                  <NavLink
                    to={item.to}
                    end={item.to === '/' || item.to === '/relatorios'}
                    className={(estado) => `${linkClass(estado, !!grupo.submenu && !compact)} flex-1`}
                    style={{ borderRadius: 'var(--tema-sidebar-raio, 6px)' }}
                    title={item.trabalho
                      ? 'Clique normal: abre aqui, com sidebar. Ctrl/Shift+clique ou clique do meio: abre em outra aba, sem sidebar (modo de trabalho).'
                      : compact ? (item.badge ? `${item.label} — ${item.badge}` : item.label) : undefined}
                    onMouseDown={item.trabalho ? (e) => {
                      // Link real: clique modificado/meio resolve para a rota
                      // de trabalho preservando o comportamento nativo.
                      const alvo = e.currentTarget as HTMLAnchorElement;
                      alvo.href = (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)
                        ? `${item.to}${item.to.includes('?') ? '&' : '?'}modo=trabalho`
                        : item.to;
                    } : undefined}
                  >
                    <span className="relative flex-shrink-0">
                      <item.icon size={20} strokeWidth={1.8} aria-hidden="true" />
                      {item.badge && (
                        <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-white" />
                      )}
                    </span>
                    {!compact && (
                      <span className="flex-1">
                        {item.label}
                        {item.badge && (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 align-middle">{item.badge}</span>
                        )}
                      </span>
                    )}
                  </NavLink>
                  )}
                  {item.trabalho && !compact && (
                    <a href={`${item.to}${item.to.includes('?') ? '&' : '?'}modo=trabalho`} target="_blank" rel="noreferrer"
                      title="Abrir em outra aba, sem sidebar (modo de trabalho)"
                      aria-label={`${item.label} em outra aba, sem sidebar`}
                      className="grid h-11 w-8 flex-none place-items-center rounded-lg opacity-70 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-green-600/60">
                      <ExternalLink size={14} aria-hidden="true" />
                    </a>
                  )}
                  </span>
                ))}
              </div>
              );
            })}
          </nav>
        </div>

      </div>

      {/* Modal de edição de logo */}
      {isEditingLogo && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 animate-fade-in-down">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden text-gray-800">
            <div className="flex justify-between items-center p-4 border-b border-gray-100">
              <h3 className="font-bold text-lg">Ajustar Logomarca</h3>
              <button onClick={() => setIsEditingLogo(false)} className="p-1 hover:bg-gray-100 rounded"><X size={20} className="text-gray-500" /></button>
            </div>
            <div className="p-6 space-y-6">
              <div>
                <p className="text-sm text-gray-500 mb-2 font-medium">Pré-visualização</p>
                <div className="bg-gray-900 rounded-lg w-64 h-32 mx-auto flex items-center justify-center overflow-hidden border-2 border-dashed border-gray-300 relative">
                  {tempLogo && (
                    <img src={tempLogo} alt="Preview" style={{ transform: `scale(${tempScale / 100}) translateY(${tempY}px)`, transformOrigin: 'center' }} className="max-w-full max-h-full object-contain" />
                  )}
                </div>
              </div>
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-sm mb-1"><span className="font-medium text-gray-700">Tamanho (Zoom)</span><span className="text-gray-500">{tempScale}%</span></div>
                  <input type="range" min="50" max="250" value={tempScale} onChange={e => setTempScale(Number(e.target.value))} className="w-full accent-blue-600" />
                </div>
                <div>
                  <div className="flex justify-between text-sm mb-1"><span className="font-medium text-gray-700">Posição Vertical</span><span className="text-gray-500">{tempY}px</span></div>
                  <input type="range" min="-50" max="50" value={tempY} onChange={e => setTempY(Number(e.target.value))} className="w-full accent-blue-600" />
                </div>
              </div>
            </div>
            <div className="p-4 bg-gray-50 border-t border-gray-100 flex justify-between items-center">
              <button onClick={removeLogo} className="flex items-center space-x-2 px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors text-sm font-medium"><Trash2 size={16} /><span>Excluir Logo</span></button>
              <div className="flex space-x-2">
                <button onClick={() => setIsEditingLogo(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg transition-colors text-sm font-medium">Cancelar</button>
                <button onClick={saveLogoSettings} className="flex items-center space-x-2 px-4 py-2 bg-green-700 hover:bg-green-800 text-white rounded-lg transition-colors text-sm font-medium"><Check size={16} /><span>Salvar Alterações</span></button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
