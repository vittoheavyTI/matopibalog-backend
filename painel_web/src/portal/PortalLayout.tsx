import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, ClipboardList, FileText, LayoutDashboard, Menu, Truck, X } from 'lucide-react';
import { usePortalAuth } from './PortalAuthContext';
import { FOCO, FOCO_CLARO } from './PortalUI';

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
  const { usuario, embarcador, transportadoras, transportadoraAtiva, selecionarTransportadora, sair } = usePortalAuth();
  const [menuAberto, setMenuAberto] = useState(false);
  const [contaAberta, setContaAberta] = useState(false);
  const [logo] = useState<string | null>(() => {
    try { return localStorage.getItem('matopibalog_logo') || localStorage.getItem('matopibalog_login_logo'); } catch { return null; }
  });
  const contaRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const primeiroNome = (usuario?.nome || embarcador?.nome || '').split(/\s+/)[0];
  const dataHoje = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  useEffect(() => {
    const fechar = (e: MouseEvent) => { if (!contaRef.current?.contains(e.target as Node)) setContaAberta(false); };
    document.addEventListener('mousedown', fechar);
    return () => document.removeEventListener('mousedown', fechar);
  }, []);

  function encerrar() { sair(); navigate('/portal/embarcador/entrar', { replace: true }); }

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
          <NavLink to="/portal/embarcador/pedidos"
            className={`hidden items-center gap-2 rounded-full bg-[#243128] px-4 py-2 text-sm font-semibold text-white hover:bg-[#334239] sm:flex ${FOCO_CLARO}`}>
            <ClipboardList size={16} aria-hidden="true" /> Pendências
          </NavLink>
          <NavLink to="/portal/embarcador/pedidos" aria-label="Pedidos e pendências"
            className={`grid h-10 w-10 place-items-center rounded-full hover:bg-[#e9e1cf] ${FOCO_CLARO}`}>
            <Bell size={20} aria-hidden="true" />
          </NavLink>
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
                <button type="button" role="menuitem" onClick={encerrar}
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
    </div>
  );
}
