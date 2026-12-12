import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, X, Pencil, Trash2, Copy, RotateCcw, Check, GripVertical,
  LayoutDashboard, Clock, BarChart3, LineChart, PieChart, Gauge, ListOrdered, Hash,
} from 'lucide-react';
import api from '../api';
import { usePermissions } from '../hooks/usePermissions';
import { useAuth } from '../contexts/AuthContext';
import type { PeriodoPendencias } from './PendenciasDashboardCards';

// Dashboard editável fácil (super-admin e gestores): biblioteca de modelos em
// overlay, escolher dado + título, arrastar para posicionar numa grade de 12
// colunas, redimensionar pelo canto, editar/duplicar/remover e restaurar.
// Layout salvo por usuário+empresa neste navegador. Sem complexidade: os
// widgets mostram dados reais já existentes e clicam para a resolução.

export type TipoWidget =
  | 'contador' | 'contador-cor' | 'relogio-analogico' | 'relogio-digital'
  | 'barras' | 'linha' | 'donut' | 'medidor' | 'lista';

export type MetricaId =
  | 'pendencias-abertas' | 'sla-vencido' | 'vencem-7-dias' | 'agendadas-adiadas'
  | 'motoristas-em-viagem' | 'motoristas-bloqueados' | 'empresas-em-frete' | 'relogio';

export interface WidgetDash {
  id: string;
  tipo: TipoWidget;
  metrica: MetricaId;
  titulo: string;
  cor: string;
  x: number; y: number; w: number; h: number;
}

const COLUNAS = 12;
const ALTURA_LINHA = 76;

export const METRICAS: { id: MetricaId; label: string; periodo?: PeriodoPendencias }[] = [
  { id: 'pendencias-abertas', label: 'Pendências abertas', periodo: 'todas' },
  { id: 'sla-vencido', label: 'SLA vencido', periodo: 'hoje' },
  { id: 'vencem-7-dias', label: 'Vencem em até 7 dias', periodo: 'semana' },
  { id: 'agendadas-adiadas', label: 'Agendadas ou adiadas', periodo: 'mes' },
  { id: 'motoristas-em-viagem', label: 'Motoristas em viagem' },
  { id: 'motoristas-bloqueados', label: 'Motoristas bloqueados' },
  { id: 'empresas-em-frete', label: 'Empresas em frete' },
  { id: 'relogio', label: 'Relógio (hora atual)' },
];

export const MODELOS: { tipo: TipoWidget; label: string; descricao: string; Icon: typeof Hash; w: number; h: number; colorido: boolean }[] = [
  { tipo: 'contador', label: 'Contador discreto', descricao: 'Número grande, limpo, no tema', Icon: Hash, w: 3, h: 2, colorido: false },
  { tipo: 'contador-cor', label: 'Contador colorido', descricao: 'Fundo de cor forte, número em destaque', Icon: Hash, w: 3, h: 2, colorido: true },
  { tipo: 'relogio-analogico', label: 'Relógio analógico', descricao: 'Ponteiros ao vivo', Icon: Clock, w: 3, h: 3, colorido: false },
  { tipo: 'relogio-digital', label: 'Relógio digital', descricao: 'Hora e data grandes', Icon: Clock, w: 3, h: 2, colorido: true },
  { tipo: 'barras', label: 'Gráfico de barras', descricao: 'Compara os indicadores do grupo', Icon: BarChart3, w: 6, h: 3, colorido: true },
  { tipo: 'linha', label: 'Gráfico de linha', descricao: 'Tendência dos indicadores do grupo', Icon: LineChart, w: 6, h: 3, colorido: false },
  { tipo: 'donut', label: 'Gráfico de rosca', descricao: 'Participação de cada indicador', Icon: PieChart, w: 4, h: 3, colorido: true },
  { tipo: 'medidor', label: 'Medidor', descricao: 'Valor em arco, estilo velocímetro', Icon: Gauge, w: 3, h: 3, colorido: false },
  { tipo: 'lista', label: 'Lista ordenada', descricao: 'Indicadores do grupo em ranking', Icon: ListOrdered, w: 4, h: 3, colorido: false },
];

