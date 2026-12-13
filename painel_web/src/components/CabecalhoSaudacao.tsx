import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';

// Cabeçalho superior: à esquerda só a saudação com o nome (fonte maior,
// proporcional à barra) e a data por extenso embaixo. Sem texto de resumo
// (redundante com o Dashboard) e sem chip de pendências (a Central flutuante
// dos clientes já cobre isso; para o super-admin ela nem aparece).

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
        <p className="truncate text-lg font-bold sm:text-xl" style={{ color: 'var(--tema-texto-titulo, #1c2b22)' }}>
          {saudacao}{nome ? `, ${nome}` : ''}
        </p>
        <p className="hidden truncate text-[13px] min-[560px]:block" style={{ color: 'var(--tema-texto-suave, #57503f)' }}>
          {dataPorExtenso(agora)}
        </p>
      </div>
  );
};
