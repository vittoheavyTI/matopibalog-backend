import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle, CreditCard,
  LayoutDashboard, Receipt, Shield,
} from 'lucide-react';
import api from '../api';
import { Faturas } from './Faturas';
import { PainelAssinaturas } from './PainelAssinaturas';
import { calculateContractedMrr, formatCurrency, getActiveRecurringContracts, getContractMonthlyPrice } from '../utils';
import { ResumoCard } from '../components/ResumoCard';

type AbaFinanceiro = 'visao-geral' | 'assinaturas' | 'faturas' | 'alertas';

export const PainelFinanceiro: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [stats, setStats] = useState({ receitaTotal: 0, ativas: 0, inadimplentes: 0 });
  const [empresas, setEmpresas] = useState<any[]>([]);

  useEffect(() => {
    async function load() {
      const response = await api.get('/painel-admin/empresas');
      const lista = response.data || [];
      const contratosAtivos = getActiveRecurringContracts(lista);
      const alertas = lista.filter((e: any) => ['suspenso', 'bloqueado', 'expirado'].includes(e.status));
      setEmpresas(lista);
      setStats({ receitaTotal: calculateContractedMrr(lista), ativas: contratosAtivos.length, inadimplentes: alertas.length });
    }
    load();
  }, []);

  const abaParam = searchParams.get('aba');
  const abaAtiva: AbaFinanceiro = ['assinaturas', 'faturas', 'alertas'].includes(abaParam || '')
    ? abaParam as AbaFinanceiro
    : 'visao-geral';
  const trocarAba = (aba: AbaFinanceiro) => setSearchParams(aba === 'visao-geral' ? {} : { aba });
  const alertas = empresas.filter((e: any) => ['suspenso', 'bloqueado', 'expirado'].includes(e.status));
  const empresasComMrr = getActiveRecurringContracts(empresas);

  return (
    <div className="space-y-4 animate-fade-in">
      <div className="flex items-center space-x-3 bg-white p-4 rounded-xl shadow-sm border border-gray-100">
        <div className="bg-gray-800 p-2 rounded-lg text-white"><Shield size={24} /></div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-gray-800">Financeiro</h1>
          <p className="text-sm text-gray-500">Receitas, assinaturas, faturas e alertas das contas da plataforma — somente leitura</p>
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-1.5 flex flex-wrap gap-1 shadow-sm">
        {([
          ['visao-geral', 'Visão geral', LayoutDashboard],
          ['assinaturas', 'Assinaturas', CreditCard],
          ['faturas', 'Faturas', Receipt],
          ['alertas', 'Inadimplência / Alertas', AlertTriangle],
        ] as const).map(([aba, label, Icon]) => (
          <button key={aba} onClick={() => trocarAba(aba)} className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${abaAtiva === aba ? 'bg-green-700 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>
            <Icon size={16} />{label}
          </button>
        ))}
      </div>

      {abaAtiva === 'assinaturas' && <PainelAssinaturas embedded />}
      {abaAtiva === 'faturas' && <Faturas embedded />}

      {abaAtiva === 'alertas' && (
        <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-100">
            <h3 className="font-bold text-gray-800">Contas que exigem atenção</h3>
            <p className="text-sm text-gray-500">Contas suspensas, bloqueadas ou expiradas. A regularização continua no fluxo existente de faturas.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead><tr className="bg-gray-50 text-gray-600 text-xs font-bold uppercase tracking-wider"><th className="px-4 py-2.5">Conta</th><th className="px-4 py-2.5">Tipo</th><th className="px-4 py-2.5">Plano</th><th className="px-4 py-2.5">Status</th></tr></thead>
              <tbody className="divide-y divide-gray-50">
                {alertas.map((e: any) => <tr key={e.id}><td className="px-4 py-3 font-semibold text-gray-800">{e.nome}</td><td className="px-4 py-3 text-sm text-gray-600">{e.tipo === 'autonomo' ? 'Autônomo' : 'Empresa / Transportadora'}</td><td className="px-4 py-3 text-sm text-gray-600">{e.planos?.nome || 'Sem plano'}</td><td className="px-4 py-3"><span className="px-2.5 py-1 rounded-full bg-red-50 text-red-700 text-xs font-bold">{e.status}</span></td></tr>)}
                {alertas.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-gray-400">Nenhuma conta com alerta financeiro.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {abaAtiva === 'visao-geral' && (() => {
        const totalContas = empresas.length;
        const ticketMedio = stats.ativas ? stats.receitaTotal / stats.ativas : 0;
        const arr = stats.receitaTotal * 12;
        const conversao = totalContas ? (stats.ativas / totalContas) * 100 : 0;
        const pctAlerta = totalContas ? (stats.inadimplentes / totalContas) * 100 : 0;
        const porPlano = Object.entries(empresasComMrr.reduce((acc: Record<string, number>, e: any) => {
          const nome = e.planos?.nome || 'Sem plano'; acc[nome] = (acc[nome] || 0) + getContractMonthlyPrice(e); return acc;
        }, {})).sort((a, b) => b[1] - a[1]);
        const maxConta = Math.max(1, ...empresasComMrr.map((e: any) => getContractMonthlyPrice(e)));
        const maxPlano = Math.max(1, ...porPlano.map(([, v]) => v));
        const statusDist = Object.entries(empresas.reduce((acc: Record<string, number>, e: any) => {
          const st = e.status || 'sem status'; acc[st] = (acc[st] || 0) + 1; return acc;
        }, {})).sort((a, b) => b[1] - a[1]);
        return <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <ResumoCard ancora label="MRR contratado" valor={formatCurrency(stats.receitaTotal)} sub={`ARR projetado ${formatCurrency(arr)}`} acao="Ver assinaturas" onClick={() => trocarAba('assinaturas')} />
          <ResumoCard label="Assinaturas ativas" valor={String(stats.ativas)} sub={`${conversao.toFixed(0)}% de ${totalContas} contas`} acao="Ver assinaturas" onClick={() => trocarAba('assinaturas')} />
          <ResumoCard label="Ticket médio mensal" valor={formatCurrency(ticketMedio)} sub="MRR ÷ assinaturas ativas" acao="Ver faturas" onClick={() => trocarAba('faturas')} />
          <ResumoCard label="Inadimplência / Alertas" valor={String(stats.inadimplentes)} sub={`${pctAlerta.toFixed(0)}% das contas`} cor="text-red-600" acao="Resolver alertas" onClick={() => trocarAba('alertas')} />
        </div>

        <div className="flex flex-wrap gap-2" aria-label="Ações rápidas do financeiro">
          {([['assinaturas','Assinaturas'],['faturas','Faturas'],['alertas','Inadimplência']] as const).map(([aba,label]) => (
            <button key={aba} type="button" onClick={() => trocarAba(aba)} className="min-h-[44px] px-4 rounded-full bg-white border border-gray-200 text-sm font-semibold text-gray-700 hover:border-green-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">{label} →</button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm" aria-label="Gráfico de MRR por conta">
            <h3 className="font-bold text-gray-800 mb-3">MRR por conta</h3>
            {empresasComMrr.length === 0 && <p className="text-sm text-gray-400 py-6 text-center">Nenhuma assinatura ativa com mensalidade.</p>}
            <div className="space-y-2">
              {[...empresasComMrr].sort((a:any,b:any)=>getContractMonthlyPrice(b)-getContractMonthlyPrice(a)).map((e:any) => (
                <button key={e.id} type="button" onClick={() => trocarAba('assinaturas')} aria-label={`${e.nome}: ${formatCurrency(getContractMonthlyPrice(e))} por mês. Ver assinaturas`} className="w-full text-left rounded-lg p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
                  <span className="flex justify-between text-xs mb-1"><span className="font-semibold text-gray-700 truncate">{e.nome}</span><span className="tabular-nums font-bold text-gray-800">{formatCurrency(getContractMonthlyPrice(e))}</span></span>
                  <span className="block h-3 rounded-full bg-gray-100 overflow-hidden"><span className="block h-full rounded-full bg-green-700" style={{ width: `${Math.max(4,(getContractMonthlyPrice(e)/maxConta)*100)}%` }} /></span>
                </button>
              ))}
            </div>
          </section>

          <section className="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm" aria-label="MRR por plano e contas por status">
            <h3 className="font-bold text-gray-800 mb-3">MRR por plano</h3>
            {porPlano.length === 0 && <p className="text-sm text-gray-400 py-3 text-center">Sem MRR por plano.</p>}
            <div className="space-y-2 mb-4">
              {porPlano.map(([nome, valor]) => (
                <div key={nome}>
                  <div className="flex justify-between text-xs mb-1"><span className="font-semibold text-gray-700">{nome}</span><span className="tabular-nums font-bold">{formatCurrency(valor)}</span></div>
                  <div className="h-3 rounded-full bg-gray-100 overflow-hidden"><div className="h-full rounded-full bg-emerald-800" style={{ width: `${Math.max(4,(valor/maxPlano)*100)}%` }} /></div>
                </div>
              ))}
            </div>
            <h3 className="font-bold text-gray-800 mb-2">Contas por status</h3>
            <div className="flex flex-wrap gap-2">
              {statusDist.map(([st, n]) => (
                <button key={st} type="button" onClick={() => trocarAba(['suspenso','bloqueado','expirado'].includes(st) ? 'alertas' : 'assinaturas')} className="min-h-[44px] px-3 rounded-full bg-gray-50 border border-gray-200 text-xs font-semibold text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">{st}: <span className="tabular-nums">{n}</span></button>
              ))}
              {statusDist.length === 0 && <span className="text-sm text-gray-400">Nenhuma conta carregada.</span>}
            </div>
          </section>
        </div>

        <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between"><h3 className="font-bold text-gray-800">Detalhe do MRR</h3><span className="text-xs text-gray-400">{empresasComMrr.length} conta{empresasComMrr.length !== 1 ? 's' : ''}</span></div>
          <div className="overflow-x-auto"><table className="w-full text-left">
            <thead><tr className="bg-gray-50 text-gray-600 text-xs font-bold uppercase tracking-wider"><th className="px-4 py-2.5 border-b">Conta</th><th className="px-4 py-2.5 border-b">Plano</th><th className="px-4 py-2.5 border-b">Status</th><th className="px-4 py-2.5 border-b text-right">Valor Mensal</th></tr></thead>
            <tbody className="divide-y divide-gray-50">
              {empresasComMrr.map((e: any) => <tr key={e.id} className="hover:bg-gray-50/50">
                <td className="px-4 py-2.5"><p className="font-semibold text-gray-800">{e.nome}</p><p className="text-xs text-gray-400">{e.tipo === 'autonomo' ? 'Autônomo' : 'Empresa / Transportadora'} · {e.cnpj || 'sem documento'}</p></td>
                <td className="px-4 py-2.5 text-sm text-gray-600">{e.planos?.nome || <span className="text-gray-400 italic">Sem plano</span>}</td>
                <td className="px-4 py-2.5"><span className="flex items-center gap-1 text-green-600 text-xs font-bold"><CheckCircle size={13} />Assinatura ativa</span></td>
                <td className="px-4 py-2.5 text-right font-bold text-gray-800 tabular-nums">{formatCurrency(getContractMonthlyPrice(e))}</td>
              </tr>)}
              {empresasComMrr.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-gray-400">Nenhuma assinatura ativa com mensalidade</td></tr>}
            </tbody>
            {empresasComMrr.length > 0 && <tfoot><tr className="bg-gray-50 border-t-2 border-gray-200"><td colSpan={3} className="px-4 py-2.5 text-sm font-bold text-gray-600 uppercase">Total MRR contratado</td><td className="px-4 py-2.5 text-right text-lg font-black text-green-600 tabular-nums">{formatCurrency(stats.receitaTotal)}</td></tr></tfoot>}
          </table></div>
        </div>
        </>;
      })()}
    </div>
  );
};
