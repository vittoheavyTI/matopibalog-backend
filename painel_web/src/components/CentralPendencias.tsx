import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardList, X } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';

// Central de Pendências: botão na barra superior com contador e painel
// centralizado (igual aos tickets) com todas as pendências juntas.
// São pendências da operação dos clientes (manutenção, documentos, ativos
// sem motorista) — não suporte da plataforma. Por isso a Central é oculta
// para o super-admin e permanece para os usuários das empresas.
// Resolver tem trava: pendência real listada não some por clique. O botão
// explica que a liberação ocorre no sistema/setor responsável conferindo
// no fluxo de origem (onResolver leva até ele); só então ela sai da Central.
// Aqui o operador assume, agenda a resolução ou adia com motivo, com SLA.

export type Pendencia = {
  key: string;
  source: string;
  code: string;
  entity_id: string;
  titulo: string;
  detalhe: string;
  prioridade: 'alta' | 'media' | 'baixa';
  status: 'aberta' | 'agendada' | 'adiada';
  sla_due_at?: string | null;
  sla_vencido?: boolean;
  responsible_name?: string | null;
  scheduled_for?: string | null;
  snoozed_until?: string | null;
  snooze_reason?: string | null;
};

type Periodo = 'hoje' | 'semana' | 'mes' | 'todas';
type FiltroResumo = 'abertas' | 'vencido' | 'vencem7' | 'agendadas' | null;

export type SlaRules = Record<string, Record<string, number>>;

type SlaSettings = {
  rules: SlaRules;
  defaults: SlaRules;
  configured: boolean;
  available: boolean;
};

// Rótulos dos prazos editáveis por tipo de pendência. Os valores vêm da
// empresa (backend); aqui só a apresentação, em linguagem de operador.
const SLA_CAMPOS: { code: string; titulo: string; campos: { field: string; label: string; min: number; max: number }[] }[] = [
  { code: 'maintenance_open', titulo: 'Manutenção aberta', campos: [
    { field: 'sla_days', label: 'Prazo após a abertura (dias)', min: 0, max: 365 },
  ] },
  { code: 'assets_without_assignment', titulo: 'Ativo sem composição ou motorista', campos: [
    { field: 'sla_days', label: 'Prazo após o cadastro do ativo (dias)', min: 0, max: 365 },
  ] },
  { code: 'compositions_without_driver', titulo: 'Composição sem motorista', campos: [
    { field: 'sla_days', label: 'Prazo após o cadastro da composição (dias)', min: 0, max: 365 },
  ] },
  { code: 'maintenance_scheduled', titulo: 'Manutenção agendada', campos: [
    { field: 'sla_offset_days', label: 'Prazo em relação à data agendada (dias; negativo vence antes)', min: -30, max: 365 },
    { field: 'fallback_days', label: 'Sem data agendada: prazo a partir de hoje (dias)', min: 0, max: 365 },
  ] },
  { code: 'documents_expired', titulo: 'Documento vencido', campos: [
    { field: 'grace_days', label: 'Tolerância após o vencimento (dias)', min: 0, max: 365 },
  ] },
  { code: 'documents_expiring', titulo: 'Documento vencendo', campos: [
    { field: 'window_days', label: 'Avisar a partir de (dias antes do vencimento)', min: 1, max: 365 },
    { field: 'priority_days', label: 'Prioridade média a partir de (dias antes do vencimento)', min: 0, max: 365 },
    { field: 'sla_days_before_expiry', label: 'SLA vence (dias antes do vencimento)', min: 0, max: 365 },
  ] },
];

const prioridadeLabel: Record<Pendencia['prioridade'], string> = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };
const prioridadeClass: Record<Pendencia['prioridade'], string> = {
  alta: 'bg-red-100 text-red-800',
  media: 'bg-amber-100 text-amber-800',
  baixa: 'bg-gray-100 text-gray-700',
};

// datetime-local é horário de parede do operador (ex.: 09:00 em -03). Enviar
// cru fazia o backend (UTC) gravar 09:00Z e a tela exibir 06:00. Converter
// para ISO com o fuso do navegador preserva o horário escolhido.
export const paraIsoLocal = (valor: string) => {
  const date = new Date(valor);
  return Number.isNaN(date.getTime()) ? valor : date.toISOString();
};

