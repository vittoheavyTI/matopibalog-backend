import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardList } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import api from '../api';
import type { Pendencia } from './CentralPendencias';

// Cabeçalho superior: à esquerda a saudação com o nome, o resumo da operação
// e a data por extenso; à direita um atalho discreto para as pendências
// abertas (com destaque quando há SLA vencido), que abre a Central no
// Dashboard. Sem permissão de frota, só a saudação ocupa o espaço — nada de
// elemento sem função poluindo a barra.

export function saudacaoPorHora(hora: number): string {
  if (hora >= 5 && hora < 12) return 'Bom dia';
  if (hora >= 12 && hora < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function primeiroNome(nome?: string | null): string {
  const primeiro = (nome || '').trim().split(/\s+/)[0] || '';
  if (!primeiro) return '';
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

export function dataPorExtenso(data: Date): string {
  const texto = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(data);
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

export const CabecalhoSaudacao: React.FC = () => {
  const { user } = useAuth();
  const [agora, setAgora] = useState(() => new Date());

  // Saudação/data acompanham a virada do período sem recarregar a página.
  useEffect(() => {
    const timer = window.setInterval(() => setAgora(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const nome = primeiroNome(user?.nome);
  const saudacao = saudacaoPorHora(agora.getHours());

  return (
      <div className="min-w-0 leading-tight">
        <p className="truncate text-[15px] font-bold sm:text-base" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
          {saudacao}{nome ? `, ${nome}` : ''}
        </p>
        <p className="hidden truncate text-xs min-[560px]:block" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
          Aqui está o resumo da operação · {dataPorExtenso(agora)}
        </p>
      </div>
  );
};

export const CabecalhoPendencias: React.FC = () => {
  const { can } = usePermissions();
  const navigate = useNavigate();
  const podePendencias = can('fleet.view');
  const [pendencias, setPendencias] = useState<{ abertas: number; slaVencido: number } | null>(null);

  useEffect(() => {
    if (!podePendencias) return undefined;
    let ativo = true;
    const carregar = () => {
      api.get('/fleet/pendencias').then(({ data }) => {
        if (!ativo) return;
        const items: Pendencia[] = Array.isArray(data?.items) ? data.items : [];
        setPendencias({
          abertas: items.filter((i) => i.status === 'aberta').length,
          slaVencido: items.filter((i) => i.sla_vencido).length,
        });
      }).catch(() => { if (ativo) setPendencias(null); });
    };
    carregar();
    const timer = window.setInterval(carregar, 120_000);
    return () => { ativo = false; window.clearInterval(timer); };
  }, [podePendencias]);

  if (!podePendencias || !pendencias) return null;
  return (
    <button
      type="button"
      onClick={() => navigate('/?pendencias=1')}
      aria-label={`Abrir Central de Pendências: ${pendencias.abertas} abertas${pendencias.slaVencido ? `, ${pendencias.slaVencido} com SLA vencido` : ''}`}
      title="Abrir Central de Pendências"
      className="hidden min-h-11 shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors min-[720px]:inline-flex"
      style={{
        borderColor: 'var(--tema-card-borda, #ddd6c6)',
        color: 'var(--tema-texto, #1c2b22)',
        background: 'var(--tema-card, rgba(255,255,255,.6))',
      }}
    >
      <ClipboardList size={16} aria-hidden="true" style={{ color: 'var(--tema-acento, #185428)' }} />
      <span className="tabular-nums">{pendencias.abertas}</span>
      <span className="font-medium" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
        {pendencias.abertas === 1 ? 'pendência aberta' : 'pendências abertas'}
      </span>
      {pendencias.slaVencido > 0 && (
        <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700 tabular-nums">
          {pendencias.slaVencido} SLA vencido
        </span>
      )}
    </button>
  );
};
