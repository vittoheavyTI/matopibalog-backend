import React, { useState, useEffect, useCallback } from 'react';
import { Shield, Search, CheckCircle, XCircle, Clock, CreditCard, Wallet, AlertTriangle, } from 'lucide-react';
import { BarraMetrica, CartaoAncora, CartaoMetrica, DonutStatus, SecaoGrafico } from '../components/FinanceiroMetricas';
import api from '../api';
import { calculateContractedMrr, formatCurrency, formatTechnicalDate, getActiveRecurringContracts, hasActiveRecurringContract } from '../utils';

export const PainelAssinaturas: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const [assinaturas, setAssinaturas] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [tipoFiltro, setTipoFiltro] = useState('todos');
  const [statusFiltro, setStatusFiltro] = useState('todos');
  const [vencimentoFiltro, setVencimentoFiltro] = useState('todos');
  const [planoFiltro, setPlanoFiltro] = useState('todos');

  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const load = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const response = await api.get('/painel-admin/empresas');
      const empresas = response.data;
      const lista = (empresas || []).map((e: any) => ({
        id: e.id,
        empresa: e.nome,
        cnpj: e.cnpj,
        tipo: e.tipo || 'transportadora',
        plano: e.planos?.nome || 'Sem plano',
        valor: e.planos?.preco_mensal || 0,
        planos: e.planos,
        status: e.status ?? null,
        billing_status: e.billing_status,
        asaas_subscription_id: e.asaas_subscription_id,
        inicio: e.trial_started_at || e.created_at,
        vencimento: e.trial_ends_at || null,
      }));
      setAssinaturas(lista);
    } catch (e: any) {
      // Falha não pode parecer "nenhuma assinatura": estado de erro explícito.
      setErro(e?.response?.data?.message || 'Não foi possível carregar as assinaturas. Verifique a conexão e tente novamente.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const planos = Array.from(new Set(assinaturas.map(a => a.plano).filter(Boolean))).sort() as string[];
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const filtered = assinaturas.filter(a => {
    const porBusca = a.empresa.toLowerCase().includes(searchTerm.toLowerCase()) || a.plano.toLowerCase().includes(searchTerm.toLowerCase());
    const porTipo = tipoFiltro === 'todos' || (tipoFiltro === 'autonomos' ? a.tipo === 'autonomo' : a.tipo !== 'autonomo');
    const porStatus = statusFiltro === 'todos' || a.status === statusFiltro;
    const porPlano = planoFiltro === 'todos' || a.plano === planoFiltro;
    const vencimento = a.vencimento ? new Date(a.vencimento) : null;
    const dias = vencimento ? Math.ceil((vencimento.getTime() - hoje.getTime()) / 86400000) : null;
    const porVencimento = vencimentoFiltro === 'todos'
      || (vencimentoFiltro === 'vencidas' && dias !== null && dias < 0)
      || (vencimentoFiltro === 'proximos7' && dias !== null && dias >= 0 && dias <= 7)
      || (vencimentoFiltro === 'sem_data' && !vencimento);
    return porBusca && porTipo && porStatus && porPlano && porVencimento;
  });

  const contratosAtivos = getActiveRecurringContracts(filtered);
  const mrrContratado = calculateContractedMrr(filtered);
  const statusLabel: Record<string, string> = {
    ativo: 'Ativo', trial: 'Trial', suspenso: 'Suspenso', bloqueado: 'Bloqueado', expirado: 'Expirado',
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {!embedded && <div className="flex items-center space-x-3 bg-white p-4 rounded-xl shadow-sm border border-gray-100">
        <div className="bg-gray-800 p-2 rounded-lg text-white"><Shield size={24} /></div>
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Assinaturas</h1>
          <p className="text-sm text-gray-500">Acompanhe planos ativos, trial, vencimentos e status por conta (somente leitura)</p>
        </div>
      </div>}

      {carregando && (
        <p role="status" className="bg-white rounded-2xl border border-gray-100 shadow-sm p-8 text-center text-sm text-gray-500">Carregando assinaturas…</p>
      )}
      {!carregando && erro && (
        <div role="alert" className="bg-red-50 rounded-2xl border border-red-200 p-6 text-center">
          <p className="text-sm font-medium text-red-700">{erro}</p>
          <button type="button" onClick={load} className="mt-4 min-h-11 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-red-700">Tentar novamente</button>
        </div>
      )}
      {!carregando && !erro && (<>
      {(() => {
        const total = assinaturas.length;
        const trials = assinaturas.filter(a => a.status === 'trial').length;
        const alertas = assinaturas.filter(a => ['suspenso','bloqueado','expirado'].includes(a.status)).length;
        const porPlano = Object.entries(contratosAtivos.reduce((acc: Record<string, number>, a: any) => { acc[a.plano] = (acc[a.plano] || 0) + Number(a.valor || 0); return acc; }, {})).sort((x, y) => y[1] - x[1]);
        const maxPlano = Math.max(1, ...porPlano.map(([, v]) => v));
        const cores: Record<string, string> = { ativo: '#15803d', trial: '#65a30d', suspenso: '#dc2626', bloqueado: '#b91c1c', expirado: '#d97706' };
        const statusDist = Object.entries(assinaturas.reduce((acc: Record<string, number>, a: any) => { const st = a.status || 'sem status'; acc[st] = (acc[st] || 0) + 1; return acc; }, {})).sort((x, y) => y[1] - x[1]);
        return <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <CartaoAncora label="MRR contratado" valor={formatCurrency(mrrContratado)} badge={`ARR ${formatCurrency(mrrContratado * 12)}`}
            acao="Ver assinaturas ativas" Icon={Wallet} barras={contratosAtivos.map((a: any) => Number(a.valor || 0))}
            onClick={() => { setStatusFiltro('ativo'); }} />
          <CartaoMetrica label="Assinaturas ativas" valor={String(contratosAtivos.length)} Icon={CreditCard}
            sub={`${total ? ((contratosAtivos.length / total) * 100).toFixed(0) : 0}% de ${total} contas`}
            pct={total ? (contratosAtivos.length / total) * 100 : 0} acao="Filtrar ativas" ativo={statusFiltro === 'ativo'}
            onClick={() => setStatusFiltro(statusFiltro === 'ativo' ? 'todos' : 'ativo')} />
          <CartaoMetrica label="Em trial" valor={String(trials)} Icon={Clock}
            sub="Contas em período de teste" pct={total ? (trials / total) * 100 : 0}
            acao="Filtrar trial" ativo={statusFiltro === 'trial'}
            onClick={() => setStatusFiltro(statusFiltro === 'trial' ? 'todos' : 'trial')} />
          <CartaoMetrica label="Contas com alerta" valor={String(alertas)} Icon={AlertTriangle} alerta destaque={alertas > 0}
            sub="Suspensas, bloqueadas ou expiradas" pct={total ? (alertas / total) * 100 : 0}
            acao="Filtrar suspensas" ativo={statusFiltro === 'suspenso'}
            onClick={() => setStatusFiltro(statusFiltro === 'suspenso' ? 'todos' : 'suspenso')} />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SecaoGrafico titulo="MRR por plano" ariaLabel="Gráfico de MRR por plano">
            {porPlano.length === 0 && <p className="text-sm text-gray-400 py-6 text-center">Nenhuma assinatura ativa com mensalidade.</p>}
            <div className="space-y-1">{porPlano.map(([nome, valor]) => (
              <BarraMetrica key={nome} label={nome} pctBarra={(valor / maxPlano) * 100}
                valorTexto={`${formatCurrency(valor)} · ${mrrContratado ? ((valor / mrrContratado) * 100).toFixed(0) : 0}%`}
                ariaLabel={`${nome}: ${formatCurrency(valor)} por mês. Filtrar plano`}
                onClick={() => setPlanoFiltro(planoFiltro === nome ? 'todos' : nome)} />
            ))}</div>
          </SecaoGrafico>
          <SecaoGrafico titulo="Contas por status">
            <DonutStatus total={total} centroLabel="contas" fatias={statusDist.map(([st, n]) => ({
              chave: st, label: st, n, cor: cores[st] || '#9ca3af', acao: 'Filtrar status',
              onClick: () => setStatusFiltro(statusFiltro === st ? 'todos' : st),
            }))} />
          </SecaoGrafico>
        </div>
        </>;
      })()}

      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 grid grid-cols-1 md:grid-cols-5 gap-3">
        <div className="flex items-center border border-gray-200 rounded-xl px-3"><Search size={18} className="text-gray-400 mr-2" /><input type="text" placeholder="Empresa ou plano" className="w-full py-2 outline-none text-sm" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} /></div>
        <select value={tipoFiltro} onChange={e => setTipoFiltro(e.target.value)} className="border border-gray-200 rounded-xl px-3 py-2 text-sm"><option value="todos">Empresas e autônomos</option><option value="autonomos">Autônomos</option><option value="empresas">Empresas</option></select>
        <select value={statusFiltro} onChange={e => setStatusFiltro(e.target.value)} className="border border-gray-200 rounded-xl px-3 py-2 text-sm"><option value="todos">Todos os status</option><option value="trial">Trial</option><option value="ativo">Ativo</option><option value="suspenso">Suspenso</option><option value="bloqueado">Bloqueado</option><option value="expirado">Expirado</option></select>
        <select value={vencimentoFiltro} onChange={e => setVencimentoFiltro(e.target.value)} className="border border-gray-200 rounded-xl px-3 py-2 text-sm"><option value="todos">Todos os vencimentos</option><option value="vencidas">Vencidos</option><option value="proximos7">Próximos 7 dias</option><option value="sem_data">Sem vencimento</option></select>
        <select value={planoFiltro} onChange={e => setPlanoFiltro(e.target.value)} className="border border-gray-200 rounded-xl px-3 py-2 text-sm"><option value="todos">Todos os planos</option>{planos.map(plano => <option key={plano} value={plano}>{plano}</option>)}</select>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-gray-50 text-gray-600 text-xs font-bold uppercase tracking-wider">
              <th className="px-4 py-2.5 border-b">Empresa</th><th className="p-4 border-b">Plano</th><th className="p-4 border-b">Valor</th><th className="p-4 border-b">Início</th><th className="p-4 border-b">Vencimento</th><th className="p-4 border-b">Contrato</th><th className="p-4 border-b">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {filtered.map(a => (
              <tr key={a.id} className="hover:bg-gray-50/50">
                <td className="px-4 py-2.5"><div><p className="font-bold text-gray-800">{a.empresa}</p><p className="text-xs text-gray-400">{a.tipo === 'autonomo' ? 'Autônomo' : 'Empresa'} · {a.cnpj || 'sem documento'}</p></div></td>
                <td className="px-4 py-2.5"><span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase bg-green-50 text-green-700"><CreditCard size={12} className="inline mr-1" />{a.plano}</span></td>
                <td className="px-4 py-2.5 font-bold text-gray-800">R$ {parseFloat(String(a.valor)).toFixed(2)}</td>
                <td className="px-4 py-2.5 text-sm text-gray-500">{formatTechnicalDate(a.inicio)}</td>
                <td className="px-4 py-2.5 text-sm text-gray-500">{formatTechnicalDate(a.vencimento)}</td>
                <td className="px-4 py-2.5">{hasActiveRecurringContract(a) ? <span className="flex items-center text-green-600 text-sm font-bold"><CheckCircle size={14} className="mr-1" />Assinatura ativa</span> : <span className="flex items-center text-gray-500 text-sm font-bold"><XCircle size={14} className="mr-1" />Sem assinatura ativa</span>}</td>
                <td className="px-4 py-2.5">{a.status === 'ativo' ? <span className="flex items-center text-green-600 text-sm font-bold"><CheckCircle size={14} className="mr-1" />Ativo</span> : a.status === 'trial' ? <span className="flex items-center text-amber-600 text-sm font-bold"><Clock size={14} className="mr-1" />Trial</span> : <span className="flex items-center text-red-600 text-sm font-bold"><XCircle size={14} className="mr-1" />{statusLabel[a.status] || a.status || 'Sem status'}</span>}</td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={7} className="p-8 text-center text-gray-400">Nenhuma assinatura encontrada para os filtros selecionados.</td></tr>}
          </tbody>
        </table>
      </div>
      </>)}
    </div>
  );
};
