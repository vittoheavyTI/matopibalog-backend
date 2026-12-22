import React, { useState, useRef, useEffect, Suspense } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { comContextoEmpresa, empresaDoDeepLink, modoTrabalhoPagina } from '../utils/empresaDeepLink';
import { Sidebar } from './Sidebar';
import { CarregandoRota } from './CarregandoRota';
import { ErrorBoundary } from './ErrorBoundary';
import { SessionTimeoutWatcher } from './SessionTimeoutWatcher';
import { NotificacoesDropdown } from './NotificacoesDropdown';
import { OperationalContextSelector } from './OperationalContextSelector';
import { CabecalhoSaudacao } from './CabecalhoSaudacao';
import { CentralPendencias } from './CentralPendencias';
import { usePermissions } from '../hooks/usePermissions';
import { AiCopilot } from './AiCopilot';
import { useAuth } from '../contexts/AuthContext';
import { useContratacaoStatus } from '../hooks/useContratacaoStatus';
import { useAreaAuthority } from '../hooks/useAreaAuthority';
import { resolverEstadoComercial, copyComercial } from '../utils/commercialAccountState';
import api from '../api';
import { LogOut, ChevronDown, UserCog, AlertTriangle, FileSignature } from 'lucide-react';

function formatarDataTrial(valor?: string | null) {
  if (!valor) return null;
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return null;
  return new Intl.DateTimeFormat('pt-BR').format(data);
}