const fmtData = (iso?: string | null) => {
  if (!iso) return '-';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const dentroDoPeriodo = (item: Pendencia, periodo: Periodo, agora: Date) => {
  if (periodo === 'todas') return true;
  if (!item.sla_due_at) return periodo === 'mes';
  const dias = periodo === 'hoje' ? 0 : periodo === 'semana' ? 7 : 30;
  const limite = new Date(agora);
  limite.setHours(23, 59, 59, 999);
  limite.setDate(limite.getDate() + dias);
  return new Date(item.sla_due_at).getTime() <= limite.getTime();
};

export const CentralPendencias: React.FC<{
  canManage: boolean;
  canConfigureSla?: boolean;
  onResolver: (code: string) => void;
  refreshKey?: number;
  abrirSignal?: { n: number; periodo: Periodo };
  onAtualizar?: () => void;
}> = ({ canManage, canConfigureSla = false, onResolver, refreshKey = 0, abrirSignal, onAtualizar }) => {
  const { user } = useAuth();
  const ehSuperAdmin = user?.is_super_admin === true;
  const [aberto, setAberto] = useState(false);
  const [items, setItems] = useState<Pendencia[]>([]);
  const [stateAvailable, setStateAvailable] = useState(true);
  const [periodo, setPeriodo] = useState<Periodo>('semana');
  const [prioridade, setPrioridade] = useState('');
  const [filtroResumo, setFiltroResumo] = useState<FiltroResumo>(null);
  const [travaResolver, setTravaResolver] = useState('');
  const [erro, setErro] = useState('');
  const [sucesso, setSucesso] = useState('');
  const [salvando, setSalvando] = useState('');
  const [form, setForm] = useState<Record<string, { quando: string; motivo: string }>>({});
  const [slaSettings, setSlaSettings] = useState<SlaSettings | null>(null);
  const [slaAberto, setSlaAberto] = useState(false);
  const [slaForm, setSlaForm] = useState<Record<string, string>>({});
  const [salvandoSla, setSalvandoSla] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const { data } = await api.get('/fleet/pendencias');
      setItems(data?.items || []);
      setStateAvailable(data?.state_available !== false);
      if (data?.sla_settings) setSlaSettings(data.sla_settings);
      setErro('');
    } catch {
      setErro('Não foi possível carregar as pendências agora.');
    }
  }, []);

  useEffect(() => { if (!ehSuperAdmin) void carregar(); }, [carregar, refreshKey, ehSuperAdmin]);

  useEffect(() => {
    if (!aberto) return undefined;
    const aoTeclar = (event: KeyboardEvent) => { if (event.key === 'Escape') setAberto(false); };
    document.addEventListener('keydown', aoTeclar);
    return () => document.removeEventListener('keydown', aoTeclar);
  }, [aberto]);

  useEffect(() => {
    if (!sucesso) return undefined;
    const timer = window.setTimeout(() => setSucesso(''), 3500);
    return () => window.clearTimeout(timer);
  }, [sucesso]);

  useEffect(() => {
    const abrir = (event: Event) => {
      const periodoEvento = (event as CustomEvent<{ periodo?: Periodo }>).detail?.periodo;
      if (periodoEvento) setPeriodo(periodoEvento);
      setAberto(true);
      void carregar();
    };
    window.addEventListener('central-pendencias:abrir', abrir);
    return () => window.removeEventListener('central-pendencias:abrir', abrir);
  }, [carregar]);

  useEffect(() => {
    if (abrirSignal && abrirSignal.n > 0) {
      setPeriodo(abrirSignal.periodo);
      setAberto(true);
      void carregar();
    }
  }, [abrirSignal, carregar]);

  const abertas = items.filter((i) => i.status === 'aberta').length;
  const vencidas = items.filter((i) => i.sla_vencido).length;
  const vencem7 = items.filter((i) => !i.sla_vencido && i.sla_due_at
    && new Date(i.sla_due_at).getTime() <= Date.now() + 7 * 86400000).length;
  const agendadas = items.filter((i) => i.status === 'agendada' || i.status === 'adiada').length;
  const visiveis = useMemo(() => {
    const agora = new Date();
    const noResumo = (i: Pendencia) => {
      if (!filtroResumo) return true;
      if (filtroResumo === 'abertas') return i.status === 'aberta';
      if (filtroResumo === 'vencido') return Boolean(i.sla_vencido);
      if (filtroResumo === 'agendadas') return i.status === 'agendada' || i.status === 'adiada';
      return !i.sla_vencido && Boolean(i.sla_due_at)
        && new Date(i.sla_due_at as string).getTime() <= agora.getTime() + 7 * 86400000;
    };
    return items.filter((i) => dentroDoPeriodo(i, periodo, agora) && noResumo(i)
      && (!prioridade || i.prioridade === prioridade));
  }, [items, periodo, prioridade, filtroResumo]);

  const agir = async (item: Pendencia, body: Record<string, unknown>) => {
    setSalvando(item.key);
    setErro('');
    setSucesso('');
    try {
      await api.patch(`/fleet/pendencias/${encodeURIComponent(item.key)}`, body);
      await carregar();
      const mensagens: Record<string, string> = {
        assume: 'Pendência assumida.',
        schedule: 'Resolução agendada.',
        snooze: 'Pendência adiada.',
        resume: 'Pendência retomada.',
      };
      setSucesso(mensagens[String(body.action)] || 'Pendência atualizada.');
      onAtualizar?.();
    } catch (error) {
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setErro(message || 'Não foi possível atualizar a pendência.');
    } finally {
      setSalvando('');
    }
  };

  const abrirSla = () => {
    const rules = slaSettings?.rules || {};
    const inicial: Record<string, string> = {};
    SLA_CAMPOS.forEach(({ code, campos }) => campos.forEach(({ field }) => {
      inicial[`${code}.${field}`] = String(rules[code]?.[field] ?? slaSettings?.defaults?.[code]?.[field] ?? '');
    }));
    setSlaForm(inicial);
    setSlaAberto((atual) => !atual);
  };

  const restaurarPadroesSla = () => {
    const defaults = slaSettings?.defaults || {};
    const inicial: Record<string, string> = {};
    SLA_CAMPOS.forEach(({ code, campos }) => campos.forEach(({ field }) => {
      inicial[`${code}.${field}`] = String(defaults[code]?.[field] ?? '');
    }));
    setSlaForm(inicial);
  };

  const salvarSla = async () => {
    setErro('');
    const rules: SlaRules = {};
    for (const { code, campos } of SLA_CAMPOS) {
      rules[code] = {};
      for (const { field, min, max } of campos) {
        const valor = Number(slaForm[`${code}.${field}`]);
        if (!Number.isInteger(valor) || valor < min || valor > max) {
          setErro('Prazos (SLA) devem ser números inteiros de dias, dentro dos limites de cada campo.');
          return;
        }
        rules[code][field] = valor;
      }
    }
    setSalvandoSla(true);
    setErro('');
    setSucesso('');
    try {
      const { data } = await api.put('/fleet/pendencias/sla', { rules });
      if (data?.rules) setSlaSettings(data);
      await carregar();
      setSucesso('Prazos (SLA) da empresa salvos.');
      onAtualizar?.();
    } catch (error) {
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setErro(message || 'Não foi possível salvar os prazos (SLA).');
    } finally {
      setSalvandoSla(false);
    }
  };

  if (ehSuperAdmin) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        aria-label={`Abrir central de pendências, ${abertas} abertas`}
        className="inline-flex min-h-11 items-center gap-2 rounded-full bg-gray-900 px-3 py-2 text-sm font-bold text-white shadow hover:bg-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        <ClipboardList size={18} aria-hidden="true" />
        Pendências
        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${vencidas ? 'bg-red-600 text-white' : 'bg-amber-400 text-gray-900'}`}>{abertas}</span>
      </button>

      {aberto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3" role="dialog" aria-modal="true" aria-labelledby="central-pendencias-titulo"
          onClick={(event) => { if (event.target === event.currentTarget) setAberto(false); }}>
          <section className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <header className="flex items-start justify-between gap-3 border-b border-gray-200 px-4 py-3">
              <div>
                <h2 id="central-pendencias-titulo" className="text-lg font-bold text-gray-900">Central de Pendências</h2>
                <p className="text-sm text-gray-500">{abertas} aberta(s){vencidas ? ` · ${vencidas} com SLA vencido` : ''}. Resolva, agende ou adie sem sair do trabalho.</p>
              </div>
              <button type="button" onClick={() => setAberto(false)} aria-label="Fechar central de pendências"
                className="rounded-lg border border-gray-300 p-2 text-gray-700 hover:bg-gray-50">
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="flex flex-wrap gap-2 px-4 pt-3" role="group" aria-label="Filtrar pendências pelo resumo">
              {([
                ['abertas', `${abertas} abertas`],
                ['vencido', `${vencidas} com SLA vencido`],
                ['vencem7', `${vencem7} vencem em até 7 dias`],
                ['agendadas', `${agendadas} agendadas ou adiadas`],
              ] as [Exclude<FiltroResumo, null>, string][]).map(([chave, rotulo]) => (
                <button key={chave} type="button" aria-pressed={filtroResumo === chave}
                  onClick={() => setFiltroResumo((atual) => (atual === chave ? null : chave))}
                  className={`rounded-full px-3 py-1.5 text-sm font-semibold ${filtroResumo === chave ? 'bg-green-700 text-white' : 'border border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                  {rotulo}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-3">
              {(['hoje', 'semana', 'mes', 'todas'] as Periodo[]).map((p) => (
                <button key={p} type="button" onClick={() => setPeriodo(p)} aria-pressed={periodo === p}
                  className={`rounded-full px-3 py-1.5 text-sm font-semibold ${periodo === p ? 'bg-green-700 text-white' : 'border border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                  {p === 'hoje' ? 'Hoje' : p === 'semana' ? 'Semana' : p === 'mes' ? 'Mês' : 'Todas'}
                </button>
              ))}
              <label className="ml-auto text-xs font-medium text-gray-600">Prioridade
                <select value={prioridade} onChange={(event) => setPrioridade(event.target.value)}
                  className="ml-2 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
                  <option value="">Todas</option>
                  <option value="alta">Alta</option>
                  <option value="media">Média</option>
                  <option value="baixa">Baixa</option>
                </select>
              </label>
              {canConfigureSla && (
                <button type="button" onClick={abrirSla} aria-expanded={slaAberto}
                  className="rounded-full border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                  Prazos (SLA)
                </button>
              )}
            </div>

            {canConfigureSla && slaAberto && (
              <section aria-labelledby="central-sla-titulo" className="border-b border-gray-100 px-4 py-3">
                <h3 id="central-sla-titulo" className="text-sm font-bold text-gray-900">Prazos (SLA) da empresa</h3>
                <p className="mt-1 text-xs text-gray-500">
                  Limites definidos pela empresa por tipo de pendência. Valem para as pendências sem prazo
                  individual ajustado; a alteração fica registrada em auditoria.
                </p>
                {slaSettings && !slaSettings.available ? (
                  <p className="mt-2 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    A configuração fica disponível após a migration 091 em produção. Até lá valem os prazos padrão.
                  </p>
                ) : (
                  <>
                    <div className="mt-3 grid gap-3">
                      {SLA_CAMPOS.map(({ code, titulo, campos }) => (
                        <fieldset key={code} className="rounded-lg border border-gray-100 p-3">
                          <legend className="px-1 text-sm font-bold text-gray-800">{titulo}</legend>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {campos.map(({ field, label, min, max }) => (
                              <label key={field} className="text-xs font-medium text-gray-600">{label}
                                <input type="number" inputMode="numeric" step={1} min={min} max={max} required
                                  aria-label={`${titulo}: ${label}`}
                                  value={slaForm[`${code}.${field}`] ?? ''}
                                  onChange={(event) => setSlaForm({ ...slaForm, [`${code}.${field}`]: event.target.value })}
                                  className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm" />
                                <span className="mt-0.5 block text-[11px] text-gray-400">
                                  Padrão: {slaSettings?.defaults?.[code]?.[field] ?? '-'} dia(s)
                                </span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      ))}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" disabled={salvandoSla} onClick={salvarSla}
                        className="rounded-lg bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60">
                        Salvar prazos
                      </button>
                      <button type="button" disabled={salvandoSla} onClick={restaurarPadroesSla}
                        className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                        Restaurar padrões
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}

            {sucesso && <div role="status" className="mx-4 mt-3 rounded-lg border border-green-100 bg-green-50 px-3 py-2 text-sm font-semibold text-green-800">{sucesso}</div>}
            {erro && <div role="alert" className="mx-4 mt-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{erro}</div>}
            {!stateAvailable && (
              <div className="mx-4 mt-3 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Assumir, agendar e adiar ficam disponíveis após a migration 090 em produção.
              </div>
            )}

            <ul className="flex-1 divide-y divide-gray-100 overflow-y-auto px-4">
              {visiveis.length === 0 && (
                <li className="flex items-center gap-2 py-6 text-sm font-semibold text-green-800">
                  <CheckCircle2 size={18} aria-hidden="true" /> Nenhuma pendência neste período.
                </li>
              )}
              {visiveis.map((item) => {
                const f = form[item.key] || { quando: '', motivo: '' };
                const setF = (patch: Partial<typeof f>) => setForm({ ...form, [item.key]: { ...f, ...patch } });
                return (
                  <li key={item.key} className="py-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-bold text-gray-900">{item.titulo}</p>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${prioridadeClass[item.prioridade]}`}>{prioridadeLabel[item.prioridade]}</span>
                    </div>
                    <p className="text-sm text-gray-600">{item.detalhe}</p>
                    <p className={`mt-1 flex items-center gap-1 text-xs font-semibold ${item.sla_vencido ? 'text-red-700' : 'text-gray-500'}`}>
                      {item.sla_vencido && <AlertTriangle size={14} aria-hidden="true" />}
                      SLA até {fmtData(item.sla_due_at)}{item.sla_vencido ? ' · vencido' : ''}
                      {item.responsible_name ? ` · Responsável: ${item.responsible_name}` : ' · Sem responsável'}
                    </p>
                    {item.status === 'adiada' && (
                      <p className="mt-1 text-xs text-amber-800">Adiada até {fmtData(item.snoozed_until)}{item.snooze_reason ? ` · Motivo: ${item.snooze_reason}` : ''}</p>
                    )}
                    {item.status === 'agendada' && (
                      <p className="mt-1 flex items-center gap-1 text-xs text-gray-600"><CalendarClock size={14} aria-hidden="true" /> Resolução agendada para {fmtData(item.scheduled_for)}</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setTravaResolver(item.key)}
                        className="rounded-lg bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800">Resolver</button>
                      {canManage && stateAvailable && (
                        <>
                          <button type="button" disabled={salvando === item.key} onClick={() => agir(item, { action: 'assume' })}
                            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Assumir</button>
                          {item.status !== 'aberta' && (
                            <button type="button" disabled={salvando === item.key} onClick={() => agir(item, { action: 'resume' })}
                              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Retomar</button>
                          )}
                        </>
                      )}
                    </div>
                    {travaResolver === item.key && (
                      <div role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                        <p><strong>Ainda há pendência real no sistema.</strong> Ela não é liberada só pelo clique aqui:
                        o setor responsável confere e libera no fluxo de origem (por exemplo, o documento identificado
                        e liberado pelo responsável). Só depois dessa liberação o Resolver é liberado e a pendência sai da Central.</p>
                        <button type="button" onClick={() => { setAberto(false); onResolver(item.code); }}
                          className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-semibold text-amber-900 hover:bg-amber-100">
                          Abrir no fluxo de origem para conferir e liberar
                        </button>
                      </div>
                    )}
                    {canManage && stateAvailable && (
                      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                        <label className="text-xs font-medium text-gray-600">Quando
                          <input type="datetime-local" aria-label={`Data e hora para ${item.titulo}`} value={f.quando}
                            onChange={(event) => setF({ quando: event.target.value })}
                            className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm" />
                        </label>
                        <button type="button" disabled={salvando === item.key || !f.quando}
                          onClick={() => agir(item, { action: 'schedule', scheduled_for: paraIsoLocal(f.quando) })}
                          className="self-end rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Agendar resolução</button>
                        <button type="button" disabled={salvando === item.key || !f.quando || !f.motivo.trim()}
                          onClick={() => agir(item, { action: 'snooze', snoozed_until: paraIsoLocal(f.quando), reason: f.motivo })}
                          className="self-end rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Adiar</button>
                        <label className="text-xs font-medium text-gray-600 sm:col-span-3">Motivo do adiamento
                          <input value={f.motivo} onChange={(event) => setF({ motivo: event.target.value })}
                            placeholder="Ex.: aguardando retorno da oficina"
                            className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm" />
                        </label>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}
    </>
  );
};
