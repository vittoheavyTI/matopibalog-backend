import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowUpRight, CheckCircle, CreditCard,
  LayoutDashboard, Receipt, Shield, TrendingUp, Wallet,
} from 'lucide-react';
import api from '../api';
import { Faturas } from './Faturas';
import { PainelAssinaturas } from './PainelAssinaturas';
import { calculateContractedMrr, formatCurrency, getActiveRecurringContracts, getContractMonthlyPrice } from '../utils';
import { BarraMetrica, CartaoAncora, CartaoMetrica, DonutStatus, SecaoGrafico } from '../components/FinanceiroMetricas';

const COR_STATUS: Record<string, string> = {
  ativo: '#15803d', trial: '#65a30d', suspenso: '#dc2626',
  bloqueado: '#b91c1c', expirado: '#d97706',
};

type AbaFinanceiro = 'visao-geral' | 'assinaturas' | 'faturas' | 'alertas';

export const PainelFinanceiro: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [stats, setStats] = useState({ receitaTotal: 0, ativas: 0, inadimplentes: 0 });
  const [empresas, setEmpresas] = useState<any[]>([]);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = async () => {
    setErro(null);
    try {
      const response = await api.get('/painel-admin/empresas');
      const lista = response.data || [];
      const contratosAtivos = getActiveRecurringContracts(lista);
      const alertas = lista.filter((e: any) => ['suspenso', 'bloqueado', 'expirado'].includes(e.status));
      setEmpresas(lista);
      setStats({ receitaTotal: calculateContractedMrr(lista), ativas: contratosAtivos.length, inadimplentes: alertas.length });
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar o financeiro. Os valores abaixo podem estar desatualizados.');
    }
  };

  useEffect(() => { carregar(); }, []);

  const abaParam = searchParams.get('aba');
  const abaAtiva: AbaFinanceiro = ['assinaturas', 'faturas', 'alertas'].includes(abaParam || '')
    ? abaParam as AbaFinanceiro
    : 'visao-geral';
  const trocarAba = (aba: AbaFinanceiro) => setSearchParams(aba === 'visao-geral' ? {} : { aba });
  const alertas = empresas.filter((e: any) => ['suspenso', 'bloqueado', 'expirado'].includes(e.status));
  const empresasComMrr = getActiveRecurringContracts(empresas);

  return (
    <div className="space-y-4 animate-fade-in">
      {erro && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
          <span>{erro}</span>
          <button onClick={carregar} className="shrink-0 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700">Tentar novamente</button>
        </div>
      )}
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

      {abaAtiva === 'alertas' && (() => {
        const mrrEmRisco = alertas.reduce((soma: number, e: any) => soma + getContractMonthlyPrice(e), 0);
        const porStatus = Object.entries(alertas.reduce((acc: Record<string, number>, e: any) => { acc[e.status] = (acc[e.status] || 0) + 1; return acc; }, {})).sort((x, y) => y[1] - x[1]);
        const maxAlerta = Math.max(1, ...alertas.map((e: any) => getContractMonthlyPrice(e)));
        return <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <CartaoAncora label="MRR em risco" valor={formatCurrency(mrrEmRisco)} Icon={Wallet}
            badge={`${alertas.length} contas`} acao="Ver faturas para regularizar"
            barras={alertas.map((e: any) => getContractMonthlyPrice(e))} onClick={() => trocarAba('faturas')} />
          {['suspenso', 'bloqueado', 'expirado'].map(st => {
            const n = alertas.filter((e: any) => e.status === st).length;
            return <CartaoMetrica key={st} label={`Contas ${st}s`} valor={String(n)} Icon={AlertTriangle}
              alerta destaque={n > 0} sub={`${empresas.length ? ((n / empresas.length) * 100).toFixed(0) : 0}% das contas`}
              pct={empresas.length ? (n / empresas.length) * 100 : 0} acao="Ver assinaturas"
              onClick={() => trocarAba('assinaturas')} />;
          })}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SecaoGrafico titulo="Valor mensal por conta em alerta" ariaLabel="Gráfico de valor mensal por conta em alerta">
            {alertas.length === 0 && <p className="text-sm text-gray-400 py-6 text-center">Nenhuma conta com alerta financeiro.</p>}
            <div className="space-y-1">{[...alertas].sort((a: any, b: any) => getContractMonthlyPrice(b) - getContractMonthlyPrice(a)).map((e: any) => (
              <BarraMetrica key={e.id} label={e.nome} pctBarra={(getContractMonthlyPrice(e) / maxAlerta) * 100}
                valorTexto={formatCurrency(getContractMonthlyPrice(e))}
                ariaLabel={`${e.nome}: ${formatCurrency(getContractMonthlyPrice(e))} por mês, status ${e.status}. Ver faturas`}
                onClick={() => trocarAba('faturas')} />
            ))}</div>
          </SecaoGrafico>
          <SecaoGrafico titulo="Alertas por status">
            <DonutStatus total={alertas.length} centroLabel="alertas" fatias={porStatus.map(([st, n]) => ({
              chave: st, label: st, n, cor: COR_STATUS[st] || '#9ca3af', acao: 'Ver assinaturas',
              onClick: () => trocarAba('assinaturas'),
            }))} />
          </SecaoGrafico>
        </div>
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
        </>;
      })()}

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
        const metrica = (label: string, valor: string, sub: string, acao: string, aba: AbaFinanceiro, Icon: any, pct?: number, alerta = false) => (
          <button type="button" onClick={() => trocarAba(aba)} aria-label={`${label}: ${valor}. ${acao}`}
            className="group rounded-3xl border border-gray-200/80 bg-white p-5 text-left shadow-[0_2px_16px_rgba(16,59,52,0.06)] transition hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgba(16,59,52,0.12)] focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
            <span className="flex items-start justify-between">
              <span className={`grid h-10 w-10 place-items-center rounded-2xl ${alerta ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}><Icon size={19} /></span>
              <ArrowUpRight size={16} className="text-gray-300 transition group-hover:text-green-700" />
            </span>
            <span className="mt-4 block text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</span>
            <span className={`mt-1 block text-[28px] font-extrabold leading-none tabular-nums ${alerta && stats.inadimplentes ? 'text-red-600' : 'text-gray-900'}`}>{valor}</span>
            <span className="mt-2 block text-xs text-gray-500">{sub}</span>
            {pct !== undefined && (
              <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-gray-100">
                <span className={`block h-full rounded-full ${alerta ? 'bg-gradient-to-r from-red-500 to-orange-400' : 'bg-gradient-to-r from-green-700 to-lime-500'}`} style={{ width: `${Math.min(100, Math.max(pct ? 4 : 0, pct))}%` }} />
              </span>
            )}
            <span className="mt-3 block text-xs font-bold text-green-700">{acao} →</span>
          </button>
        );
        return <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <button type="button" onClick={() => trocarAba('assinaturas')} aria-label={`MRR contratado: ${formatCurrency(stats.receitaTotal)}. Ver assinaturas`}
            className="group relative overflow-hidden vidro-forte-matopiba rounded-3xl p-5 text-left text-gray-900 transition hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
            <span className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-green-200/50 blur-2xl" />
            <span className="flex items-start justify-between">
              <span className="grid h-10 w-10 place-items-center rounded-2xl bg-green-50 text-green-700 ring-1 ring-green-100"><Wallet size={19} /></span>
              <span className="inline-flex items-center gap-1 rounded-full bg-green-50 text-green-700 px-2 py-1 text-[11px] font-bold"><TrendingUp size={12} />ARR {formatCurrency(arr)}</span>
            </span>
            <span className="mt-4 block text-xs font-semibold uppercase tracking-wide text-gray-500">MRR contratado</span>
            <span className="mt-1 block font-serif text-[32px] font-bold leading-none tabular-nums text-green-800">{formatCurrency(stats.receitaTotal)}</span>
            <span className="mt-4 flex h-9 items-end gap-1" aria-hidden="true">
              {[...empresasComMrr].sort((a: any, b: any) => getContractMonthlyPrice(a) - getContractMonthlyPrice(b)).map((e: any) => (
                <span key={e.id} className="w-2.5 rounded-t-md bg-green-500/80" style={{ height: `${Math.max(18, (getContractMonthlyPrice(e) / maxConta) * 100)}%` }} />
              ))}
              {empresasComMrr.length === 0 && <span className="text-xs text-gray-400">Sem mensalidades ativas</span>}
            </span>
            <span className="mt-3 block text-xs font-bold text-green-700">Ver assinaturas →</span>
          </button>
          {metrica('Assinaturas ativas', String(stats.ativas), `${conversao.toFixed(0)}% de ${totalContas} contas`, 'Ver assinaturas', 'assinaturas', CreditCard, conversao)}
          {metrica('Ticket médio mensal', formatCurrency(ticketMedio), 'MRR ÷ assinaturas ativas', 'Ver faturas', 'faturas', Receipt)}
          {metrica('Inadimplência / Alertas', String(stats.inadimplentes), `${pctAlerta.toFixed(0)}% das contas`, 'Resolver alertas', 'alertas', AlertTriangle, pctAlerta, true)}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="vidro-matopiba rounded-3xl p-5" aria-label="Gráfico de MRR por conta">
            <div className="mb-4 flex items-baseline justify-between"><h3 className="font-extrabold text-gray-900">MRR por conta</h3><span className="text-xs text-gray-400">{empresasComMrr.length} contas</span></div>
            {empresasComMrr.length === 0 && <p className="text-sm text-gray-400 py-6 text-center">Nenhuma assinatura ativa com mensalidade.</p>}
            <div className="space-y-3">
              {[...empresasComMrr].sort((a:any,b:any)=>getContractMonthlyPrice(b)-getContractMonthlyPrice(a)).map((e:any) => {
                const valor = getContractMonthlyPrice(e);
                const share = stats.receitaTotal ? (valor / stats.receitaTotal) * 100 : 0;
                return (
                <button key={e.id} type="button" onClick={() => trocarAba('assinaturas')} aria-label={`${e.nome}: ${formatCurrency(valor)} por mês, ${share.toFixed(0)}% do MRR. Ver assinaturas`} className="w-full rounded-2xl p-2 text-left transition hover:bg-green-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
                  <span className="mb-1.5 flex justify-between gap-2 text-xs"><span className="truncate font-semibold text-gray-700">{e.nome}</span><span className="tabular-nums font-extrabold text-gray-900">{formatCurrency(valor)} <span className="font-semibold text-gray-400">· {share.toFixed(0)}%</span></span></span>
                  <span className="block h-2.5 overflow-hidden rounded-full bg-gray-100"><span className="block h-full rounded-full bg-gradient-to-r from-emerald-900 via-green-700 to-lime-500" style={{ width: `${Math.max(4,(valor/maxConta)*100)}%` }} /></span>
                </button>);})}
            </div>
          </section>

          <section className="vidro-matopiba rounded-3xl p-5" aria-label="MRR por plano e contas por status">
            <h3 className="mb-4 font-extrabold text-gray-900">MRR por plano</h3>
            {porPlano.length === 0 && <p className="text-sm text-gray-400 py-3 text-center">Sem MRR por plano.</p>}
            <div className="mb-6 space-y-3">
              {porPlano.map(([nome, valor]) => (
                <div key={nome}>
                  <div className="mb-1.5 flex justify-between text-xs"><span className="font-semibold text-gray-700">{nome}</span><span className="tabular-nums font-extrabold text-gray-900">{formatCurrency(valor)} <span className="font-semibold text-gray-400">· {stats.receitaTotal ? ((valor / stats.receitaTotal) * 100).toFixed(0) : 0}%</span></span></div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-gradient-to-r from-emerald-900 via-green-700 to-lime-500" style={{ width: `${Math.max(4,(valor/maxPlano)*100)}%` }} /></div>
                </div>
              ))}
            </div>
            <h3 className="mb-3 font-extrabold text-gray-900">Contas por status</h3>
            {statusDist.length === 0 ? <span className="text-sm text-gray-400">Nenhuma conta carregada.</span> : (
              <div className="flex flex-wrap items-center gap-5">
                <div className="relative h-[118px] w-[118px] shrink-0" role="img" aria-label={statusDist.map(([st, n]) => `${st}: ${n}`).join(', ')}>
                  <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
                    <circle cx="50" cy="50" r="40" fill="none" stroke="#f3f4f6" strokeWidth="13" />
                    {(() => { let offset = 0; const circ = 2 * Math.PI * 40; return statusDist.map(([st, n]) => {
                      const frac = totalContas ? n / totalContas : 0; const dash = frac * circ;
                      const el = <circle key={st} cx="50" cy="50" r="40" fill="none" stroke={COR_STATUS[st] || '#9ca3af'} strokeWidth="13" strokeDasharray={`${Math.max(0, dash - 2)} ${circ - dash + 2}`} strokeDashoffset={-offset} strokeLinecap="round" />;
                      offset += dash; return el; }); })()}
                  </svg>
                  <div className="absolute inset-0 grid place-items-center text-center">
                    <div><div className="text-2xl font-extrabold tabular-nums text-gray-900">{totalContas}</div><div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">contas</div></div>
                  </div>
                </div>
                <div className="min-w-[170px] flex-1 space-y-1.5">
                  {statusDist.map(([st, n]) => (
                    <button key={st} type="button" onClick={() => trocarAba(['suspenso','bloqueado','expirado'].includes(st) ? 'alertas' : 'assinaturas')} aria-label={`${st}: ${n} contas. ${['suspenso','bloqueado','expirado'].includes(st) ? 'Resolver alertas' : 'Ver assinaturas'}`}
                      className="flex min-h-[44px] w-full items-center gap-2.5 rounded-2xl px-3 text-left text-sm transition hover:bg-green-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: COR_STATUS[st] || '#9ca3af' }} />
                      <span className="flex-1 font-semibold capitalize text-gray-700">{st}</span>
                      <span className="tabular-nums font-extrabold text-gray-900">{n}</span>
                      <span className="w-10 text-right text-xs tabular-nums text-gray-400">{totalContas ? ((n / totalContas) * 100).toFixed(0) : 0}%</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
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
