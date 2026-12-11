import React, { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, ClipboardList, Timer } from 'lucide-react';
import api from '../api';
import { usePermissions } from '../hooks/usePermissions';
import type { Pendencia } from './CentralPendencias';

// Cards visuais do Dashboard com contadores de pendências/SLA. Clicar abre a
// Central de Pendências já no período correspondente. Geometria fixa (título
// em duas linhas reservadas, número no rodapé) e grade adaptativa: alinhado
// com sidebar aberta/recolhida e em qualquer largura de tela.

export type PeriodoPendencias = 'hoje' | 'semana' | 'mes' | 'todas';

type Resumo = { abertas: number; slaVencido: number; vencemSemana: number; agendadasAdiadas: number };

const vazio: Resumo = { abertas: 0, slaVencido: 0, vencemSemana: 0, agendadasAdiadas: 0 };

export const PendenciasDashboardCards: React.FC<{ onAbrir: (periodo: PeriodoPendencias) => void; refreshKey?: number }> = ({ onAbrir, refreshKey = 0 }) => {
  const { can } = usePermissions();
  const podeVer = can('fleet.view');
  const [resumo, setResumo] = useState<Resumo>(vazio);
  const [carregou, setCarregou] = useState(false);

  useEffect(() => {
    if (!podeVer) return;
    let ativo = true;
    api.get('/fleet/pendencias').then(({ data }) => {
      if (!ativo) return;
      const items: Pendencia[] = data?.items || [];
      const limiteSemana = Date.now() + 7 * 24 * 60 * 60 * 1000;
      setResumo({
        abertas: items.filter((i) => i.status === 'aberta').length,
        slaVencido: items.filter((i) => i.sla_vencido).length,
        vencemSemana: items.filter((i) => i.status === 'aberta' && i.sla_due_at
          && new Date(i.sla_due_at).getTime() <= limiteSemana).length,
        agendadasAdiadas: items.filter((i) => i.status !== 'aberta').length,
      });
      setCarregou(true);
    }).catch(() => { if (ativo) setCarregou(true); });
    return () => { ativo = false; };
  }, [podeVer, refreshKey]);

  if (!podeVer) return null;

  const cards: { label: string; valor: number; periodo: PeriodoPendencias; Icon: typeof ClipboardList; classe: string; ancora?: boolean; alerta?: string }[] = [
    { label: 'Pendências abertas', valor: resumo.abertas, periodo: 'todas' as PeriodoPendencias, Icon: ClipboardList, classe: 'bg-emerald-800 text-white border-emerald-800', ancora: true },
    { label: 'SLA vencido', valor: resumo.slaVencido, periodo: 'hoje' as PeriodoPendencias, Icon: AlertTriangle, classe: 'bg-white text-gray-900 border-gray-200', alerta: 'text-red-700' },
    { label: 'Vencem em até 7 dias', valor: resumo.vencemSemana, periodo: 'semana' as PeriodoPendencias, Icon: Timer, classe: 'bg-white text-gray-900 border-gray-200', alerta: 'text-amber-700' },
    { label: 'Agendadas ou adiadas', valor: resumo.agendadasAdiadas, periodo: 'mes' as PeriodoPendencias, Icon: CalendarClock, classe: 'bg-white text-gray-900 border-gray-200', alerta: 'text-green-700' },
  ];

  return (
    <section aria-labelledby="pendencias-dashboard">
      <h2 id="pendencias-dashboard" className="mb-2 text-sm font-bold uppercase text-gray-500">Pendências e SLA</h2>
      <div data-testid="pendencias-dashboard-grid" className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))' }}>
        {cards.map(({ label, valor, periodo, Icon, classe, ancora, alerta }) => (
          <button key={label} type="button" onClick={() => onAbrir(periodo)}
            aria-label={`${label}: ${valor}. Abrir central de pendências`}
            data-testid="pendencias-dashboard-card"
            className={`rounded-2xl border ${classe} p-4 text-left shadow-sm transition hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600`}
            style={{ display: 'grid', gridTemplateRows: '36px 1fr', height: '100%', minHeight: 104 }}>
            <span className={`text-xs font-semibold ${ancora ? 'text-white/85' : 'text-gray-500'}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, height: 36 }}>
              <span data-testid="pendencias-dashboard-icon-slot"
                style={{ display: 'inline-flex', width: 20, height: 20, flex: '0 0 20px', alignItems: 'center', justifyContent: 'center' }}>
                <Icon size={18} strokeWidth={2.25} aria-hidden="true" style={{ display: 'block', width: 18, height: 18, flexShrink: 0 }} />
              </span>
              <span style={{ display: 'block', minHeight: 32, lineHeight: '16px', overflowWrap: 'normal', wordBreak: 'normal' }}>{label}</span>
            </span>
            <span className={`text-3xl font-bold ${!ancora && valor > 0 ? alerta : ''}`} style={{ alignSelf: 'end', lineHeight: '36px', paddingTop: 8 }}>
              {carregou ? valor : '–'}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
};