const CORES = ['#185428', '#0e7490', '#b45309', '#b42318', '#6d28d9', '#be185d', '#334155', '#65a30d'];

export const layoutPadrao = (): WidgetDash[] => [
  { id: 'padrao-1', tipo: 'contador-cor', metrica: 'pendencias-abertas', titulo: 'Pendências abertas', cor: CORES[0], x: 0, y: 0, w: 3, h: 2 },
  { id: 'padrao-2', tipo: 'contador', metrica: 'sla-vencido', titulo: 'SLA vencido', cor: CORES[3], x: 3, y: 0, w: 3, h: 2 },
  { id: 'padrao-3', tipo: 'contador', metrica: 'vencem-7-dias', titulo: 'Vencem em até 7 dias', cor: CORES[2], x: 6, y: 0, w: 3, h: 2 },
  { id: 'padrao-4', tipo: 'contador', metrica: 'agendadas-adiadas', titulo: 'Agendadas ou adiadas', cor: CORES[1], x: 9, y: 0, w: 3, h: 2 },
  { id: 'padrao-5', tipo: 'barras', metrica: 'pendencias-abertas', titulo: 'Pendências e SLA', cor: CORES[0], x: 0, y: 2, w: 6, h: 3 },
  { id: 'padrao-6', tipo: 'relogio-analogico', metrica: 'relogio', titulo: 'Agora', cor: CORES[0], x: 6, y: 2, w: 3, h: 3 },
  { id: 'padrao-7', tipo: 'contador', metrica: 'motoristas-em-viagem', titulo: 'Motoristas em viagem', cor: CORES[1], x: 9, y: 2, w: 3, h: 2 },
];

const colide = (a: WidgetDash, b: WidgetDash) =>
  a.id !== b.id && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const posicaoLivre = (widgets: WidgetDash[], w: number, h: number) => {
  for (let y = 0; y < 60; y++) {
    for (let x = 0; x <= COLUNAS - w; x++) {
      const cand = { id: '__novo__', x, y, w, h } as WidgetDash;
      if (!widgets.some((o) => colide(cand, o))) return { x, y };
    }
  }
  return { x: 0, y: widgets.reduce((m, o) => Math.max(m, o.y + o.h), 0) };
};

interface Props {
  motoristasEmViagem: number;
  motoristasBloqueados: number;
  empresasEmFrete: number;
  refreshKey?: number;
  onAbrirPendencias: (periodo: PeriodoPendencias) => void;
}

