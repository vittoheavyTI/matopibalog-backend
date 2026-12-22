import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, X, Pencil, Trash2, Copy, RotateCcw, Check, GripVertical,
  LayoutDashboard, Clock, BarChart3, LineChart, PieChart, Gauge, ListOrdered, Hash,
  Sparkles, CircleGauge, ChartArea, AlignHorizontalJustifyCenter,
} from 'lucide-react';
import api from '../api';
import { usePermissions } from '../hooks/usePermissions';
import { useAuth } from '../contexts/AuthContext';
import { SeletorCor } from './SeletorCor';

// Dashboard editável fácil (super-admin e gestor da empresa): biblioteca de
// modelos em overlay com seletor de tipo e prévia visual pronta de cada
// opção, escolher dado + título + cores (seletor padrão da plataforma) +
// borda, arrastar para posicionar numa grade de 12 colunas, redimensionar
// pelo canto, editar/duplicar/remover e restaurar. Layout persistido no
// backend (migration 095): pessoal segue a conta; gestor também define o
// modelo da empresa (padrão da equipe). Precedência: pessoal > modelo >
// padrão do sistema. O localStorage vira cache/migração: layout local antigo
// sobe para o pessoal na primeira leitura sem layout salvo, e sem backend
// (migration pendente/offline) o painel segue funcionando neste navegador.
//
// Performance (relato de Jordão: travava até para digitar): o relógio tem
// tick próprio isolado (não re-renderiza a grade a cada segundo), cada
// widget é memoizado, o arrasto usa requestAnimationFrame e só muda de
// estado quando a célula muda, a digitação do título é estado local do
// editor/biblioteca e a persistência do arrasto é debounced.

export type TipoWidget =
  | 'contador' | 'contador-cor' | 'contador-gradiente' | 'contador-anel' | 'contador-relogio'
  | 'relogio-analogico' | 'relogio-digital'
  | 'barras' | 'barras-horizontais' | 'linha' | 'area' | 'donut' | 'medidor' | 'velocimetro' | 'lista';

export type CategoriaWidget = 'contadores' | 'graficos' | 'relogios' | 'listas';

export const CATEGORIAS_WIDGET: { id: CategoriaWidget; label: string }[] = [
  { id: 'contadores', label: 'Contadores' },
  { id: 'graficos', label: 'Gráficos' },
  { id: 'relogios', label: 'Relógios' },
  { id: 'listas', label: 'Listas e medidores' },
];

export type MetricaId =
  | 'pendencias-abertas' | 'sla-vencido' | 'vencem-7-dias' | 'agendadas-adiadas'
  | 'motoristas-em-viagem' | 'motoristas-bloqueados' | 'empresas-em-frete' | 'incidentes-saude' | 'relogio';

export interface WidgetDash {
  id: string;
  tipo: TipoWidget;
  metrica: MetricaId;
  titulo: string;
  cor: string;
  corBorda?: string;
  larguraBorda?: number;
  x: number; y: number; w: number; h: number;
}

const COLUNAS = 12;
const ALTURA_LINHA = 76;

// Os ids históricos ficam (layout salvo continua válido); o dado por
// trás é a fila de chamados no escopo de quem olha — Meu painel é só do
// super-admin e dos analistas (§41), não pendência de frota de empresa.
export const METRICAS_CHAMADOS: MetricaId[] = [
  'pendencias-abertas', 'sla-vencido', 'vencem-7-dias', 'agendadas-adiadas',
];

export const METRICAS: { id: MetricaId; label: string }[] = [
  { id: 'pendencias-abertas', label: 'Chamados abertos' },
  { id: 'sla-vencido', label: 'SLA vencido' },
  { id: 'vencem-7-dias', label: 'Vencem em até 7 dias' },
  { id: 'agendadas-adiadas', label: 'Agendados ou adiados' },
  { id: 'motoristas-em-viagem', label: 'Motoristas em viagem' },
  { id: 'motoristas-bloqueados', label: 'Motoristas bloqueados' },
  { id: 'empresas-em-frete', label: 'Empresas em frete' },
  { id: 'incidentes-saude', label: 'Incidentes abertos · Saúde (24 h)' },
  { id: 'relogio', label: 'Relógio (hora atual)' },
];

export const MODELOS: {
  tipo: TipoWidget; categoria: CategoriaWidget; label: string; descricao: string;
  Icon: typeof Hash; w: number; h: number; colorido: boolean;
}[] = [
  { tipo: 'contador', categoria: 'contadores', label: 'Contador discreto', descricao: 'Número grande, limpo, no tema', Icon: Hash, w: 3, h: 2, colorido: false },
  { tipo: 'contador-cor', categoria: 'contadores', label: 'Contador colorido', descricao: 'Fundo de cor forte, número em destaque', Icon: Hash, w: 3, h: 2, colorido: true },
  { tipo: 'contador-gradiente', categoria: 'contadores', label: 'Contador gradiente', descricao: 'Degradê moderno a partir da cor escolhida', Icon: Sparkles, w: 3, h: 2, colorido: true },
  { tipo: 'contador-anel', categoria: 'contadores', label: 'Contador em anel', descricao: 'Número dentro de um anel de progresso', Icon: CircleGauge, w: 3, h: 3, colorido: false },
  { tipo: 'contador-relogio', categoria: 'contadores', label: 'Contador relógio', descricao: 'Ponteiro circular contando o indicador (não é hora)', Icon: Clock, w: 3, h: 3, colorido: false },
  { tipo: 'barras', categoria: 'graficos', label: 'Gráfico de barras', descricao: 'Compara os indicadores do grupo', Icon: BarChart3, w: 6, h: 3, colorido: true },
  { tipo: 'barras-horizontais', categoria: 'graficos', label: 'Barras horizontais', descricao: 'Ranking visual com barras deitadas', Icon: AlignHorizontalJustifyCenter, w: 6, h: 3, colorido: false },
  { tipo: 'linha', categoria: 'graficos', label: 'Gráfico de linha', descricao: 'Tendência dos indicadores do grupo', Icon: LineChart, w: 6, h: 3, colorido: false },
  { tipo: 'area', categoria: 'graficos', label: 'Gráfico de área', descricao: 'Linha com preenchimento suave', Icon: ChartArea, w: 6, h: 3, colorido: true },
  { tipo: 'donut', categoria: 'graficos', label: 'Gráfico de rosca', descricao: 'Participação de cada indicador', Icon: PieChart, w: 4, h: 3, colorido: true },
  { tipo: 'relogio-analogico', categoria: 'relogios', label: 'Relógio analógico', descricao: 'Ponteiros ao vivo', Icon: Clock, w: 3, h: 3, colorido: false },
  { tipo: 'relogio-digital', categoria: 'relogios', label: 'Relógio digital', descricao: 'Hora e data grandes', Icon: Clock, w: 3, h: 2, colorido: true },
  { tipo: 'medidor', categoria: 'listas', label: 'Medidor', descricao: 'Valor em arco simples', Icon: Gauge, w: 3, h: 3, colorido: false },
  { tipo: 'velocimetro', categoria: 'listas', label: 'Velocímetro', descricao: 'Ponteiro e escala com zonas, contando o indicador', Icon: Gauge, w: 4, h: 3, colorido: true },
  { tipo: 'lista', categoria: 'listas', label: 'Lista ordenada', descricao: 'Indicadores do grupo em ranking', Icon: ListOrdered, w: 4, h: 3, colorido: false },
];

