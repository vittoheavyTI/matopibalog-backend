import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, ClipboardList, FileText, LayoutDashboard, Menu, Truck, X } from 'lucide-react';
import { usePortalAuth } from './PortalAuthContext';
import portalApi, { mensagemDeErro } from './portalApi';
import { CampoSenha, FOCO, FOCO_CLARO } from './PortalUI';

// Inatividade IGUAL ao painel (SessionTimeoutWatcher): 30 min, aviso 2 min
// antes, atividade durante o aviso não renova sozinha.
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const WARNING_BEFORE_MS = 2 * 60 * 1000;
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'] as const;

type Notificacao = { chave: string; titulo: string; mensagem: string; request_id: string; em: string | null; acao: string };
type Pendencia = { request_id: string; reference_code: string; cargo_name: string; status_rotulo: string };

// Shell do Portal do Embarcador na MESMA estrutura visual do painel interno
// (decisão de Jordão, 2026-12-22): sidebar verde-sálvia flutuante com
// logomarca ML, seções com ícones, item ativo com filete dourado, barra
// superior em cartão claro com saudação/data, Pendências, sino e avatar.
// Só muda o conteúdo permitido: nenhum menu interno da transportadora.
const ITENS = [
  { para: '/portal/embarcador', rotulo: 'Início', fim: true, Icone: LayoutDashboard },
  { para: '/portal/embarcador/pedidos', rotulo: 'Pedidos', fim: false, Icone: ClipboardList },
  { para: '/portal/embarcador/transportes', rotulo: 'Transportes', fim: false, Icone: Truck },
  { para: '/portal/embarcador/documentos', rotulo: 'Documentos', fim: false, Icone: FileText },
];

function saudacao() {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}
function iniciais(nome?: string | null) {
  return (nome || 'Embarcador').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
}