export const Layout: React.FC = () => {
  const { user, logout } = useAuth();
  const { can } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  // §11 — os banners comerciais oferecem CTAs ("Assinar contrato", "Contratar
  // agora") que chamam `/contratacao/*`. Sem autoridade de contratação, esse CTA
  // terminaria em 403: não se oferece um caminho que se sabe fechado.
  const { podeContratacao } = useAreaAuthority();
  const {
    pendenciaObrigatoria,
    trialAtivo,
    trialEndsAt,
    diasRestantes,
    podeContratar,
    trialExpirado,
    assinaturaPendente,
    podeDeclinar,
    planoId,
    quantidadeContratada,
  } = useContratacaoStatus({ enabled: podeContratacao });
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const avatarBotaoRef = useRef<HTMLButtonElement>(null);
  const iniciais = (user?.nome || 'Usuário').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || 'U';
  const dataTrial = formatarDataTrial(trialEndsAt);
  const [acaoContratacao, setAcaoContratacao] = useState(false);

  // Modo de trabalho (Lote 4): super-admin assumiu o trabalho de uma
  // empresa em outra aba (?modo=trabalho&empresa=). Some só a sidebar; a
  // sessão, as permissões e as guardas de rota são as mesmas. Para o
  // cliente o parâmetro é ignorado por completo.
  const modoTrabalho = modoTrabalhoPagina(location.search, location.pathname, user?.is_super_admin === true);
  const empresaTrabalhoId = modoTrabalho ? empresaDoDeepLink(location.search, true) : null;
  const [empresaTrabalhoNome, setEmpresaTrabalhoNome] = useState<string | null>(null);
  useEffect(() => {
    if (!empresaTrabalhoId) { setEmpresaTrabalhoNome(null); return; }
    let vivo = true;
    api.get(`/painel-admin/empresas/${empresaTrabalhoId}`)
      .then(({ data }) => { if (vivo) setEmpresaTrabalhoNome(data?.nome || null); })
      .catch(() => { if (vivo) setEmpresaTrabalhoNome(null); });
    return () => { vivo = false; };
  }, [empresaTrabalhoId]);
  const [aviso429, setAviso429] = useState<string | null>(null);
  const [avisoContratacao, setAvisoContratacao] = useState<string | null>(null);

  const handleLogout = () => {
    logout();
  };

  async function iniciarContratacao() {
    if (!planoId) {
      setAvisoContratacao('Plano atual indisponível para iniciar a contratação.');
      return;
    }
    setAcaoContratacao(true);
    setAvisoContratacao(null);
    try {
      await api.post('/contratacao/iniciar', {
        plano_id: planoId,
        ...(typeof quantidadeContratada === 'number' ? { quantidade_contratada: quantidadeContratada } : {}),
      });
      navigate('/minhas-faturas?aba=contratacao');
    } catch {
      setAvisoContratacao('Não foi possível iniciar a contratação agora.');
    } finally {
      setAcaoContratacao(false);
    }
  }

  async function naoContinuar() {
    setAcaoContratacao(true);
    setAvisoContratacao(null);
    try {
      await api.post('/contratacao/nao-continuar');
      window.location.reload();
    } catch {
      setAvisoContratacao('Não foi possível registrar sua decisão agora.');
    } finally {
      setAcaoContratacao(false);
    }
  }

  // Banner de rate limit (429): mensagem clara, SEM deslogar (a sessão segue viva).
  // Disparado pelo interceptor do api.ts via evento 'api:rate-limited'.
  useEffect(() => {
    const onRate = (e: Event) => {
      const msg = (e as CustomEvent).detail?.message
        || 'Muitas requisições. Aguarde alguns minutos e tente novamente.';
      setAviso429(msg);
    };
    window.addEventListener('api:rate-limited', onRate);
    return () => window.removeEventListener('api:rate-limited', onRate);
  }, []);
  useEffect(() => {
    if (!aviso429) return;
    const t = window.setTimeout(() => setAviso429(null), 6000);
    return () => window.clearTimeout(t);
  }, [aviso429]);

  // Fecha o dropdown se clicar fora dele
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDropdownOpen(false);
        avatarBotaoRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  return (
    <div className="flex h-screen bg-gray-50 overflow-hidden" style={{ zoom: 1, maxWidth: '100vw' }}>
      {aviso429 && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 bg-amber-100 border border-amber-300 text-amber-800 text-sm font-medium rounded-lg px-4 py-2 shadow">
          {aviso429}
        </div>
      )}
      {/* Logout automático por inatividade — ativo apenas no painel autenticado. */}
      <SessionTimeoutWatcher />
      {!modoTrabalho && <Sidebar />}
      
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {modoTrabalho && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-green-900 px-3 py-2 text-sm text-green-50 md:px-6" role="status">
            <strong>Modo de trabalho</strong>
            <span>{location.pathname.startsWith('/tickets')
              ? `Tickets — sessão de ${user?.nome || 'usuário'}; sem sidebar para trabalhar lado a lado, mesmas permissões.`
              : `${empresaTrabalhoNome ? `Trabalhando na conta ${empresaTrabalhoNome}` : 'Trabalhando em uma conta da plataforma'} — mesma sessão e permissões; assumir pela subpágina registra e notifica a conta.`}</span>
            {empresaTrabalhoId && !location.pathname.startsWith('/tickets') && (
              <nav aria-label="Operação da empresa em modo de trabalho" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Link to={comContextoEmpresa('/', empresaTrabalhoId, true)} className="font-semibold underline underline-offset-2">Dashboard</Link>
                <Link to={comContextoEmpresa('/frota', empresaTrabalhoId, true)} className="font-semibold underline underline-offset-2">Frota</Link>
                <Link to={comContextoEmpresa('/mesa-frete', empresaTrabalhoId, true)} className="font-semibold underline underline-offset-2">Mesa de Frete</Link>
                <Link to={comContextoEmpresa('/relatorios/viagens', empresaTrabalhoId, true)} className="font-semibold underline underline-offset-2">Fretes</Link>
                <Link to={`/painel-administrativo/usuarios?empresa_id=${empresaTrabalhoId}`} className="font-semibold underline underline-offset-2">Usuários</Link>
                <Link to={comContextoEmpresa('/configuracoes', empresaTrabalhoId, true)} className="font-semibold underline underline-offset-2">Configurações</Link>
              </nav>
            )}
            <span className="ml-auto flex items-center gap-3">
              {empresaTrabalhoId && (
                <Link to={`/painel-administrativo/empresas/${empresaTrabalhoId}`} className="font-semibold underline underline-offset-2">Voltar à subpágina da empresa</Link>
              )}
              <Link to={location.pathname} className="font-semibold underline underline-offset-2">Sair do modo de trabalho</Link>
            </span>
          </div>
        )}
        {/* Cabeçalho Superior */}
        <header className="cabecalho-superior-matopiba h-16 flex items-center justify-between px-3 md:px-6 z-10" style={{ background: 'var(--tema-menu, #ffffff)' }}>
          <CabecalhoSaudacao />
          <OperationalContextSelector />
          <div className="flex items-center gap-3 ml-auto">
            {can('fleet.view') && user?.is_super_admin !== true && (
              <CentralPendencias
                canManage={can('fleet.manage')}
                canConfigureSla={can('pendencias.sla.manage')}
                onResolver={(code) => navigate(`/frota?pendencia=${encodeURIComponent(code)}`)}
              />
            )}
            <NotificacoesDropdown />
            <div className="relative" ref={dropdownRef}>
            <button
              ref={avatarBotaoRef}
              type="button"
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              aria-haspopup="menu"
              aria-expanded={isDropdownOpen}
              aria-label={`Menu do usuário: ${user?.nome || 'Usuário'}`}
              className="avatar-header-botao flex min-h-11 items-center gap-2.5 rounded-full px-1.5 py-1"
            >
              <span
                className="avatar-header-foto grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full text-sm font-extrabold"
                style={{ background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)' }}
                aria-hidden="true"
              >
                {user?.fotoUrl ? (
                  <img src={user.fotoUrl} alt="" className="h-full w-full object-cover" />
                ) : iniciais}
              </span>
              <span className="avatar-header-nome hidden max-w-40 truncate text-sm font-semibold min-[480px]:block" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
                {user?.nome || 'Usuário'}
              </span>
              <ChevronDown size={16} aria-hidden="true" className={`shrink-0 transition-transform ${isDropdownOpen ? 'rotate-180' : ''}`} style={{ color: 'var(--tema-texto-suave, #57503f)' }} />
            </button>

            {/* Menu do usuário */}
            {isDropdownOpen && (
              <div
                role="menu"
                aria-label="Menu do usuário"
                className="absolute right-0 z-30 mt-2 w-64 max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border p-1.5 shadow-xl animate-fade-in-down"
                style={{ background: 'var(--tema-card, #ffffff)', borderColor: 'var(--tema-card-borda, #ddd6c6)' }}
              >
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <span className="avatar-header-foto grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full text-sm font-extrabold"
                    style={{ background: 'var(--tema-botao, #185428)', color: 'var(--tema-botao-texto, #ffffff)' }} aria-hidden="true">
                    {user?.fotoUrl ? <img src={user.fotoUrl} alt="" className="h-full w-full object-cover" /> : iniciais}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-bold" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>{user?.nome || 'Usuário'}</span>
                    <span className="block truncate text-xs" style={{ color: 'var(--tema-texto-suave, #57503f)' }} title={user?.email || ''}>{user?.email}</span>
                  </span>
                </div>
                <div className="my-1 border-t" style={{ borderColor: 'var(--tema-borda, #ddd6c6)' }} />
                <button
                  type="button" role="menuitem"
                  onClick={() => { setIsDropdownOpen(false); navigate('/configuracoes?aba=perfil'); }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors"
                  style={{ color: 'var(--tema-texto, #1c2b22)' }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--tema-sidebar-hover, #f4f8f4)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                >
                  <UserCog size={17} aria-hidden="true" />
                  <span>Editar perfil</span>
                </button>
                <button
                  type="button" role="menuitem"
                  onClick={handleLogout}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-red-600 transition-colors hover:bg-red-50"
                >
                  <LogOut size={17} aria-hidden="true" />
                  <span>Sair do sistema</span>
                </button>
              </div>
            )}
            </div>
          </div>
        </header>

        {/* Banner forte: contrato obrigatório pendente. Conduz para Faturas / Regularização.
            As escritas operacionais já são bloqueadas no backend (gate). */}
        {trialAtivo && !pendenciaObrigatoria && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-4 md:px-8 py-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
              <div className="flex items-start gap-2 text-emerald-800 flex-1">
                <FileSignature size={18} className="shrink-0 mt-0.5" />
                <p className="text-sm font-medium">
                  {assinaturaPendente
                    ? 'Sua contratação está iniciada. Finalize a assinatura quando quiser; seu teste segue ativo normalmente.'
                    : `Seu teste gratuito está ativo${dataTrial ? ` até ${dataTrial}` : ''}${typeof diasRestantes === 'number' ? `, com ${diasRestantes} dia${diasRestantes === 1 ? '' : 's'} restante${diasRestantes === 1 ? '' : 's'}` : ''}.`}
                </p>
              </div>
              {avisoContratacao && <div className="text-xs font-medium text-amber-700">{avisoContratacao}</div>}
              {assinaturaPendente && (
                <button
                  onClick={() => navigate('/minhas-faturas?aba=contratacao')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold px-4 py-2 shrink-0"
                >
                  <FileSignature size={16} /> Finalizar contratação
                </button>
              )}
              {podeContratar && (
                <button
                  onClick={iniciarContratacao}
                  disabled={acaoContratacao}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold px-4 py-2 shrink-0"
                >
                  <FileSignature size={16} /> {acaoContratacao ? 'Iniciando...' : 'Contratar agora'}
                </button>
              )}
            </div>
          </div>
        )}

        {trialExpirado && !pendenciaObrigatoria && (
          <div className="bg-amber-50 border-b border-amber-300 px-4 md:px-8 py-3">
            <div className="flex flex-col lg:flex-row lg:items-center gap-2 lg:gap-4">
              <div className="flex items-start gap-2 text-amber-800 flex-1">
                <AlertTriangle size={18} className="shrink-0 mt-0.5" />
                <p className="text-sm font-medium">Seu período de teste terminou.</p>
              </div>
              {avisoContratacao && <div className="text-xs font-medium text-amber-700">{avisoContratacao}</div>}
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  onClick={iniciarContratacao}
                  disabled={acaoContratacao}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-sm font-semibold px-4 py-2 shrink-0"
                >
                  <FileSignature size={16} /> Continuar com o Matopiba Log
                </button>
                {podeDeclinar && (
                  <button
                    onClick={naoContinuar}
                    disabled={acaoContratacao}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-800 text-sm font-semibold px-4 py-2 shrink-0"
                  >
                    Não continuar
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* S1-HIGH-02 — esta copy era escrita à mão aqui, em paralelo à de
            MinhasFaturas, e as duas explicavam o MESMO fato de formas diferentes.
            Agora ambas derivam de `resolverEstadoComercial`; muda só o tamanho.
            §11: "formalizar a continuidade comercial" escondia o efeito operacional
            — a copy nova diz que ações podem ficar restritas, sem exagerar
            (leitura nunca é bloqueada pelo backend). */}
        {pendenciaObrigatoria && (
          <div className="bg-amber-50 border-b border-amber-300 px-4 md:px-8 py-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
              <div className="flex items-start gap-2 text-amber-800 flex-1">
                <AlertTriangle size={18} className="shrink-0 mt-0.5" />
                <p className="text-sm font-medium">
                  {copyComercial(
                    resolverEstadoComercial({ contratoPendente: true }),
                    'global',
                  ).texto}
                </p>
              </div>
              <button
                onClick={() => navigate('/minhas-faturas?aba=contratacao')}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold px-4 py-2 shrink-0"
              >
                <FileSignature size={16} /> Assinar contrato
              </button>
            </div>
          </div>
        )}

        {/* Área Principal de Conteúdo */}
        <main className="flex-1 overflow-auto p-4 md:p-8">
          {/* Suspense DENTRO do Layout: sidebar/cabeçalho permanecem enquanto o
              chunk da página carrega; só o conteúdo mostra skeleton. */}
          {/* ErrorBoundary por rota: erro numa página mostra a tela de erro
              só no conteúdo (sidebar/cabeçalho ficam) e limpa ao trocar de
              página — nunca página em branco derrubando o painel inteiro. */}
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<CarregandoRota />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Copiloto Operacional (AI V1) — read-only; não bloqueia a navegação. */}
      <AiCopilot />
    </div>
  );
};