const CORES_SERIE = ['#185428', '#0e7490', '#b45309', '#b42318', '#6d28d9', '#be185d', '#334155', '#65a30d'];

/** Corrige erro de digitação conhecido em título salvo no layout da
 *  conta (ex.: "EMPRESAS COM FRTES ATIVOS" visto em produção 2026-12-14):
 *  o título não está no código, veio do layout pessoal/empresa salvo. */
export const corrigirTituloWidget = (titulo: string): string =>
  titulo.replace(/\bfrtes\b/gi, (m) => (m === m.toUpperCase() ? 'FRETES' : 'fretes'));

export const normalizarTitulosWidgets = (widgets: WidgetDash[]): WidgetDash[] =>
  widgets.map((w) => {
    const titulo = corrigirTituloWidget(w.titulo || '');
    // Card salvo como "Pendências do sistema" lia a fila de chamados
    // (9) e era lido como Saúde da Operação (incidentes abertos nas
    // 24 h) — divergência relatada em 2026-12-19. Converte fonte e
    // nome para a métrica real da Saúde, preservando posição/estilo.
    const semAcento = titulo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (w.metrica === 'pendencias-abertas' && semAcento === 'pendencias do sistema') {
      return { ...w, metrica: 'incidentes-saude' as MetricaId, titulo: 'Incidentes abertos · Saúde (24 h)' };
    }
    return { ...w, titulo };
  });

