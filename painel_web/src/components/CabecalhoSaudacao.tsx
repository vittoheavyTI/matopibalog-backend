import React, { useEffect, useRef, useState } from 'react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { agendarIdle } from '../utils/idle';

// Cabeçalho superior: à esquerda só a saudação com o nome (fonte maior,
// proporcional à barra) e a data por extenso embaixo. Sem texto de resumo
// (redundante com o Dashboard) e sem chip de pendências (a Central flutuante
// dos clientes já cobre isso; para o super-admin ela nem aparece).
//
// Saudação e data NÃO dependem do relógio do computador: sincronizam com
// GET /auth/server-time (instante do servidor + fuso da empresa/usuário) e
// avançam localmente pelo deslocamento medido. Se a API falhar, cai para o
// relógio/fuso do aparelho — nunca fica sem saudação.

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

export function timezoneValido(valor?: string | null): string | null {
  if (!valor || typeof valor !== 'string') return null;
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: valor });
    return valor;
  } catch {
    return null;
  }
}

export function horaNoFuso(data: Date, timezone?: string | null): number {
  const tz = timezoneValido(timezone);
  if (!tz) return data.getHours();
  const parte = new Intl.DateTimeFormat('pt-BR', {
    timeZone: tz, hour: 'numeric', hourCycle: 'h23',
  }).formatToParts(data).find((p) => p.type === 'hour');
  const hora = Number(parte?.value);
  return Number.isFinite(hora) ? hora % 24 : data.getHours();
}

export function dataPorExtenso(data: Date, timezone?: string | null): string {
  const tz = timezoneValido(timezone);
  const texto = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    ...(tz ? { timeZone: tz } : {}),
  }).format(data);
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

// Deslocamento servidor − aparelho, compensando metade da latência da
// requisição (estimativa clássica de sincronização de relógio).
export function calcularDeslocamentoServidor(
  serverEpochMs: number,
  inicioAparelhoMs: number,
  fimAparelhoMs: number,
): number {
  return serverEpochMs + (fimAparelhoMs - inicioAparelhoMs) / 2 - fimAparelhoMs;
}

interface RelogioSincronizado {
  deslocamentoMs: number;
  timezone: string | null;
}

export const CabecalhoSaudacao: React.FC = () => {
  const { user } = useAuth();
  const [agora, setAgora] = useState(() => new Date());
  const relogioRef = useRef<RelogioSincronizado>({ deslocamentoMs: 0, timezone: null });
  const [timezone, setTimezone] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;

    let ultimaSync = 0;
    let syncEmVoo = false;
    const sincronizar = async () => {
      // Dedupe: focus + visibilitychange disparam juntos ao voltar à aba e
      // cada um fazia seu /auth/server-time. Um em voo ou sync recente basta;
      // o relógio local já avança pelo deslocamento medido.
      const agoraMs = Date.now();
      if (syncEmVoo || agoraMs - ultimaSync < 60_000) return;
      syncEmVoo = true;
      ultimaSync = agoraMs;
      try {
        const inicio = Date.now();
        const res = await api.get('/auth/server-time');
        const fim = Date.now();
        const serverEpochMs = Number(res?.data?.server_epoch_ms)
          || Date.parse(res?.data?.server_time || '');
        if (!Number.isFinite(serverEpochMs)) return;
        const tz = timezoneValido(res?.data?.timezone);
        relogioRef.current = {
          deslocamentoMs: calcularDeslocamentoServidor(serverEpochMs, inicio, fim),
          timezone: tz,
        };
        if (!cancelado) {
          setTimezone(tz);
          setAgora(new Date(Date.now() + relogioRef.current.deslocamentoMs));
        }
      } catch {
        // Fallback: relógio e fuso do aparelho (comportamento anterior).
      } finally {
        syncEmVoo = false;
      }
    };

    // Primeira sincronização em idle: saudação/data já pintam do relógio do
    // aparelho e corrigem quando o servidor responder, sem competir com os
    // dados úteis pós-login.
    const cancelarIdle = agendarIdle(() => { void sincronizar(); }, 1500);
    // Ressincroniza periodicamente e ao voltar para a aba (relógio do
    // aparelho pode ter sido ajustado / máquina pode ter dormido).
    const timerSync = window.setInterval(sincronizar, 5 * 60_000);
    const aoVoltar = () => { if (document.visibilityState === 'visible') sincronizar(); };
    document.addEventListener('visibilitychange', aoVoltar);
    window.addEventListener('focus', sincronizar);

    // Saudação/data acompanham a virada do período sem recarregar a página.
    const timer = window.setInterval(
      () => setAgora(new Date(Date.now() + relogioRef.current.deslocamentoMs)),
      30_000,
    );
    return () => {
      cancelado = true;
      cancelarIdle();
      window.clearInterval(timer);
      window.clearInterval(timerSync);
      document.removeEventListener('visibilitychange', aoVoltar);
      window.removeEventListener('focus', sincronizar);
    };
  }, [user?.uid, user?.empresa_id]);

  const nome = primeiroNome(user?.nome);
  const saudacao = saudacaoPorHora(horaNoFuso(agora, timezone));

  return (
      <div className="min-w-0 leading-tight">
        <p className="truncate text-lg font-bold sm:text-xl" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
          {saudacao}{nome ? `, ${nome}` : ''}
        </p>
        <p className="hidden truncate text-[13px] min-[560px]:block" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
          {dataPorExtenso(agora, timezone)}
        </p>
      </div>
  );
};