export const DashboardEditavel: React.FC<Props> = ({
  motoristasEmViagem, motoristasBloqueados, empresasEmFrete, refreshKey = 0, onAbrirPendencias,
}) => {
  const { can, isSuper } = usePermissions();
  const { user } = useAuth();
  const podeEditar = isSuper || can('fleet.manage');
  const chave = `matopiba-dashboard-layout-v1:${user?.empresa_id || 'global'}:${user?.uid || user?.email || 'anon'}`;

  const [widgets, setWidgets] = useState<WidgetDash[]>(() => {
    try {
      const salvo = localStorage.getItem(chave);
      if (salvo) {
        const parsed = JSON.parse(salvo);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch { /* usa padrão */ }
    return layoutPadrao();
  });
  const [editando, setEditando] = useState(false);
  const [biblioteca, setBiblioteca] = useState(false);
  const [rascunho, setRascunho] = useState<{ tipo: TipoWidget; metrica: MetricaId; titulo: string; cor: string } | null>(null);
  const [editandoWidget, setEditandoWidget] = useState<string | null>(null);
  const [pend, setPend] = useState({ abertas: 0, slaVencido: 0, vencemSemana: 0, agendadasAdiadas: 0 });
  const [agora, setAgora] = useState(new Date());
  const [largura, setLargura] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1200));
  useEffect(() => {
    const aoRedimensionar = () => setLargura(window.innerWidth);
    window.addEventListener('resize', aoRedimensionar);
    return () => window.removeEventListener('resize', aoRedimensionar);
  }, []);
  // Celular: 4 colunas (widgets ocupam a largura toda/metade); tablet: 8; desktop: 12.
  const colunasTela = largura < 640 ? 4 : largura < 1024 ? 8 : COLUNAS;
  const escalaX = colunasTela / COLUNAS;
  const gradeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setInterval(() => setAgora(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!can('fleet.view')) return;
    let ativo = true;
    api.get('/fleet/pendencias').then(({ data }) => {
      if (!ativo) return;
      const items: any[] = data?.items || [];
      const limite = Date.now() + 7 * 24 * 60 * 60 * 1000;
      setPend({
        abertas: items.filter((i) => i.status === 'aberta').length,
        slaVencido: items.filter((i) => i.sla_vencido).length,
        vencemSemana: items.filter((i) => i.status === 'aberta' && i.sla_due_at && new Date(i.sla_due_at).getTime() <= limite).length,
        agendadasAdiadas: items.filter((i) => i.status !== 'aberta').length,
      });
    }).catch(() => { /* mantém zeros */ });
    return () => { ativo = false; };
  }, [can, refreshKey]);

  const valores: Record<MetricaId, number> = {
    'pendencias-abertas': pend.abertas,
    'sla-vencido': pend.slaVencido,
    'vencem-7-dias': pend.vencemSemana,
    'agendadas-adiadas': pend.agendadasAdiadas,
    'motoristas-em-viagem': motoristasEmViagem,
    'motoristas-bloqueados': motoristasBloqueados,
    'empresas-em-frete': empresasEmFrete,
    relogio: agora.getHours(),
  };

  const serieDe = (metrica: MetricaId) => {
    const grupoPend: MetricaId[] = ['pendencias-abertas', 'sla-vencido', 'vencem-7-dias', 'agendadas-adiadas'];
    const grupoMot: MetricaId[] = ['motoristas-em-viagem', 'motoristas-bloqueados', 'empresas-em-frete'];
    const grupo = grupoPend.includes(metrica) ? grupoPend : grupoMot;
    return grupo.map((id) => ({
      id,
      label: METRICAS.find((m) => m.id === id)!.label,
      valor: valores[id],
    }));
  };

  const salvar = (lista: WidgetDash[]) => {
    setWidgets(lista);
    try { localStorage.setItem(chave, JSON.stringify(lista)); } catch { /* sem persistência */ }
  };

  const mover = (id: string, patch: Partial<WidgetDash>) => {
    setWidgets((atual) => {
      const alvo = atual.find((w) => w.id === id);
      if (!alvo) return atual;
      const novo = {
        ...alvo, ...patch,
        w: Math.min(COLUNAS, Math.max(2, patch.w ?? alvo.w)),
        h: Math.max(2, patch.h ?? alvo.h),
      };
      novo.x = Math.min(COLUNAS - novo.w, Math.max(0, novo.x));
      novo.y = Math.max(0, novo.y);
      if (atual.some((o) => colide(novo, o))) return atual;
      const lista = atual.map((w) => (w.id === id ? novo : w));
      try { localStorage.setItem(chave, JSON.stringify(lista)); } catch { /* ok */ }
      return lista;
    });
  };

  // Arrastar (mover) e redimensionar pelo canto, com pointer events.
  const iniciarArrasto = (e: React.PointerEvent, widget: WidgetDash, modo: 'mover' | 'redimensionar') => {
    if (!editando) return;
    e.preventDefault();
    e.stopPropagation();
    const larguraGrade = gradeRef.current?.clientWidth || 1200;
    const unidadeX = larguraGrade / COLUNAS;
    const inicioX = e.clientX;
    const inicioY = e.clientY;
    const original = { ...widget };
    const aoMover = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - inicioX) / unidadeX);
      const dy = Math.round((ev.clientY - inicioY) / (ALTURA_LINHA + 12));
      if (modo === 'mover') mover(widget.id, { x: original.x + dx, y: original.y + dy });
      else mover(widget.id, { w: original.w + dx, h: original.h + dy });
    };
    const aoSoltar = () => {
      window.removeEventListener('pointermove', aoMover);
      window.removeEventListener('pointerup', aoSoltar);
    };
    window.addEventListener('pointermove', aoMover);
    window.addEventListener('pointerup', aoSoltar);
  };

  const teclado = (e: React.KeyboardEvent, widget: WidgetDash) => {
    if (!editando) return;
    const passo: Record<string, Partial<WidgetDash>> = e.shiftKey
      ? { ArrowRight: { w: widget.w + 1 }, ArrowLeft: { w: widget.w - 1 }, ArrowDown: { h: widget.h + 1 }, ArrowUp: { h: widget.h - 1 } }
      : { ArrowRight: { x: widget.x + 1 }, ArrowLeft: { x: widget.x - 1 }, ArrowDown: { y: widget.y + 1 }, ArrowUp: { y: widget.y - 1 } };
    if (passo[e.key]) { e.preventDefault(); mover(widget.id, passo[e.key]); }
  };

  const aplicarNovo = () => {
    if (!rascunho) return;
    const modelo = MODELOS.find((m) => m.tipo === rascunho.tipo)!;
    const pos = posicaoLivre(widgets, modelo.w, modelo.h);
    salvar([...widgets, {
      id: `w-${Date.now()}`, tipo: rascunho.tipo, metrica: rascunho.metrica,
      titulo: rascunho.titulo.trim() || METRICAS.find((m) => m.id === rascunho.metrica)!.label,
      cor: rascunho.cor, ...pos, w: modelo.w, h: modelo.h,
    }]);
    setRascunho(null);
    setBiblioteca(false);
    setEditando(true);
  };

  const linhas = useMemo(() => widgets.reduce((m, w) => Math.max(m, w.y + w.h), 2), [widgets]);
  // Em telas estreitas os widgets empilham na ordem (y, x), sem sobreposição.
  const posicoesEmpilhadas = useMemo(() => {
    const mapa = new Map<string, number>();
    let linha = 0;
    [...widgets].sort((a, b) => a.y - b.y || a.x - b.x).forEach((w) => { mapa.set(w.id, linha); linha += w.h; });
    return mapa;
  }, [widgets]);

  const conteudo = (widget: WidgetDash) => {
    const valor = valores[widget.metrica];
    const serie = serieDe(widget.metrica);
    const max = Math.max(1, ...serie.map((s) => s.valor));
    switch (widget.tipo) {
      case 'relogio-analogico': {
        const s = agora.getSeconds() * 6;
        const m = agora.getMinutes() * 6 + agora.getSeconds() * 0.1;
        const h = (agora.getHours() % 12) * 30 + agora.getMinutes() * 0.5;
        return (
          <svg viewBox="0 0 100 100" className="mx-auto h-full max-h-40" role="img" aria-label={`Hora atual ${agora.toLocaleTimeString('pt-BR')}`}>
            <circle cx="50" cy="50" r="46" fill="var(--tema-card)" stroke={widget.cor} strokeWidth="3" />
            {Array.from({ length: 12 }).map((_, i) => (
              <line key={i} x1="50" y1="8" x2="50" y2={i % 3 === 0 ? 15 : 12} stroke="var(--tema-texto-suave)" strokeWidth="2" transform={`rotate(${i * 30} 50 50)`} />
            ))}
            <line x1="50" y1="50" x2="50" y2="26" stroke="var(--tema-texto)" strokeWidth="4" strokeLinecap="round" transform={`rotate(${h} 50 50)`} />
            <line x1="50" y1="50" x2="50" y2="16" stroke="var(--tema-texto)" strokeWidth="3" strokeLinecap="round" transform={`rotate(${m} 50 50)`} />
            <line x1="50" y1="56" x2="50" y2="13" stroke={widget.cor} strokeWidth="1.5" strokeLinecap="round" transform={`rotate(${s} 50 50)`} />
            <circle cx="50" cy="50" r="3" fill={widget.cor} />
          </svg>
        );
      }
      case 'relogio-digital':
        return (
          <div className="flex h-full flex-col items-center justify-center text-white" style={{ background: widget.cor }}>
            <span className="text-4xl font-extrabold tabular-nums">{agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
            <span className="text-xs capitalize opacity-90">{agora.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}</span>
          </div>
        );
      case 'contador-cor':
        return (
          <div className="flex h-full flex-col justify-between p-4 text-white" style={{ background: widget.cor }}>
            <span className="text-xs font-bold uppercase tracking-wide opacity-90">{widget.titulo}</span>
            <span className="text-5xl font-extrabold tabular-nums">{valor}</span>
          </div>
        );
      case 'barras':
        return (
          <div className="flex h-full items-end gap-2 p-4 pt-8">
            {serie.map((s, i) => (
              <div key={s.id} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className="text-xs font-bold tabular-nums">{s.valor}</span>
                <div className="w-full rounded-t-md transition-all" style={{ height: `${Math.max(6, (s.valor / max) * 70)}%`, minHeight: 6, background: CORES[i % CORES.length] }} />
                <span className="w-full truncate text-center text-[10px]" title={s.label}>{s.label}</span>
              </div>
            ))}
          </div>
        );
      case 'linha': {
        const pontos = serie.map((s, i) => `${(i / Math.max(1, serie.length - 1)) * 100},${90 - (s.valor / max) * 75}`).join(' ');
        return (
          <div className="h-full p-4 pt-8">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-[75%] w-full" role="img" aria-label={widget.titulo}>
              <polyline points={pontos} fill="none" stroke={widget.cor} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="flex justify-between text-[10px]">
              {serie.map((s) => <span key={s.id} className="truncate" title={s.label}>{s.label}: <strong>{s.valor}</strong></span>)}
            </div>
          </div>
        );
      }
      case 'donut': {
        const total = Math.max(1, serie.reduce((a, s) => a + s.valor, 0));
        let acumulado = 0;
        const fatias = serie.map((s, i) => {
          const inicio = (acumulado / total) * 360;
          acumulado += s.valor;
          return `${CORES[i % CORES.length]} ${inicio}deg ${(acumulado / total) * 360}deg`;
        }).join(', ');
        return (
          <div className="flex h-full items-center gap-3 p-4 pt-8">
            <div className="aspect-square h-full max-h-28 shrink-0 rounded-full" style={{ background: `conic-gradient(${fatias})` }} role="img" aria-label={widget.titulo} />
            <ul className="min-w-0 space-y-1 text-xs">
              {serie.map((s, i) => (
                <li key={s.id} className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: CORES[i % CORES.length] }} />
                  <span className="truncate">{s.label}</span><strong className="tabular-nums">{s.valor}</strong>
                </li>
              ))}
            </ul>
          </div>
        );
      }
      case 'medidor': {
        const pct = Math.min(1, valor / Math.max(10, max));
        return (
          <div className="flex h-full flex-col items-center justify-center p-4 pt-8">
            <svg viewBox="0 0 100 60" className="w-full max-w-36" role="img" aria-label={`${widget.titulo}: ${valor}`}>
              <path d="M10 55 A42 42 0 0 1 90 55" fill="none" stroke="var(--tema-borda)" strokeWidth="9" strokeLinecap="round" />
              <path d="M10 55 A42 42 0 0 1 90 55" fill="none" stroke={widget.cor} strokeWidth="9" strokeLinecap="round"
                strokeDasharray={`${pct * 132} 132`} />
            </svg>
            <span className="-mt-6 text-3xl font-extrabold tabular-nums">{valor}</span>
          </div>
        );
      }
      case 'lista':
        return (
          <ol className="h-full space-y-2 overflow-auto p-4 pt-9 text-sm">
            {[...serie].sort((a, b) => b.valor - a.valor).map((s, i) => (
              <li key={s.id} className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ background: widget.cor }}>{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <strong className="tabular-nums">{s.valor}</strong>
              </li>
            ))}
          </ol>
        );
      default:
        return (
          <div className="flex h-full flex-col justify-between p-4">
            <span className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>{widget.titulo}</span>
            <span className="text-5xl font-extrabold tabular-nums" style={{ color: widget.cor }}>{valor}</span>
          </div>
        );
    }
  };

  const clicarWidget = (widget: WidgetDash) => {
    if (editando) return;
    const metrica = METRICAS.find((m) => m.id === widget.metrica);
    if (metrica?.periodo) onAbrirPendencias(metrica.periodo);
  };

  return (
    <section aria-labelledby="dashboard-editavel-titulo" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="dashboard-editavel-titulo" className="flex items-center gap-2 text-sm font-bold uppercase" style={{ color: 'var(--tema-texto-suave)' }}>
          <LayoutDashboard size={16} /> Meu painel
        </h2>
        {podeEditar && (
          <div className="flex flex-wrap gap-2">
            {editando && (
              <>
                <button type="button" onClick={() => { setRascunho({ tipo: 'contador', metrica: 'pendencias-abertas', titulo: '', cor: CORES[0] }); setBiblioteca(true); }}
                  className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-bold text-white" style={{ background: 'var(--tema-botao)' }}>
                  <Plus size={16} /> Adicionar card
                </button>
                <button type="button" onClick={() => salvar(layoutPadrao())}
                  className="flex min-h-11 items-center gap-1 rounded-lg border px-3 text-sm font-semibold" style={{ borderColor: 'var(--tema-borda)' }}>
                  <RotateCcw size={15} /> Restaurar padrão
                </button>
              </>
            )}
            <button type="button" onClick={() => setEditando((v) => !v)} aria-pressed={editando}
              className="flex min-h-11 items-center gap-1 rounded-lg border px-3 text-sm font-bold" style={{ borderColor: 'var(--tema-borda)' }}>
              {editando ? <><Check size={16} /> Concluir edição</> : <><Pencil size={15} /> Editar painel</>}
            </button>
          </div>
        )}
      </div>
      {editando && (
        <p className="text-xs" style={{ color: 'var(--tema-texto-suave)' }}>
          Arraste pelo título para posicionar, puxe o canto inferior direito para redimensionar.
          No teclado: setas movem, Shift + setas redimensionam. Tudo salva automaticamente neste navegador.
        </p>
      )}

      <div ref={gradeRef} data-testid="dashboard-grade" className="grid gap-3"
        style={{
          gridTemplateColumns: `repeat(${colunasTela}, minmax(0, 1fr))`,
          gridAutoRows: `${ALTURA_LINHA}px`,
          minHeight: (colunasTela < COLUNAS ? widgets.reduce((a, w) => a + w.h, 0) : linhas) * (ALTURA_LINHA + 12),
        }}>
        {widgets.map((widget) => (
          <article key={widget.id} data-testid="dashboard-widget" tabIndex={editando ? 0 : undefined}
            aria-label={`${widget.titulo}. ${editando ? 'Setas movem, Shift e setas redimensionam.' : ''}`}
            onKeyDown={(e) => teclado(e, widget)}
            onClick={() => clicarWidget(widget)}
            className={`relative overflow-hidden rounded-2xl border ${!editando && METRICAS.find((m) => m.id === widget.metrica)?.periodo ? 'cursor-pointer' : ''} ${editando ? 'outline-dashed outline-2 outline-offset-2' : ''}`}
            style={{
              gridColumn: `${Math.min(colunasTela - 1, Math.floor(widget.x * escalaX)) + 1} / span ${Math.max(2, Math.min(colunasTela, Math.round(widget.w * escalaX)))}`,
              gridRow: `${(colunasTela < COLUNAS ? (posicoesEmpilhadas.get(widget.id) ?? widget.y) : widget.y) + 1} / span ${widget.h}`,
              background: 'var(--tema-card)', borderColor: 'var(--tema-borda)', color: 'var(--tema-texto)',
              outlineColor: editando ? 'var(--tema-acento)' : undefined,
            }}>
            {widget.tipo !== 'contador' && widget.tipo !== 'contador-cor' && (
              <h3 className="pointer-events-none absolute left-4 top-3 z-10 max-w-[80%] truncate text-xs font-bold uppercase tracking-wide"
                style={{ color: 'var(--tema-texto-suave)' }}>{widget.titulo}</h3>
            )}
            <div className="h-full">{conteudo(widget)}</div>
            {editando && (
              <>
                <div role="button" aria-label={`Arrastar ${widget.titulo}`} tabIndex={-1}
                  onPointerDown={(e) => iniciarArrasto(e, widget, 'mover')}
                  className="absolute left-1 top-1 z-20 flex h-9 w-9 cursor-grab touch-none items-center justify-center rounded-lg bg-black/10 active:cursor-grabbing">
                  <GripVertical size={16} />
                </div>
                <div className="absolute right-1 top-1 z-20 flex gap-1">
                  <button type="button" aria-label={`Editar ${widget.titulo}`}
                    onClick={(e) => { e.stopPropagation(); setEditandoWidget(editandoWidget === widget.id ? null : widget.id); }}
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/10"><Pencil size={14} /></button>
                  <button type="button" aria-label={`Duplicar ${widget.titulo}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const pos = posicaoLivre(widgets, widget.w, widget.h);
                      salvar([...widgets, { ...widget, id: `w-${Date.now()}`, ...pos }]);
                    }}
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/10"><Copy size={14} /></button>
                  <button type="button" aria-label={`Remover ${widget.titulo}`}
                    onClick={(e) => { e.stopPropagation(); salvar(widgets.filter((w) => w.id !== widget.id)); }}
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/10 text-red-700"><Trash2 size={14} /></button>
                </div>
                <div role="button" aria-label={`Redimensionar ${widget.titulo}`} tabIndex={-1}
                  onPointerDown={(e) => iniciarArrasto(e, widget, 'redimensionar')}
                  className="absolute bottom-0 right-0 z-20 h-8 w-8 cursor-nwse-resize touch-none rounded-tl-xl bg-black/15" />
                {editandoWidget === widget.id && (
                  <div className="absolute inset-x-2 bottom-2 z-30 space-y-2 rounded-xl border bg-white p-3 text-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
                    <label className="block text-xs font-bold">Título
                      <input value={widget.titulo} maxLength={48}
                        onChange={(e) => salvar(widgets.map((w) => w.id === widget.id ? { ...w, titulo: e.target.value } : w))}
                        className="mt-1 w-full rounded-lg border px-2 py-1.5" />
                    </label>
                    <label className="block text-xs font-bold">Dado mostrado
                      <select value={widget.metrica}
                        onChange={(e) => salvar(widgets.map((w) => w.id === widget.id ? { ...w, metrica: e.target.value as MetricaId } : w))}
                        className="mt-1 w-full rounded-lg border px-2 py-1.5">
                        {METRICAS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                    </label>
                    <div className="flex gap-1.5" role="group" aria-label="Cor do card">
                      {CORES.map((cor) => (
                        <button key={cor} type="button" aria-label={`Cor ${cor}`} aria-pressed={widget.cor === cor}
                          onClick={() => salvar(widgets.map((w) => w.id === widget.id ? { ...w, cor } : w))}
                          className="h-8 w-8 rounded-full border-2" style={{ background: cor, borderColor: widget.cor === cor ? '#111' : 'transparent' }} />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </article>
        ))}
      </div>

      {biblioteca && rascunho && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
          role="dialog" aria-modal="true" aria-label="Biblioteca de cards do painel"
          onClick={(e) => { if (e.target === e.currentTarget) setBiblioteca(false); }}>
          <div className="max-h-[92vh] w-full max-w-3xl overflow-auto rounded-t-3xl p-5 sm:rounded-3xl"
            style={{ background: 'var(--tema-card)', color: 'var(--tema-texto)' }}>
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-extrabold">Adicionar ao painel</h3>
                <p className="text-sm" style={{ color: 'var(--tema-texto-suave)' }}>Escolha o modelo, o dado e o título. Depois arraste para onde quiser.</p>
              </div>
              <button type="button" aria-label="Fechar biblioteca" onClick={() => setBiblioteca(false)}
                className="flex h-11 w-11 items-center justify-center rounded-lg border" style={{ borderColor: 'var(--tema-borda)' }}><X size={18} /></button>
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-3" role="radiogroup" aria-label="Modelo do card">
              {MODELOS.map(({ tipo, label, descricao, Icon, colorido }) => (
                <button key={tipo} type="button" role="radio" aria-checked={rascunho.tipo === tipo}
                  onClick={() => setRascunho({ ...rascunho, tipo, metrica: tipo.startsWith('relogio') ? 'relogio' : rascunho.metrica === 'relogio' ? 'pendencias-abertas' : rascunho.metrica })}
                  className="rounded-2xl border-2 p-3 text-left"
                  style={{
                    borderColor: rascunho.tipo === tipo ? 'var(--tema-acento)' : 'var(--tema-borda)',
                    background: colorido ? `${rascunho.cor}18` : 'var(--tema-fundo)',
                  }}>
                  <Icon size={22} style={{ color: rascunho.cor }} />
                  <span className="mt-2 block text-sm font-bold">{label}</span>
                  <span className="block text-xs" style={{ color: 'var(--tema-texto-suave)' }}>{descricao}</span>
                </button>
              ))}
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-bold">O que mostrar
                <select value={rascunho.metrica} disabled={rascunho.tipo.startsWith('relogio')}
                  onChange={(e) => setRascunho({ ...rascunho, metrica: e.target.value as MetricaId })}
                  className="mt-1 min-h-11 w-full rounded-lg border px-3">
                  {METRICAS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <label className="text-sm font-bold">Título do card
                <input value={rascunho.titulo} maxLength={48} placeholder={METRICAS.find((m) => m.id === rascunho.metrica)!.label}
                  onChange={(e) => setRascunho({ ...rascunho, titulo: e.target.value })}
                  className="mt-1 min-h-11 w-full rounded-lg border px-3" />
              </label>
            </div>

            <div className="mt-4 flex items-center gap-2" role="group" aria-label="Cor do card">
              <span className="text-sm font-bold">Cor:</span>
              {CORES.map((cor) => (
                <button key={cor} type="button" aria-label={`Cor ${cor}`} aria-pressed={rascunho.cor === cor}
                  onClick={() => setRascunho({ ...rascunho, cor })}
                  className="h-10 w-10 rounded-full border-2" style={{ background: cor, borderColor: rascunho.cor === cor ? '#111' : 'transparent' }} />
              ))}
            </div>

            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setBiblioteca(false)} className="min-h-11 rounded-lg border px-4 font-semibold" style={{ borderColor: 'var(--tema-borda)' }}>Cancelar</button>
              <button type="button" onClick={aplicarNovo} className="flex min-h-11 items-center gap-1 rounded-lg px-4 font-bold text-white" style={{ background: 'var(--tema-botao)' }}>
                <Plus size={16} /> Aplicar no painel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
