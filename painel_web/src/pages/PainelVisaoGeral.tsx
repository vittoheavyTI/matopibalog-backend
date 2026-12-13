import React, { useState, useEffect, useCallback } from 'react';
import { Shield, Building2, Users, Truck, DollarSign, AlertTriangle, Clock } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import api from '../api';
import { useNavigate } from 'react-router-dom';
import { ResumoCard } from '../components/ResumoCard';
import { formatCurrency, getActiveRecurringContracts, getContractMonthlyPrice } from '../utils';

export const PainelVisaoGeral: React.FC = () => {
  const navigate = useNavigate();
  const [stats, setStats] = useState([
    { label: 'Empresas Ativas', value: '0', change: 'Carregando...', icon: Building2, color: 'bg-blue-50 text-blue-600' },
    { label: 'Motoristas', value: '0', change: 'Carregando...', icon: Users, color: 'bg-green-50 text-green-600' },
    { label: 'Fretes Ativos', value: '0', change: 'Carregando...', icon: Truck, color: 'bg-purple-50 text-purple-600' },
    { label: 'Empresas em Trial', value: '0', change: 'Carregando...', icon: DollarSign, color: 'bg-amber-50 text-amber-600' },
  ]);
  const [empresas, setEmpresas] = useState<any[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const load = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const [dashboardRes, empresasRes] = await Promise.all([
        api.get('/painel-admin/dashboard'),
        api.get('/painel-admin/empresas'),
      ]);
      const { totalMotoristas, totalFretes } = dashboardRes.data;
      const empresasData = empresasRes.data;
      setEmpresas(empresasData || []);
      const ativas = (empresasData || []).filter((e: any) => e.status === 'ativo').length;
      const trial = (empresasData || []).filter((e: any) => e.status === 'trial').length;
      setStats([
        { label: 'Empresas Ativas', value: String(ativas), change: 'Cadastradas', icon: Building2, color: 'bg-blue-50 text-blue-600' },
        { label: 'Motoristas', value: String(totalMotoristas || 0), change: 'Sistema', icon: Users, color: 'bg-green-50 text-green-600' },
        { label: 'Fretes Ativos', value: String(totalFretes || 0), change: 'Em andamento', icon: Truck, color: 'bg-purple-50 text-purple-600' },
        { label: 'Empresas em Trial', value: String(trial), change: 'Período de teste', icon: DollarSign, color: 'bg-amber-50 text-amber-600' },
      ]);
    } catch (e: any) {
      // Sem isto a falha virava "0" em tudo — indistinguível de plataforma vazia.
      setErro(e?.response?.data?.message || 'Não foi possível carregar a visão geral. Verifique a conexão e tente novamente.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const empresasTrial = empresas.filter(e => e.status === 'trial');
  // E1.3 · F-04 (D-035): inadimplência SaaS migrada do dashboard operacional para a
  // superfície SaaS. MESMA fonte (/painel-admin/empresas), sem métrica nova.
  const empresasInadimplentes = empresas.filter(e => ['suspenso', 'bloqueado', 'expirado'].includes(e.status));

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-2.5">
        <div className="bg-gray-800 p-1.5 rounded-lg text-white"><Shield size={18} /></div>
        <div>
          <h1 className="text-2xl font-bold text-gray-800 leading-tight">Visão Geral</h1>
          <p className="text-sm text-gray-500">Resumo da plataforma Matopiba Log</p>
        </div>
      </div>

      {carregando && (
        <p role="status" className="bg-white rounded-2xl border border-gray-100 shadow-sm p-8 text-center text-sm text-gray-500">Carregando visão geral…</p>
      )}
      {!carregando && erro && (
        <div role="alert" className="bg-red-50 rounded-2xl border border-red-200 p-6 text-center">
          <p className="text-sm font-medium text-red-700">{erro}</p>
          <button type="button" onClick={load} className="mt-4 min-h-11 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-red-700">Tentar novamente</button>
        </div>
      )}
      {!carregando && !erro && (<>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {stats.map((s, i) => (
          <ResumoCard key={s.label} ancora={i === 0} label={s.label} valor={s.value} sub={s.change} Icon={s.icon}
            acao={['Ver empresas', 'Ver motoristas', 'Ver fretes', 'Ver assinaturas'][i]}
            onClick={() => navigate(['/painel-administrativo/empresas', '/painel-administrativo/motoristas', '/relatorios/viagens', '/painel-administrativo/financeiro?aba=assinaturas'][i])} />
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <h3 className="font-bold text-gray-800 mb-1">MRR por Empresa</h3>
          <p className="text-xs text-gray-400 mb-4">Mensalidades recorrentes de assinaturas ativas</p>
          {(() => {
            const chartData = getActiveRecurringContracts(empresas)
              .map((e: any) => ({
                nome: e.nome && e.nome.length > 12 ? e.nome.substring(0, 12) + '…' : (e.nome || '?'),
                receita: getContractMonthlyPrice(e),
              }))
              .slice(0, 10);
            if (chartData.length === 0) {
              return (
                <div className="h-56 flex items-center justify-center bg-gray-50 rounded-xl border border-dashed border-gray-200">
                  <p className="text-sm text-gray-400">Nenhuma assinatura ativa com mensalidade</p>
                </div>
              );
            }
            return (
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                    <XAxis dataKey="nome" tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} tickFormatter={(v: number) => `R$${v}`} width={60} />
                    <Tooltip formatter={(v: any) => [formatCurrency(Number(v)), 'MRR contratado']} labelStyle={{ fontWeight: 700 }} />
                    <Bar dataKey="receita" fill="#15803d" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            );
          })()}
        </div>
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
            <h3 className="font-bold text-gray-800 mb-3 flex items-center"><Clock size={16} className="mr-1.5 text-amber-500" /> Empresas em Trial</h3>
            {empresasTrial.length === 0 ? <p className="text-sm text-gray-400 text-center py-4">Nenhuma</p> : empresasTrial.map((e: any, i: number) => (
              <div key={i} className="flex items-center justify-between p-3 bg-amber-50 rounded-xl mb-2">
                <span className="text-sm font-medium text-gray-700">{e.nome}</span>
                <span className="text-xs font-bold text-amber-600 bg-amber-100 px-2 py-0.5 rounded-full">Trial</span>
              </div>
            ))}
          </div>
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
            <h3 className="font-bold text-gray-800 mb-3 flex items-center"><AlertTriangle size={16} className="mr-1.5 text-red-500" /> Alertas</h3>
            <div className="space-y-2">
              <div className="flex items-center space-x-2 p-2.5 bg-red-50 rounded-xl text-sm"><span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" /><span className="text-gray-700">{empresasInadimplentes.length} suspensa(s)/bloqueada(s)</span></div>
              <div className="flex items-center space-x-2 p-2.5 bg-yellow-50 rounded-xl text-sm"><span className="w-2 h-2 rounded-full bg-yellow-500 flex-shrink-0" /><span className="text-gray-700">{empresasTrial.length} empresas em trial</span></div>
            </div>
          </div>
        </div>
      </div>
      </>)}
    </div>
  );
};