export default function PortalLayout() {
  const { usuario, embarcador, transportadoras, transportadoraAtiva, selecionarTransportadora, sair, renovarSePreciso, trocarSenha } = usePortalAuth();
  const [menuAberto, setMenuAberto] = useState(false);
  const [contaAberta, setContaAberta] = useState(false);
  const [logo] = useState<string | null>(() => {
    try { return localStorage.getItem('matopibalog_logo') || localStorage.getItem('matopibalog_login_logo'); } catch { return null; }
  });
  const contaRef = useRef<HTMLDivElement>(null);
  const [painelAberto, setPainelAberto] = useState<'sino' | 'pendencias' | null>(null);
  const [notificacoes, setNotificacoes] = useState<Notificacao[]>([]);
  const [pendencias, setPendencias] = useState<Pendencia[]>([]);
  const [avisoIdle, setAvisoIdle] = useState(false);
  const [segundosIdle, setSegundosIdle] = useState(WARNING_BEFORE_MS / 1000);
  const [trocandoSenha, setTrocandoSenha] = useState(false);
  const [senhaAtual, setSenhaAtual] = useState('');
  const [senhaNova, setSenhaNova] = useState('');
  const [erroSenha, setErroSenha] = useState<string | null>(null);
  const [okSenha, setOkSenha] = useState(false);
  const timersRef = useRef<{ aviso?: ReturnType<typeof setTimeout>; sair?: ReturnType<typeof setTimeout>; conta?: ReturnType<typeof setInterval> }>({});
  const avisoAtivoRef = useRef(false);
  const ultimaAtividadeRef = useRef(0);
  const navigate = useNavigate();
  const primeiroNome = (usuario?.nome || embarcador?.nome || '').split(/\s+/)[0];
  const dataHoje = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  useEffect(() => {
    const fechar = (e: MouseEvent) => {
      if (!contaRef.current?.contains(e.target as Node)) setContaAberta(false);
      if (!(e.target as HTMLElement).closest('[data-portal-painel]')) setPainelAberto(null);
    };
    document.addEventListener('mousedown', fechar);
    return () => document.removeEventListener('mousedown', fechar);
  }, []);

  const encerrar = useCallback(async () => {
    await sair();
    navigate('/login', { replace: true });
  }, [sair, navigate]);

  // Sino e Pendências REAIS: eventos/decisões do servidor, escopados pela
  // transportadora ativa. Recarrega ao trocar de transportadora e a cada
  // minuto (polling, como o painel).
  const carregarAlertas = useCallback(async () => {
    const params = transportadoras.length > 1 && transportadoraAtiva
      ? { relationship_id: transportadoraAtiva.relationship_id } : undefined;
    try {
      const [n, p] = await Promise.all([
        portalApi.get('/portal/embarcador/notificacoes', { params }),
        portalApi.get('/portal/embarcador/pendencias', { params }),
      ]);
      setNotificacoes(n.data.notificacoes || []);
      setPendencias(p.data.pendencias || []);
    } catch { /* 401 volta ao login pelo interceptor; resto mantém o último estado */ }
  }, [transportadoraAtiva, transportadoras.length]);

  useEffect(() => {
    void carregarAlertas();
    const id = setInterval(() => { void carregarAlertas(); }, 60 * 1000);
    return () => clearInterval(id);
  }, [carregarAlertas]);

  // "Visto" do sino: sem tabela de notificações, guardamos as chaves vistas
  // por usuário neste navegador; evento novo = chave nova = não lido.
  const chaveVistas = `matopibalog_portal_notif_vistas_${usuario?.id || ''}`;
  const [vistas, setVistas] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(chaveVistas) || '[]'); } catch { return []; }
  });
  const naoLidas = notificacoes.filter((n) => !vistas.includes(n.chave)).length;
  function abrirSino() {
    setPainelAberto((v) => (v === 'sino' ? null : 'sino'));
    // P1-4: acumula, nunca substitui — a lista atual é só o contexto ativo;
    // substituir apagava o "visto" de outra transportadora e a notificação
    // já tratada reabria como não lida ao trocar de contexto/reconectar.
    const acumuladas = [...new Set([...vistas, ...notificacoes.map((n) => n.chave)])].slice(-200);
    setVistas(acumuladas);
    try { localStorage.setItem(chaveVistas, JSON.stringify(acumuladas)); } catch { /* ignora */ }
  }

  // Watcher de inatividade + renovação deslizante na atividade.
  useEffect(() => {
    const limpar = () => {
      if (timersRef.current.aviso) clearTimeout(timersRef.current.aviso);
      if (timersRef.current.sair) clearTimeout(timersRef.current.sair);
      if (timersRef.current.conta) clearInterval(timersRef.current.conta);
    };
    const agendar = () => {
      avisoAtivoRef.current = false;
      setAvisoIdle(false);
      limpar();
      timersRef.current.aviso = setTimeout(() => {
        avisoAtivoRef.current = true;
        setSegundosIdle(WARNING_BEFORE_MS / 1000);
        setAvisoIdle(true);
        timersRef.current.conta = setInterval(() => setSegundosIdle((v) => Math.max(0, v - 1)), 1000);
      }, IDLE_TIMEOUT_MS - WARNING_BEFORE_MS);
      timersRef.current.sair = setTimeout(() => { void encerrar(); }, IDLE_TIMEOUT_MS);
    };
    const aoMexer = () => {
      if (avisoAtivoRef.current) return;
      const agora = Date.now();
      if (agora - ultimaAtividadeRef.current < 1000) return;
      ultimaAtividadeRef.current = agora;
      void renovarSePreciso();
      agendar();
    };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, aoMexer, { passive: true }));
    agendar();
    return () => { ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, aoMexer)); limpar(); };
  }, [encerrar, renovarSePreciso]);

  async function enviarTrocaSenha() {
    setErroSenha(null); setOkSenha(false);
    try {
      await trocarSenha(senhaAtual, senhaNova);
      setSenhaAtual(''); setSenhaNova(''); setOkSenha(true);
    } catch (e) {
      setErroSenha(mensagemDeErro(e, 'Não foi possível trocar a senha.'));
    }
  }

  // Mesmas classes do Sidebar.tsx do painel: contorno/alto-relevo, hover,
  // ativo com fundo forte + filete dourado e raio do tema vêm de
  // .sidebar-link-matopiba / .sidebar-link-ativo-matopiba (index.css),
  // incluindo o alto-relevo opcional do tema (data-sidebar-alto-relevo).
  const classeItem = ({ isActive }: { isActive: boolean }) =>
    `sidebar-link-matopiba flex min-h-11 items-center gap-3 px-3 py-2 text-sm font-medium outline-none transition-[background-color,color,transform] duration-200 focus-visible:ring-2 focus-visible:ring-green-600/60 motion-reduce:transition-none ${isActive ? 'sidebar-link-ativo-matopiba' : ''}`;

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-center px-4 pb-3 pt-5">
        {logo
          ? <img src={logo} alt="Matopiba Log" className="max-h-20 max-w-full object-contain" />
          : <span aria-label="Matopiba Log" className="grid h-14 w-20 place-items-center rounded-lg bg-[#8fae4c] text-2xl font-extrabold tracking-tight text-[#124a2e]">ML</span>}
      </div>
      <nav aria-label="Navegação do portal" className="flex-1 overflow-y-auto px-3.5 py-2.5">
        <p className="sidebar-titulo-matopiba select-none px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.09em]" style={{ color: 'var(--tema-sidebar-titulo-texto, #d8dcc8)', background: 'var(--tema-sidebar-titulo-fundo, transparent)', borderRadius: 'var(--tema-sidebar-raio, 6px)' }}>Operação</p>
        <ul className="space-y-1">
          {ITENS.map(({ para, rotulo, fim, Icone }) => (
            <li key={para}>
              <NavLink to={para} end={fim} className={classeItem} style={{ borderRadius: 'var(--tema-sidebar-raio, 6px)' }} onClick={() => setMenuAberto(false)}>
                <Icone size={20} strokeWidth={1.8} aria-hidden="true" className="flex-shrink-0" />
                <span className="flex-1">{rotulo}</span>
              </NavLink>
            </li>
          ))}
        </ul>
        {transportadoras.length > 1 && (
          <label className="mt-5 block px-3 text-xs text-[#e6e2cf]">
            Transportadora
            <select
              className={`mt-1 w-full truncate rounded-lg border border-[#71806f] bg-[#175c3a] px-2 py-2 text-sm text-white ${FOCO}`}
              value={transportadoraAtiva?.relationship_id || ''}
              onChange={(e) => selecionarTransportadora(e.target.value)}
              aria-label="Selecionar transportadora"
            >
              {transportadoras.map((t) => <option key={t.relationship_id} value={t.relationship_id}>{t.nome}</option>)}
            </select>
          </label>
        )}
      </nav>
      <p className="truncate px-5 pb-4 text-xs text-[#d8dcc8]" title={embarcador?.nome}>Portal do Embarcador{embarcador?.nome ? ` · ${embarcador.nome}` : ''}</p>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#e9e1cf] text-[#243128] md:flex">
      <aside className="sidebar-matopiba sticky top-0 hidden h-[calc(100dvh-20px)] w-[232px] shrink-0 overflow-hidden rounded-xl border border-[var(--tema-sidebar-borda,#71806f)] bg-[var(--tema-sidebar-fundo,#4e6253)] shadow-lg md:m-2.5 md:block">
        {sidebar}
      </aside>
      {menuAberto && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setMenuAberto(false)}>
          <aside className="sidebar-matopiba m-2.5 h-[calc(100dvh-20px)] w-[232px] overflow-hidden rounded-xl border border-[var(--tema-sidebar-borda,#71806f)] bg-[var(--tema-sidebar-fundo,#4e6253)] shadow-lg" onClick={(e) => e.stopPropagation()}>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <header className="m-2.5 flex items-center gap-3 rounded-xl border border-[#d8cdb4] bg-[#fffcf4] px-4 py-3 shadow-sm sm:px-5">
          <button type="button" className={`rounded-lg p-2 hover:bg-[#e9e1cf] md:hidden ${FOCO_CLARO}`}
            aria-label={menuAberto ? 'Fechar menu' : 'Abrir menu'} aria-expanded={menuAberto}
            onClick={() => setMenuAberto((v) => !v)}>
            {menuAberto ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-bold leading-tight">{saudacao()}{primeiroNome ? `, ${primeiroNome}` : ''}</p>
            <p className="truncate text-xs capitalize text-[#5c6a5f]">{dataHoje}</p>
          </div>
          <div className="relative" data-portal-painel>
            <button type="button" onClick={() => setPainelAberto((v) => (v === 'pendencias' ? null : 'pendencias'))}
              aria-expanded={painelAberto === 'pendencias'} aria-haspopup="true"
              className={`hidden items-center gap-2 rounded-full bg-[#243128] px-4 py-2 text-sm font-semibold text-white hover:bg-[#334239] sm:flex ${FOCO_CLARO}`}>
              <ClipboardList size={16} aria-hidden="true" /> Pendências
              {pendencias.length > 0 && (
                <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#c9a227] px-1 text-[11px] font-bold text-[#243128]">{pendencias.length}</span>
              )}
            </button>
            {painelAberto === 'pendencias' && (
              <div className="absolute right-0 z-30 mt-2 w-80 max-w-[85vw] rounded-xl border border-[#d8cdb4] bg-[#fffcf4] p-2 shadow-lg">
                <p className="px-3 py-2 text-sm font-semibold">Aguardando sua ação</p>
                {pendencias.length === 0
                  ? <p className="px-3 pb-3 text-sm text-[#5c6a5f]">Nenhuma pendência. Nada aguarda ação sua agora.</p>
                  : pendencias.map((p) => (
                    <Link key={p.request_id} to={`/portal/embarcador/pedidos/${p.request_id}?acao=corrigir`}
                      onClick={() => setPainelAberto(null)}
                      className={`block rounded-lg px-3 py-2 hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
                      <span className="block text-sm font-medium">{p.reference_code} · {p.cargo_name}</span>
                      <span className="block text-xs text-[#5c6a5f]">{p.status_rotulo} — corrigir pedido</span>
                    </Link>
                  ))}
              </div>
            )}
          </div>
          <div className="relative" data-portal-painel>
            <button type="button" onClick={abrirSino} aria-expanded={painelAberto === 'sino'} aria-haspopup="true"
              aria-label={naoLidas > 0 ? `Notificações, ${naoLidas} não lidas` : 'Notificações'}
              className={`relative grid h-10 w-10 place-items-center rounded-full hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
              <Bell size={20} aria-hidden="true" />
              {naoLidas > 0 && (
                <span className="absolute right-0.5 top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-red-700 px-1 text-[11px] font-bold text-white">{naoLidas}</span>
              )}
            </button>
            {painelAberto === 'sino' && (
              <div className="absolute right-0 z-30 mt-2 w-80 max-w-[85vw] rounded-xl border border-[#d8cdb4] bg-[#fffcf4] p-2 shadow-lg">
                <p className="px-3 py-2 text-sm font-semibold">Notificações</p>
                {notificacoes.length === 0
                  ? <p className="px-3 pb-3 text-sm text-[#5c6a5f]">Nenhuma notificação ainda. Decisões da transportadora aparecem aqui.</p>
                  : notificacoes.slice(0, 10).map((n) => (
                    <Link key={n.chave} to={`/portal/embarcador/pedidos/${n.request_id}`}
                      onClick={() => setPainelAberto(null)}
                      className={`block rounded-lg px-3 py-2 hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
                      <span className="block text-sm font-medium">{n.titulo}</span>
                      <span className="block text-xs text-[#5c6a5f]">{n.mensagem}</span>
                    </Link>
                  ))}
              </div>
            )}
          </div>
          <div className="relative" ref={contaRef}>
            <button type="button" onClick={() => setContaAberta((v) => !v)} aria-expanded={contaAberta} aria-haspopup="menu"
              className={`flex items-center gap-2 rounded-full py-1 pl-1 pr-2 hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
              <span aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-full bg-[#175c3a] text-xs font-bold text-white ring-2 ring-[#c9a227]">
                {iniciais(usuario?.nome || embarcador?.nome)}
              </span>
              <span className="hidden max-w-[10rem] truncate text-sm font-medium lg:inline">{usuario?.nome || embarcador?.nome}</span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            {contaAberta && (
              <div role="menu" className="absolute right-0 z-30 mt-2 w-56 rounded-xl border border-[#d8cdb4] bg-[#fffcf4] p-2 shadow-lg">
                <p className="truncate px-3 py-2 text-sm font-semibold">{usuario?.nome}</p>
                <p className="truncate px-3 pb-2 text-xs text-[#5c6a5f]">{usuario?.email}</p>
                <button type="button" role="menuitem" onClick={() => { setContaAberta(false); setTrocandoSenha(true); }}
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
                  Trocar senha
                </button>
                <button type="button" role="menuitem" onClick={() => { void encerrar(); }}
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
                  Sair
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="mx-auto w-full max-w-5xl px-4 pb-8 pt-2 sm:px-6">
          <Outlet />
        </main>
      </div>
      {avisoIdle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="alertdialog" aria-label="Sessão prestes a expirar">
          <div className="w-full max-w-md rounded-2xl bg-[#fffcf4] shadow-2xl">
            <div className="border-b border-[#e3dac4] px-6 py-5">
              <h2 className="text-lg font-bold">Sessão prestes a expirar</h2>
            </div>
            <p className="px-6 py-5 text-sm text-[#5c6a5f]">
              Sua sessão expirará em <span className="font-semibold text-[#243128]">{Math.floor(segundosIdle / 60)}:{String(segundosIdle % 60).padStart(2, '0')}</span> por inatividade.
            </p>
            <div className="flex flex-col-reverse gap-2 bg-[#f2ead8] px-6 py-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => { void encerrar(); }}
                className={`rounded-lg px-4 py-2 text-sm font-bold text-[#5c6a5f] hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>Sair agora</button>
              <button type="button" onClick={() => { avisoAtivoRef.current = false; setAvisoIdle(false); ultimaAtividadeRef.current = 0; window.dispatchEvent(new Event('mousemove')); }}
                className={`rounded-lg bg-[#175c3a] px-4 py-2 text-sm font-bold text-white hover:bg-[#124a2e] ${FOCO_CLARO}`}>Continuar conectado</button>
            </div>
          </div>
        </div>
      )}
      {trocandoSenha && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#fffcf4] p-6 shadow-2xl">
            <h2 className="text-lg font-bold">Trocar senha</h2>
            <p className="mt-1 text-sm text-[#5c6a5f]">Ao trocar, as outras sessões do portal são encerradas.</p>
            <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void enviarTrocaSenha(); }}>
              <div><label className="block text-xs font-bold uppercase text-[#5c6a5f]" htmlFor="portal-usuario">Conta</label><input id="portal-usuario" name="username" type="email" autoComplete="username" readOnly value={usuario?.email || ''} className="mt-1 w-full rounded-lg border border-[#d8cdb4] bg-white px-3 py-2 text-sm" /></div>
              <CampoSenha id="portal-senha-atual" rotulo="Senha atual" autoComplete="current-password" valor={senhaAtual} aoMudar={setSenhaAtual} />
              <CampoSenha id="portal-senha-nova" rotulo="Nova senha" autoComplete="new-password" valor={senhaNova} aoMudar={setSenhaNova} />
            </form>
            {erroSenha && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{erroSenha}</p>}
            {okSenha && <p className="mt-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">Senha trocada. As outras sessões foram encerradas.</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setTrocandoSenha(false)}
                className={`rounded-lg px-4 py-2 text-sm font-bold text-[#5c6a5f] hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>Fechar</button>
              <button type="button" onClick={() => { void enviarTrocaSenha(); }}
                className={`rounded-lg bg-[#175c3a] px-4 py-2 text-sm font-bold text-white hover:bg-[#124a2e] ${FOCO_CLARO}`}>Trocar senha</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