export const layoutPadrao = (): WidgetDash[] => [
  { id: 'padrao-1', tipo: 'contador-cor', metrica: 'pendencias-abertas', titulo: 'Chamados abertos', cor: CORES_SERIE[0], x: 0, y: 0, w: 3, h: 2 },
  { id: 'padrao-2', tipo: 'contador', metrica: 'sla-vencido', titulo: 'SLA vencido', cor: CORES_SERIE[3], x: 3, y: 0, w: 3, h: 2 },
  { id: 'padrao-3', tipo: 'contador', metrica: 'vencem-7-dias', titulo: 'Vencem em até 7 dias', cor: CORES_SERIE[2], x: 6, y: 0, w: 3, h: 2 },
  { id: 'padrao-4', tipo: 'contador', metrica: 'agendadas-adiadas', titulo: 'Agendados ou adiados', cor: CORES_SERIE[1], x: 9, y: 0, w: 3, h: 2 },
  { id: 'padrao-5', tipo: 'barras', metrica: 'pendencias-abertas', titulo: 'Chamados e SLA', cor: CORES_SERIE[0], x: 0, y: 2, w: 6, h: 3 },
  { id: 'padrao-6', tipo: 'medidor', metrica: 'empresas-em-frete', titulo: 'Empresas com fretes ativos', cor: '#178a5b', x: 6, y: 2, w: 3, h: 3 },
  { id: 'padrao-7', tipo: 'contador-anel', metrica: 'motoristas-em-viagem', titulo: 'Motoristas em viagem', cor: '#175cd3', x: 9, y: 2, w: 3, h: 3 },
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

export type ValoresDash = Record<MetricaId, number>;

const serieDe = (metrica: MetricaId, valores: ValoresDash) => {
  const grupoPend: MetricaId[] = ['pendencias-abertas', 'sla-vencido', 'vencem-7-dias', 'agendadas-adiadas'];
  const grupoMot: MetricaId[] = ['motoristas-em-viagem', 'motoristas-bloqueados', 'empresas-em-frete'];
  const grupo = grupoPend.includes(metrica) ? grupoPend
    : metrica === 'incidentes-saude' ? ['incidentes-saude', ...grupoPend] as MetricaId[] : grupoMot;
  return grupo.map((id) => ({ id, label: METRICAS.find((m) => m.id === id)!.label, valor: valores[id] }));
};

// Relógio isolado: o tick de 1s re-renderiza só este widget, não a grade.
const RelogioWidget = memo(({ tipo, cor }: { tipo: TipoWidget; cor: string }) => {
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setAgora(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (tipo === 'relogio-digital') {
    return (
      <div className="flex h-full flex-col items-center justify-center text-white" style={{ background: cor }}>
        <span className="text-4xl font-extrabold tabular-nums">{agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
        <span className="text-xs capitalize opacity-90">{agora.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}</span>
      </div>
    );
  }
  const s = agora.getSeconds() * 6;
  const m = agora.getMinutes() * 6 + agora.getSeconds() * 0.1;
  const h = (agora.getHours() % 12) * 30 + agora.getMinutes() * 0.5;
  return (
    <svg viewBox="0 0 100 100" className="mx-auto h-full max-h-40" role="img" aria-label={`Hora atual ${agora.toLocaleTimeString('pt-BR')}`}>
      <circle cx="50" cy="50" r="46" fill="var(--tema-card)" stroke={cor} strokeWidth="3" />
      {Array.from({ length: 12 }).map((_, i) => (
        <line key={i} x1="50" y1="8" x2="50" y2={i % 3 === 0 ? 15 : 12} stroke="var(--tema-texto-suave)" strokeWidth="2" transform={`rotate(${i * 30} 50 50)`} />
      ))}
      <line x1="50" y1="50" x2="50" y2="26" stroke="var(--tema-texto)" strokeWidth="4" strokeLinecap="round" transform={`rotate(${h} 50 50)`} />
      <line x1="50" y1="50" x2="50" y2="16" stroke="var(--tema-texto)" strokeWidth="3" strokeLinecap="round" transform={`rotate(${m} 50 50)`} />
      <line x1="50" y1="56" x2="50" y2="13" stroke={cor} strokeWidth="1.5" strokeLinecap="round" transform={`rotate(${s} 50 50)`} />
      <circle cx="50" cy="50" r="3" fill={cor} />
    </svg>
  );
});

// Escala "redonda" do ponteiro: 10, 20, 50, 100... conforme o valor.
export const escalaGauge = (valor: number) => {
  if (valor <= 10) return 10;
  const pot = 10 ** Math.floor(Math.log10(valor));
  for (const m of [1, 2, 5, 10]) if (valor <= m * pot) return m * pot;
  return 10 * pot;
};

// Leitura curta derivada só do valor real já carregado (sem série inventada).
export const dicaMetrica = (metrica: MetricaId, valor: number): string => {
  if (metrica === 'pendencias-abertas') return valor === 0 ? 'Nenhum chamado aguardando' : 'Clique para abrir a fila';
  if (metrica === 'sla-vencido') return valor === 0 ? 'Sem vencimento crítico' : 'Exige ação imediata';
  if (metrica === 'vencem-7-dias') return valor === 0 ? 'Janela da semana limpa' : 'Planeje antes de vencer';
  if (metrica === 'agendadas-adiadas') return valor === 0 ? 'Nada represado' : 'Retomar no prazo agendado';
  if (metrica === 'incidentes-saude') return valor === 0 ? 'Nenhum incidente aberto nas 24 h' : 'Clique para abrir a Saúde da Operação';
  if (metrica === 'empresas-em-frete') return valor === 0 ? 'Sem frete ativo agora' : 'Operação em movimento';
  if (metrica === 'motoristas-em-viagem') return valor === 0 ? 'Ninguém em viagem agora' : 'Acompanhar na Torre';
  if (metrica === 'motoristas-bloqueados') return valor === 0 ? 'Nenhum bloqueio ativo' : 'Verificar o motivo do bloqueio';
  return '';
};

// Número do contador em padrão único e proporcional ao card (relato de
// Jordão: 48px extrabold ficava grande/largo demais para a altura do
// card). 32px no contador, 26px dentro de anel/medidor/ponteiro, e
// encolhe conforme os dígitos para nunca estourar a largura.
export const classeNumeroContador = (valor: number, variante: 'contador' | 'anel' = 'contador'): string => {
  const digitos = String(Math.abs(Math.trunc(valor))).length;
  const tamanho = variante === 'anel'
    ? (digitos <= 2 ? 'text-[1.625rem]' : digitos <= 4 ? 'text-[1.375rem]' : 'text-lg')
    : (digitos <= 2 ? 'text-[2rem]' : digitos <= 4 ? 'text-[1.75rem]' : 'text-[1.375rem]');
  return `${tamanho} font-extrabold leading-none tracking-tight tabular-nums`;
};

/** Conteúdo visual do widget — o mesmo na grade e na prévia da biblioteca. */
export const ConteudoWidget = memo(({ widget, valores }: { widget: WidgetDash; valores: ValoresDash }) => {
  const valor = valores[widget.metrica];
  const serie = serieDe(widget.metrica, valores);
  const max = Math.max(1, ...serie.map((s) => s.valor));
  switch (widget.tipo) {
    case 'relogio-analogico':
    case 'relogio-digital':
      return <RelogioWidget tipo={widget.tipo} cor={widget.cor} />;
    case 'contador-cor':
      return (
        <div className="flex h-full flex-col justify-between p-4 text-white"
          style={{ background: `linear-gradient(135deg, ${widget.cor} 0%, color-mix(in srgb, ${widget.cor} 72%, #2f6b4f) 100%)` }}>
          <span className="text-[11px] font-bold uppercase tracking-[0.07em] opacity-90">{widget.titulo}</span>
          <span>
            <span className={`block ${classeNumeroContador(valor)}`}>{valor}</span>
            <span className="mt-2 block text-xs opacity-85">{dicaMetrica(widget.metrica, valor)}</span>
          </span>
        </div>
      );
    case 'contador-gradiente':
      return (
        <div className="flex h-full flex-col justify-between p-4 text-white"
          style={{ background: `linear-gradient(135deg, ${widget.cor} 0%, color-mix(in srgb, ${widget.cor} 45%, #000000) 100%)` }}>
          <span className="text-[11px] font-bold uppercase tracking-[0.07em] opacity-90">{widget.titulo}</span>
          <span>
            <span className={`block ${classeNumeroContador(valor)}`}>{valor}</span>
            <span className="mt-2 block text-xs opacity-85">{dicaMetrica(widget.metrica, valor)}</span>
          </span>
        </div>
      );
    case 'contador-anel': {
      const pct = Math.min(1, valor / Math.max(10, max));
      const circ = 2 * Math.PI * 42;
      return (
        <div className="relative flex h-full items-center justify-center p-4 pt-8">
          <svg viewBox="0 0 100 100" className="h-full max-h-36" role="img" aria-label={`${widget.titulo}: ${valor}`}>
            <circle cx="50" cy="50" r="42" fill="none" stroke="var(--tema-borda)" strokeWidth="9" />
            <circle cx="50" cy="50" r="42" fill="none" stroke={widget.cor} strokeWidth="9" strokeLinecap="round"
              strokeDasharray={`${pct * circ} ${circ}`} transform="rotate(-90 50 50)" />
          </svg>
          <span className={`absolute ${classeNumeroContador(valor, 'anel')}`} style={{ color: widget.cor }}>{valor}</span>
        </div>
      );
    }
    case 'barras':
      return (
        <div className="flex h-full items-end gap-3 border-b p-4 pb-3 pt-9" style={{ borderColor: 'var(--tema-borda)' }}>
          {serie.map((s, i) => (
            <div key={s.id} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className="text-xs font-bold tabular-nums">{s.valor}</span>
              <div className="w-full rounded-t-lg" style={{ height: `${Math.max(6, (s.valor / max) * 70)}%`, minHeight: 6, background: CORES_SERIE[i % CORES_SERIE.length] }} />
              <span className="w-full truncate text-center text-[10px]" title={s.label}>{s.label}</span>
            </div>
          ))}
        </div>
      );
    case 'barras-horizontais':
      return (
        <div className="flex h-full flex-col justify-center gap-2.5 p-4 pt-9">
          {serie.map((s, i) => (
            <div key={s.id} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate" title={s.label}>{s.label}</span>
              <span className="h-3.5 min-w-0 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--tema-borda)' }}>
                <span className="block h-full rounded-full" style={{ width: `${Math.max(3, (s.valor / max) * 100)}%`, background: i === 0 ? widget.cor : CORES_SERIE[i % CORES_SERIE.length] }} />
              </span>
              <strong className="w-8 shrink-0 text-right tabular-nums">{s.valor}</strong>
            </div>
          ))}
        </div>
      );
    case 'linha':
    case 'area': {
      const pontos = serie.map((s, i) => `${(i / Math.max(1, serie.length - 1)) * 100},${90 - (s.valor / max) * 75}`).join(' ');
      return (
        <div className="h-full p-4 pt-8">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-[75%] w-full" role="img" aria-label={widget.titulo}>
            {widget.tipo === 'area' && (
              <polygon points={`0,100 ${pontos} 100,100`} fill={widget.cor} opacity="0.22" />
            )}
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
        return `${CORES_SERIE[i % CORES_SERIE.length]} ${inicio}deg ${(acumulado / total) * 360}deg`;
      }).join(', ');
      return (
        <div className="flex h-full items-center gap-3 p-4 pt-8">
          <div className="aspect-square h-full max-h-28 shrink-0 rounded-full" style={{ background: `conic-gradient(${fatias})` }} role="img" aria-label={widget.titulo} />
          <ul className="min-w-0 space-y-1 text-xs">
            {serie.map((s, i) => (
              <li key={s.id} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: CORES_SERIE[i % CORES_SERIE.length] }} />
                <span className="truncate">{s.label}</span><strong className="tabular-nums">{s.valor}</strong>
              </li>
            ))}
          </ul>
        </div>
      );
    }
    case 'contador-relogio': {
      const escala = escalaGauge(valor);
      const angulo = -135 + Math.min(1, valor / escala) * 270;
      return (
        <div className="relative flex h-full items-center justify-center p-4 pt-8">
          <svg viewBox="0 0 100 100" className="h-full max-h-36" role="img" aria-label={`${widget.titulo}: ${valor} de ${escala}`}>
            <circle cx="50" cy="50" r="46" fill="var(--tema-card)" stroke={widget.cor} strokeWidth="3" />
            {Array.from({ length: 11 }).map((_, i) => (
              <line key={i} x1="50" y1="7" x2="50" y2={i % 5 === 0 ? 15 : 12} stroke="var(--tema-texto-suave)" strokeWidth="2"
                transform={`rotate(${-135 + i * 27} 50 50)`} />
            ))}
            <line x1="50" y1="58" x2="50" y2="18" stroke={widget.cor} strokeWidth="3.5" strokeLinecap="round"
              transform={`rotate(${angulo} 50 50)`} style={{ transition: 'transform .4s ease' }} />
            <circle cx="50" cy="50" r="4" fill={widget.cor} />
          </svg>
          <span className={`absolute bottom-3 ${classeNumeroContador(valor, 'anel')}`} style={{ color: widget.cor }}>{valor}</span>
        </div>
      );
    }
    case 'velocimetro': {
      const escala = escalaGauge(valor);
      const pct = Math.min(1, valor / escala);
      const angulo = -90 + pct * 180;
      const arco = (de: number, ate: number, corArco: string) => {
        const r = 40; const cx = 50; const cy = 52;
        const p = (t: number) => [cx + r * Math.cos(Math.PI * (1 - t)), cy - r * Math.sin(Math.PI * (1 - t))];
        const [x1, y1] = p(de); const [x2, y2] = p(ate);
        return <path d={`M${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}`} fill="none" stroke={corArco} strokeWidth="7" />;
      };
      return (
        <div className="flex h-full flex-col items-center justify-center p-4 pt-8">
          <svg viewBox="0 0 100 62" className="w-full max-w-44" role="img" aria-label={`${widget.titulo}: ${valor} de ${escala}`}>
            {arco(0, 0.6, '#65a30d')}{arco(0.6, 0.85, '#d97706')}{arco(0.85, 1, '#b42318')}
            {Array.from({ length: 11 }).map((_, i) => {
              const t = i / 10; const a = Math.PI * (1 - t);
              return <line key={i} x1={50 + 33 * Math.cos(a)} y1={52 - 33 * Math.sin(a)}
                x2={50 + 37 * Math.cos(a)} y2={52 - 37 * Math.sin(a)} stroke="var(--tema-texto-suave)" strokeWidth="1.4" />;
            })}
            <line x1="50" y1="52" x2="50" y2="20" stroke={widget.cor} strokeWidth="3" strokeLinecap="round"
              transform={`rotate(${angulo} 50 52)`} style={{ transition: 'transform .4s ease' }} />
            <circle cx="50" cy="52" r="4" fill={widget.cor} />
            <text x="8" y="61" fontSize="7" fill="var(--tema-texto-suave)">0</text>
            <text x="84" y="61" fontSize="7" fill="var(--tema-texto-suave)">{escala}</text>
          </svg>
          <span className={`-mt-3 ${classeNumeroContador(valor, 'anel')}`} style={{ color: widget.cor }}>{valor}</span>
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
          <span className={`-mt-6 ${classeNumeroContador(valor, 'anel')}`}>{valor}</span>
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
          <span className="text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: 'var(--tema-texto-suave)' }}>{widget.titulo}</span>
          <span>
            <span className={`block ${classeNumeroContador(valor)}`} style={{ color: widget.cor }}>{valor}</span>
            <span className="mt-2 block text-xs" style={{ color: 'var(--tema-texto-suave)' }}>{dicaMetrica(widget.metrica, valor)}</span>
          </span>
        </div>
      );
  }
});

interface RascunhoCard {
  tipo: TipoWidget; metrica: MetricaId; titulo: string;
  cor: string; corBorda: string; larguraBorda: number;
}

const PreviaModelo = memo(({ tipo, metrica, cor, valores }: {
  tipo: TipoWidget; metrica: MetricaId; cor: string; valores: ValoresDash;
}) => {
  const rotulo = METRICAS.find((m) => m.id === metrica)!.label;
  const exemplo: WidgetDash = {
    id: '__previa-modelo__', tipo, metrica, titulo: rotulo, cor,
    x: 0, y: 0, w: 3, h: 2,
  };
  return (
    <span className="pointer-events-none relative block h-32 overflow-hidden" aria-hidden="true">
      {!['contador', 'contador-cor', 'contador-gradiente'].includes(tipo) && (
        <span className="absolute left-4 top-3 z-10 max-w-[80%] truncate text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>
          {rotulo}
        </span>
      )}
      <ConteudoWidget widget={exemplo} valores={valores} />
    </span>
  );
});

// Biblioteca com estado próprio: digitar o título re-renderiza só ela,
// nunca a grade atrás do overlay.
const BibliotecaCards: React.FC<{
  valores: ValoresDash;
  onFechar: () => void;
  onAplicar: (rascunho: RascunhoCard) => void;
}> = ({ valores, onFechar, onAplicar }) => {
  const [categoria, setCategoria] = useState<CategoriaWidget>('contadores');
  const [rascunho, setRascunho] = useState<RascunhoCard>({
    tipo: 'contador', metrica: 'pendencias-abertas', titulo: '',
    cor: CORES_SERIE[0], corBorda: '#ddd6c6', larguraBorda: 1,
  });
  const modelosDaCategoria = MODELOS.filter((m) => m.categoria === categoria);
  const tituloEfetivo = rascunho.titulo.trim() || METRICAS.find((m) => m.id === rascunho.metrica)!.label;
  const previa: WidgetDash = {
    id: '__previa__', tipo: rascunho.tipo, metrica: rascunho.metrica, titulo: tituloEfetivo,
    cor: rascunho.cor, corBorda: rascunho.corBorda, larguraBorda: rascunho.larguraBorda,
    x: 0, y: 0, w: 3, h: 2,
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
      role="dialog" aria-modal="true" aria-label="Biblioteca de cards do painel"
      onClick={(e) => { if (e.target === e.currentTarget) onFechar(); }}>
      <div className="max-h-[92vh] w-full max-w-3xl overflow-auto rounded-t-3xl p-5 sm:rounded-3xl"
        style={{ background: 'var(--tema-card)', color: 'var(--tema-texto)' }}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-extrabold">Adicionar ao painel</h3>
            <p className="text-sm" style={{ color: 'var(--tema-texto-suave)' }}>
              Escolha o tipo de card, veja como cada opção fica e aplique. Depois arraste para onde quiser.
            </p>
          </div>
          <button type="button" aria-label="Fechar biblioteca" onClick={onFechar}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border" style={{ borderColor: 'var(--tema-borda)' }}><X size={18} /></button>
        </div>

        <label className="text-sm font-bold">Tipo de card
          <select value={categoria} aria-label="Tipo de card"
            onChange={(e) => {
              const cat = e.target.value as CategoriaWidget;
              setCategoria(cat);
              const primeiro = MODELOS.find((m) => m.categoria === cat)!;
              setRascunho((r) => ({
                ...r, tipo: primeiro.tipo,
                metrica: primeiro.tipo.startsWith('relogio') ? 'relogio' : r.metrica === 'relogio' ? 'pendencias-abertas' : r.metrica,
              }));
            }}
            className="mt-1 min-h-11 w-full rounded-lg border px-3 sm:w-72">
            {CATEGORIAS_WIDGET.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Modelo do card">
          {modelosDaCategoria.map((modelo) => {
            const selecionado = rascunho.tipo === modelo.tipo;
            return (
              <button key={modelo.tipo} type="button" role="radio" aria-checked={selecionado}
                aria-label={modelo.label}
                onClick={() => setRascunho((r) => ({
                  ...r, tipo: modelo.tipo,
                  metrica: modelo.tipo.startsWith('relogio') ? 'relogio' : r.metrica === 'relogio' ? 'pendencias-abertas' : r.metrica,
                }))}
                className="overflow-hidden rounded-2xl border-2 text-left"
                style={{
                  borderColor: selecionado ? 'var(--tema-acento)' : 'var(--tema-borda)',
                  background: 'var(--tema-fundo)',
                }}>
                <PreviaModelo tipo={modelo.tipo} cor={rascunho.cor} valores={valores}
                  metrica={modelo.tipo.startsWith('relogio') ? 'relogio' : rascunho.metrica === 'relogio' ? 'pendencias-abertas' : rascunho.metrica} />
                <span className="block px-3 pb-3 pt-2">
                  <span className="flex items-center gap-2 text-sm font-bold">
                    <modelo.Icon size={16} style={{ color: rascunho.cor }} aria-hidden="true" /> {modelo.label}
                    {selecionado && <Check size={16} aria-hidden="true" style={{ color: 'var(--tema-acento)' }} />}
                  </span>
                  <span className="block text-xs" style={{ color: 'var(--tema-texto-suave)' }}>{modelo.descricao}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-bold">O que mostrar
            <select value={rascunho.metrica} disabled={rascunho.tipo.startsWith('relogio')}
              onChange={(e) => setRascunho((r) => ({ ...r, metrica: e.target.value as MetricaId }))}
              className="mt-1 min-h-11 w-full rounded-lg border px-3">
              {METRICAS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-bold">Título do card
            <input value={rascunho.titulo} maxLength={48} placeholder={METRICAS.find((m) => m.id === rascunho.metrica)!.label}
              onChange={(e) => setRascunho((r) => ({ ...r, titulo: e.target.value }))}
              className="mt-1 min-h-11 w-full rounded-lg border px-3" />
          </label>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <SeletorCor rotulo="Cor do card" valor={rascunho.cor}
            onChange={(cor) => setRascunho((r) => ({ ...r, cor }))} />
          <div className="space-y-3">
            <SeletorCor rotulo="Cor da borda" valor={rascunho.corBorda}
              onChange={(corBorda) => setRascunho((r) => ({ ...r, corBorda }))} />
            <label className="block rounded-xl border p-3 text-sm font-bold" style={{ borderColor: 'var(--tema-borda)', background: 'var(--tema-fundo)' }}>
              Largura da borda: {rascunho.larguraBorda}px
              <input type="range" min={0} max={6} step={1} value={rascunho.larguraBorda}
                aria-label="Largura da borda do card"
                onChange={(e) => setRascunho((r) => ({ ...r, larguraBorda: Number(e.target.value) }))}
                className="mt-2 w-full accent-green-700" />
            </label>
          </div>
        </div>

        <div className="mt-4">
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>
            Prévia do card escolhido
          </p>
          <div className="relative h-40 overflow-hidden rounded-2xl"
            style={{
              background: 'var(--tema-card)',
              border: `${rascunho.larguraBorda}px solid ${rascunho.corBorda}`,
            }}>
            {!['contador', 'contador-cor', 'contador-gradiente'].includes(rascunho.tipo) && (
              <span className="absolute left-4 top-3 z-10 max-w-[80%] truncate text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>
                {tituloEfetivo}
              </span>
            )}
            <ConteudoWidget widget={previa} valores={valores} />
          </div>
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onFechar} className="min-h-11 rounded-lg border px-4 font-semibold" style={{ borderColor: 'var(--tema-borda)' }}>Cancelar</button>
          <button type="button" onClick={() => onAplicar(rascunho)} className="flex min-h-11 items-center gap-1 rounded-lg px-4 font-bold text-white" style={{ background: 'var(--tema-botao)' }}>
            <Plus size={16} /> Aplicar no painel
          </button>
        </div>
      </div>
    </div>
  );
};

// Editor de um widget: título é estado local e só grava ao confirmar
// (blur/Enter) — digitar não re-renderiza a grade nem grava a cada tecla.
const EditorWidget: React.FC<{
  widget: WidgetDash;
  onSalvar: (patch: Partial<WidgetDash>) => void;
}> = ({ widget, onSalvar }) => {
  const [titulo, setTitulo] = useState(widget.titulo);
  useEffect(() => { setTitulo(widget.titulo); }, [widget.id, widget.titulo]);
  const confirmarTitulo = () => {
    const limpo = titulo.trim();
    if (limpo && limpo !== widget.titulo) onSalvar({ titulo: limpo });
    else setTitulo(widget.titulo);
  };
  return (
    <div className="absolute inset-x-2 bottom-2 z-30 max-h-[92%] space-y-2 overflow-auto rounded-xl border bg-white p-3 text-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
      <label className="block text-xs font-bold">Título
        <input value={titulo} maxLength={48}
          onChange={(e) => setTitulo(e.target.value)}
          onBlur={confirmarTitulo}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          className="mt-1 w-full rounded-lg border px-2 py-1.5" />
      </label>
      <label className="block text-xs font-bold">Dado mostrado
        <select value={widget.metrica}
          onChange={(e) => onSalvar({ metrica: e.target.value as MetricaId })}
          className="mt-1 w-full rounded-lg border px-2 py-1.5">
          {METRICAS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </label>
      <SeletorCor rotulo="Cor do card" valor={widget.cor} onChange={(cor) => onSalvar({ cor })} />
      <SeletorCor rotulo="Cor da borda" valor={widget.corBorda ?? '#ddd6c6'} onChange={(corBorda) => onSalvar({ corBorda })} />
      <label className="block text-xs font-bold">
        Largura da borda: {widget.larguraBorda ?? 1}px
        <input type="range" min={0} max={6} step={1} value={widget.larguraBorda ?? 1}
          aria-label="Largura da borda do card"
          onChange={(e) => onSalvar({ larguraBorda: Number(e.target.value) })}
          className="mt-1 w-full accent-green-700" />
      </label>
    </div>
  );
};

interface Props {
  motoristasEmViagem: number;
  motoristasBloqueados: number;
  empresasEmFrete: number;
  refreshKey?: number;
  // Modo de trabalho: métricas só da empresa assumida (?empresa_id=).
  empresaId?: string | null;
  onAbrirPendencias: (metrica: MetricaId) => void;
  // Cards de operação (motoristas/empresas): destino de navegação definido
  // pela página conforme o perfil (super-admin × analista). Sem isto o
  // clique não fazia nada (auditoria 2026-12-15).
  onNavegarMetrica?: (metrica: MetricaId) => void;
}

export const DashboardEditavel: React.FC<Props> = ({
  motoristasEmViagem, motoristasBloqueados, empresasEmFrete, refreshKey = 0, empresaId = null, onAbrirPendencias, onNavegarMetrica,
}) => {
  const { can, isSuper } = usePermissions();
  const { user } = useAuth();
  // Meu painel e a edição são só do super-admin e dos Analistas
  // (tickets.view_all); cliente não vê nem edita (2026-12-14).
  const podeVerPainel = isSuper || can('tickets.view_all');
  const podeEditar = podeVerPainel;
  const chave = `matopiba-dashboard-layout-v1:${user?.empresa_id || 'global'}:${user?.uid || user?.email || 'anon'}`;

  const [widgets, setWidgets] = useState<WidgetDash[]>(() => {
    try {
      const salvo = localStorage.getItem(chave);
      if (salvo) {
        const parsed = JSON.parse(salvo);
        if (Array.isArray(parsed) && parsed.length) return normalizarTitulosWidgets(parsed);
      }
    } catch { /* usa padrão */ }
    return layoutPadrao();
  });
  const [editando, setEditando] = useState(false);
  // Escopo em edição: 'pessoal' (segue a conta) ou 'empresa' (modelo da
  // equipe, só gestor/super-admin). Fonte = de onde veio o layout exibido.
  const [escopo, setEscopo] = useState<'pessoal' | 'empresa'>('pessoal');
  const [fonte, setFonte] = useState<'pessoal' | 'empresa' | 'local' | 'padrao'>('local');
  const [layoutsSalvos, setLayoutsSalvos] = useState<{ pessoal: WidgetDash[] | null; empresa: WidgetDash[] | null }>({ pessoal: null, empresa: null });
  const [avisoSalvar, setAvisoSalvar] = useState<string | null>(null);
  const backendDisponivel = useRef(false);
  const [biblioteca, setBiblioteca] = useState(false);
  const [editandoWidget, setEditandoWidget] = useState<string | null>(null);
  const [metricas, setMetricas] = useState<Record<string, number> | null>(null);
  const [erroMetricas, setErroMetricas] = useState(false);
  const [largura, setLargura] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1200));
  useEffect(() => {
    let quadro = 0;
    const aoRedimensionar = () => {
      cancelAnimationFrame(quadro);
      quadro = requestAnimationFrame(() => setLargura(window.innerWidth));
    };
    window.addEventListener('resize', aoRedimensionar);
    return () => { window.removeEventListener('resize', aoRedimensionar); cancelAnimationFrame(quadro); };
  }, []);
  const colunasTela = largura < 640 ? 4 : largura < 1024 ? 8 : COLUNAS;
  const escalaX = colunasTela / COLUNAS;
  const gradeRef = useRef<HTMLDivElement>(null);

  // NUNCA depender de `can` aqui: identidade instável + estado novo a
  // cada resposta = efeito refeito a cada render (loop que travava a
  // tela em 2026-12-15). Uma busca por montagem/refresh, com igualdade
  // antes de gravar. A fonte é /dashboard/metricas-painel: chamados da
  // fila no escopo de quem olha (super plataforma, Júnior dele, Pleno
  // dele+novos, Sênior todos) + fretes ativos/bloqueados no escopo —
  // antes lia /fleet/pendencias da empresa vinculada e o super-admin
  // via zeros sem relação com a fila de tickets (relato 2026-12-17).
  useEffect(() => {
    if (!podeVerPainel) return;
    let ativo = true;
    api.get('/dashboard/metricas-painel', empresaId ? { params: { empresa_id: empresaId } } : undefined).then(({ data }) => {
      if (!ativo) return;
      const novo = data?.metricas || {};
      setMetricas((atual) => (atual && JSON.stringify(atual) === JSON.stringify(novo) ? atual : novo));
      setErroMetricas(false);
    }).catch(() => { if (ativo) setErroMetricas(true); });
    return () => { ativo = false; };
  }, [podeVerPainel, refreshKey, empresaId]);

  const valores = useMemo<ValoresDash>(() => ({
    'pendencias-abertas': metricas?.pendencias_abertas ?? 0,
    'sla-vencido': metricas?.sla_vencido ?? 0,
    'vencem-7-dias': metricas?.vencem_7_dias ?? 0,
    'agendadas-adiadas': metricas?.agendadas_adiadas ?? 0,
    // Props são só o valor inicial enquanto a fonte única não responde.
    'motoristas-em-viagem': metricas?.motoristas_em_viagem ?? motoristasEmViagem,
    'motoristas-bloqueados': metricas?.motoristas_bloqueados ?? motoristasBloqueados,
    'empresas-em-frete': metricas?.empresas_em_frete ?? empresasEmFrete,
    'incidentes-saude': metricas?.incidentes_saude_abertos_24h ?? 0,
    relogio: new Date().getHours(),
  }), [metricas, motoristasEmViagem, motoristasBloqueados, empresasEmFrete]);

  const escopoRef = useRef(escopo);
  escopoRef.current = escopo;
  const timerBackend = useRef<number | undefined>(undefined);
  const persistir = useCallback((lista: WidgetDash[]) => {
    try { localStorage.setItem(chave, JSON.stringify(lista)); } catch { /* sem persistência */ }
    if (!backendDisponivel.current) return;
    const alvo = escopoRef.current;
    window.clearTimeout(timerBackend.current);
    timerBackend.current = window.setTimeout(() => {
      api.put(`/dashboard/layout/${alvo}`, { widgets: lista })
        .then(() => {
          setAvisoSalvar(null);
          setFonte(alvo);
          setLayoutsSalvos((atual) => ({ ...atual, [alvo]: lista }));
        })
        .catch((err: any) => {
          // Backend ainda sem a migration do layout sem empresa: para de
          // tentar (layout segue neste navegador) sem aviso a cada edição.
          if (err?.response?.data?.code === 'dashboard_layout_migration_pending') {
            backendDisponivel.current = false;
            setAvisoSalvar(null);
            return;
          }
          setAvisoSalvar('Não foi possível salvar na conta agora; o layout ficou neste navegador e será tentado de novo na próxima edição.');
        });
    }, 600);
  }, [chave]);
  useEffect(() => () => window.clearTimeout(timerBackend.current), []);

  // Carga inicial do backend: efetivo (pessoal > modelo) vence o cache local.
  // Sem layout salvo e com layout neste navegador, migra o local para o
  // pessoal uma única vez. Sem backend, mantém o comportamento anterior.
  useEffect(() => {
    let ativo = true;
    api.get('/dashboard/layout').then(({ data }) => {
      if (!ativo || !data?.available) return;
      backendDisponivel.current = true;
      const pessoal = Array.isArray(data.pessoal?.widgets) ? normalizarTitulosWidgets(data.pessoal.widgets) : null;
      const empresa = Array.isArray(data.empresa?.widgets) ? normalizarTitulosWidgets(data.empresa.widgets) : null;
      setLayoutsSalvos({ pessoal, empresa });
      if (Array.isArray(data.efetivo) && data.efetivo.length) {
        const efetivo = normalizarTitulosWidgets(data.efetivo);
        setWidgets(efetivo);
        setFonte(data.fonte === 'empresa' ? 'empresa' : 'pessoal');
        try { localStorage.setItem(chave, JSON.stringify(efetivo)); } catch { /* cache opcional */ }
        return;
      }
      let local: WidgetDash[] | null = null;
      try {
        const bruto = localStorage.getItem(chave);
        const parsed = bruto ? JSON.parse(bruto) : null;
        if (Array.isArray(parsed) && parsed.length) local = normalizarTitulosWidgets(parsed);
      } catch { /* sem local */ }
      if (local) {
        setFonte('local');
        api.put('/dashboard/layout/pessoal', { widgets: local })
          .then(() => { if (ativo) { setFonte('pessoal'); setLayoutsSalvos((a) => ({ ...a, pessoal: local })); } })
          .catch(() => { /* segue local; próxima edição tenta de novo */ });
      } else {
        setFonte('padrao');
      }
    }).catch(() => { /* backend indisponível: segue no navegador */ });
    return () => { ativo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);

  const trocarEscopo = useCallback((novo: 'pessoal' | 'empresa') => {
    setEscopo(novo);
    escopoRef.current = novo;
    const salvo = layoutsSalvos[novo];
    setWidgets(salvo && salvo.length ? salvo : layoutPadrao());
    setFonte(salvo ? novo : 'padrao');
  }, [layoutsSalvos]);

  const restaurarPadrao = useCallback(() => {
    const alvo = escopoRef.current;
    if (backendDisponivel.current) {
      api.delete(`/dashboard/layout/${alvo}`).catch(() => {
        setAvisoSalvar('Não foi possível remover o layout salvo na conta agora.');
      });
    }
    setLayoutsSalvos((atual) => ({ ...atual, [alvo]: null }));
    if (alvo === 'pessoal' && layoutsSalvos.empresa?.length) {
      setWidgets(layoutsSalvos.empresa);
      setFonte('empresa');
      try { localStorage.setItem(chave, JSON.stringify(layoutsSalvos.empresa)); } catch { /* cache opcional */ }
    } else {
      const padrao = layoutPadrao();
      setWidgets(padrao);
      try { localStorage.setItem(chave, JSON.stringify(padrao)); } catch { /* cache opcional */ }
      setFonte('padrao');
    }
  }, [chave, layoutsSalvos.empresa]);

  const salvar = useCallback((lista: WidgetDash[]) => {
    setWidgets(lista);
    persistir(lista);
  }, [persistir]);

  // Persistência debounced do arrasto/redimensionamento.
  const widgetsRef = useRef(widgets);
  widgetsRef.current = widgets;
  const timerPersistir = useRef<number | undefined>(undefined);
  const persistirDebounced = useCallback(() => {
    window.clearTimeout(timerPersistir.current);
    timerPersistir.current = window.setTimeout(() => persistir(widgetsRef.current), 350);
  }, [persistir]);
  useEffect(() => () => window.clearTimeout(timerPersistir.current), []);

  const mover = useCallback((id: string, patch: Partial<WidgetDash>) => {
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
      if (novo.x === alvo.x && novo.y === alvo.y && novo.w === alvo.w && novo.h === alvo.h) return atual;
      if (atual.some((o) => colide(novo, o))) return atual;
      return atual.map((w) => (w.id === id ? novo : w));
    });
    persistirDebounced();
  }, [persistirDebounced]);

  const iniciarArrasto = useCallback((e: React.PointerEvent, widget: WidgetDash, modo: 'mover' | 'redimensionar') => {
    e.preventDefault();
    e.stopPropagation();
    const larguraGrade = gradeRef.current?.clientWidth || 1200;
    const unidadeX = larguraGrade / COLUNAS;
    const inicioX = e.clientX;
    const inicioY = e.clientY;
    const original = { ...widget };
    let ultimoDx = 0;
    let ultimoDy = 0;
    let quadro = 0;
    const aoMover = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - inicioX) / unidadeX);
      const dy = Math.round((ev.clientY - inicioY) / (ALTURA_LINHA + 12));
      if (dx === ultimoDx && dy === ultimoDy) return; // mesma célula: nada muda
      ultimoDx = dx;
      ultimoDy = dy;
      cancelAnimationFrame(quadro);
      quadro = requestAnimationFrame(() => {
        if (modo === 'mover') mover(widget.id, { x: original.x + dx, y: original.y + dy });
        else mover(widget.id, { w: original.w + dx, h: original.h + dy });
      });
    };
    const aoSoltar = () => {
      cancelAnimationFrame(quadro);
      window.removeEventListener('pointermove', aoMover);
      window.removeEventListener('pointerup', aoSoltar);
      persistir(widgetsRef.current);
    };
    window.addEventListener('pointermove', aoMover);
    window.addEventListener('pointerup', aoSoltar);
  }, [mover, persistir]);

  const aplicarNovo = useCallback((rascunho: RascunhoCard) => {
    const modelo = MODELOS.find((m) => m.tipo === rascunho.tipo)!;
    setWidgets((atual) => {
      const pos = posicaoLivre(atual, modelo.w, modelo.h);
      const lista = [...atual, {
        id: `w-${Date.now()}`, tipo: rascunho.tipo, metrica: rascunho.metrica,
        titulo: rascunho.titulo.trim() || METRICAS.find((m) => m.id === rascunho.metrica)!.label,
        cor: rascunho.cor, corBorda: rascunho.corBorda, larguraBorda: rascunho.larguraBorda,
        ...pos, w: modelo.w, h: modelo.h,
      }];
      persistir(lista);
      return lista;
    });
    setBiblioteca(false);
    setEditando(true);
  }, [persistir]);

  const linhas = useMemo(() => widgets.reduce((m, w) => Math.max(m, w.y + w.h), 2), [widgets]);
  const posicoesEmpilhadas = useMemo(() => {
    const mapa = new Map<string, number>();
    let linha = 0;
    [...widgets].sort((a, b) => a.y - b.y || a.x - b.x).forEach((w) => { mapa.set(w.id, linha); linha += w.h; });
    return mapa;
  }, [widgets]);

  if (!podeVerPainel) return null;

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
                <button type="button" onClick={() => setBiblioteca(true)}
                  className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-bold text-white" style={{ background: 'var(--tema-botao)' }}>
                  <Plus size={16} /> Adicionar card
                </button>
                {user?.empresa_id && (
                <div role="group" aria-label="Escopo do layout" className="flex overflow-hidden rounded-lg border" style={{ borderColor: 'var(--tema-borda)' }}>
                  <button type="button" onClick={() => trocarEscopo('pessoal')} aria-pressed={escopo === 'pessoal'}
                    className="min-h-11 px-3 text-sm font-bold"
                    style={escopo === 'pessoal' ? { background: 'var(--tema-botao)', color: '#fff' } : undefined}>
                    Meu layout
                  </button>
                  <button type="button" onClick={() => trocarEscopo('empresa')} aria-pressed={escopo === 'empresa'}
                    className="min-h-11 px-3 text-sm font-bold"
                    style={escopo === 'empresa' ? { background: 'var(--tema-botao)', color: '#fff' } : undefined}>
                    Modelo da empresa
                  </button>
                </div>
                )}
                <button type="button" onClick={restaurarPadrao}
                  className="flex min-h-11 items-center gap-1 rounded-lg border px-3 text-sm font-semibold" style={{ borderColor: 'var(--tema-borda)' }}>
                  <RotateCcw size={15} /> {escopo === 'empresa' ? 'Remover modelo' : 'Usar modelo/padrão'}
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
      {erroMetricas && (
        <p className="text-xs font-semibold text-amber-700" role="status">
          Métricas do painel indisponíveis agora — os números podem estar desatualizados.
        </p>
      )}
      {editando && (
        <p className="text-xs" style={{ color: 'var(--tema-texto-suave)' }}>
          Arraste pelo título para posicionar, puxe o canto inferior direito para redimensionar.
          No teclado: setas movem, Shift + setas redimensionam.{' '}
          {escopo === 'empresa'
            ? 'Editando o modelo da empresa: vale como padrão para a equipe que não tem layout pessoal.'
            : 'Editando seu layout pessoal: segue sua conta em qualquer navegador ou aparelho.'}
        </p>
      )}

      <div ref={gradeRef} data-testid="dashboard-grade" className="grid gap-3.5"
        style={{
          gridTemplateColumns: `repeat(${colunasTela}, minmax(0, 1fr))`,
          gridAutoRows: `${ALTURA_LINHA}px`,
          minHeight: (colunasTela < COLUNAS ? widgets.reduce((a, w) => a + w.h, 0) : linhas) * (ALTURA_LINHA + 12),
        }}>
        {widgets.map((widget) => {
          const teclado = (e: React.KeyboardEvent) => {
            if (!editando) return;
            const passo: Record<string, Partial<WidgetDash>> = e.shiftKey
              ? { ArrowRight: { w: widget.w + 1 }, ArrowLeft: { w: widget.w - 1 }, ArrowDown: { h: widget.h + 1 }, ArrowUp: { h: widget.h - 1 } }
              : { ArrowRight: { x: widget.x + 1 }, ArrowLeft: { x: widget.x - 1 }, ArrowDown: { y: widget.y + 1 }, ArrowUp: { y: widget.y - 1 } };
            if (passo[e.key]) { e.preventDefault(); mover(widget.id, passo[e.key]); }
          };
          const clicavel = !editando && Boolean(METRICAS_CHAMADOS.includes(widget.metrica) || (onNavegarMetrica && widget.metrica !== 'relogio'));
          const ativarCard = () => {
            if (editando) return;
            if (METRICAS_CHAMADOS.includes(widget.metrica)) onAbrirPendencias(widget.metrica);
            else if (onNavegarMetrica && widget.metrica !== 'relogio') onNavegarMetrica(widget.metrica);
          };
          return (
            <article key={widget.id} data-testid="dashboard-widget" tabIndex={editando || clicavel ? 0 : undefined}
              role={clicavel ? 'button' : undefined}
              aria-label={`${widget.titulo}. ${editando ? 'Setas movem, Shift e setas redimensionam.' : clicavel ? 'Enter abre o destino do card.' : ''}`}
              onKeyDown={(e) => {
                teclado(e);
                if (clicavel && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ativarCard(); }
              }}
              onClick={ativarCard}
              className={`relative overflow-hidden rounded-xl shadow-[0_2px_0_rgba(78,98,83,0.08)] ${clicavel ? 'cursor-pointer' : ''} ${editando ? 'outline-dashed outline-2 outline-offset-2' : ''}`}
              style={{
                gridColumn: `${Math.min(colunasTela - 1, Math.floor(widget.x * escalaX)) + 1} / span ${Math.max(2, Math.min(colunasTela, Math.round(widget.w * escalaX)))}`,
                gridRow: `${(colunasTela < COLUNAS ? (posicoesEmpilhadas.get(widget.id) ?? widget.y) : widget.y) + 1} / span ${widget.h}`,
                background: 'var(--tema-card)',
                border: `${widget.larguraBorda ?? 1}px solid ${widget.corBorda ?? 'var(--tema-borda)'}`,
                color: 'var(--tema-texto)',
                outlineColor: editando ? 'var(--tema-acento)' : undefined,
              }}>
              {!['contador', 'contador-cor', 'contador-gradiente'].includes(widget.tipo) && (
                <h3 className="pointer-events-none absolute left-4 top-3 z-10 max-w-[80%] truncate text-xs font-bold uppercase tracking-wide"
                  style={{ color: 'var(--tema-texto-suave)' }}>{widget.titulo}</h3>
              )}
              <div className="h-full"><ConteudoWidget widget={widget} valores={valores} /></div>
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
                    <EditorWidget widget={widget}
                      onSalvar={(patch) => salvar(widgets.map((w) => w.id === widget.id ? { ...w, ...patch } : w))} />
                  )}
                </>
              )}
            </article>
          );
        })}
      </div>

      <p className="text-xs" style={{ color: 'var(--tema-texto-suave)' }} role="status">
        {avisoSalvar || (fonte === 'pessoal'
          ? 'Layout pessoal salvo na sua conta.'
          : fonte === 'empresa'
            ? 'Mostrando o modelo da empresa (você ainda não tem layout pessoal).'
            : fonte === 'padrao'
              ? 'Mostrando o layout padrão do sistema.'
              : 'Layout salvo neste navegador.')}
      </p>

      {biblioteca && (
        <BibliotecaCards valores={valores} onFechar={() => setBiblioteca(false)} onAplicar={aplicarNovo} />
      )}
    </section>
  );
};
