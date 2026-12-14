import React, { useState, useEffect } from 'react';
import { ErroCarregamento } from '../components/ErroCarregamento';
import { SolicitacoesComerciais } from '../components/SolicitacoesComerciais';
import { useCarregamento } from '../hooks/useCarregamento';
import { Link, useNavigate } from 'react-router-dom';
import { Shield, Plus, X, Check, AlertTriangle, UserPlus, Archive } from 'lucide-react';
import api from '../api';
import { maskCNPJ, maskCPF, maskPhone } from '../utils/masks';
import { CampoBusca } from '../components/CampoBusca';
import { correspondeBusca } from '../utils/busca';
import { PLACEHOLDER_TELEFONE } from '../utils/telefone';

// Formata ISO → DD/MM/AAAA (pt-BR). Retorna '-' se inválido.
export function formatData(iso?: string) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('pt-BR');
}

// Formata uma data-only ('YYYY-MM-DD') SEM conversão de fuso — preserva
// exatamente o dia escolhido (evita o -1 dia que new Date(UTC) causa em fuso
// negativo). Para timestamps completos, cai no formatData.
export function formatDia(s?: string) {
  if (!s) return '-';
  const m = String(s).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : formatData(s);
}

// Trial vencido = data no passado.
export function trialVencido(iso?: string) {
  if (!iso) return false;
  const d = new Date(iso);
  return !isNaN(d.getTime()) && d < new Date();
}

export type EmpresaContratacao = { id: string; nome?: string };
type ResumoContratacao = {
  plano_nome?: string | null;
  quantidade_contratada?: number | string | null;
  capacidade_inclusa?: number | string | null;
  valor_mensal?: number | string | null;
  valor_implantacao?: number | string | null;
  total_inicial?: number | string | null;
  trial_dias?: number | string | null;
  implantacao_gratis?: boolean | null;
};
type ContratoComercial = {
  id: string;
  status: string;
  metodo_assinatura?: string | null;
  signed_storage_path?: string | null;
  certificate_storage_path?: string | null;
  signed_file_hash?: string | null;
  certificate_file_hash?: string | null;
};
type PropostaContratacao = {
  id: string;
  status: string;
  resumo?: ResumoContratacao;
  contratos_comerciais?: ContratoComercial[] | ContratoComercial | null;
};
export type SignatarioContratacao = { id: string; papel: string; status: string; assinado_em?: string | null };
export type EventoContratacao = { id: string; tipo: string };
export type DadosContratacao = {
  propostas?: PropostaContratacao[];
  signatarios?: SignatarioContratacao[];
  eventos?: EventoContratacao[];
};

export function contratoPrincipal(proposta?: PropostaContratacao | null) {
  const c = proposta?.contratos_comerciais;
  if (!c) return null;
  return Array.isArray(c) ? (c[0] || null) : c;
}

export function mensagemApi(err: unknown, fallback: string) {
  if (typeof err === 'object' && err && 'response' in err) {
    const response = (err as { response?: { data?: { message?: string } } }).response;
    return response?.data?.message || fallback;
  }
  return fallback;
}

// Estado de assinatura da conta (discreto). Define o rótulo e se a ação
// "Configurar assinatura sandbox" deve aparecer. A ação NÃO aparece quando:
// sem plano, plano isento (preço 0) ou assinatura já ativa. billing_status vem
// do backend (empresas.*) e pode ser undefined antes da migration → tratado
// como "sem assinatura" (a ação só funciona após a migration aplicada).
export function estadoAssinatura(e: any): { label: string; tone: 'ok' | 'warn' | 'muted' | 'neutral'; showAction: boolean } {
  const preco = Number(e?.planos?.preco_mensal ?? 0);
  if (!e?.plano_id || !e?.planos) return { label: 'Sem plano', tone: 'neutral', showAction: false };
  if (!(preco > 0)) return { label: 'Isento', tone: 'neutral', showAction: false };
  if (e.billing_status === 'ativo') return { label: 'Assinatura ativa', tone: 'ok', showAction: false };
  const mapa: Record<string, string> = {
    pendente_cliente: 'Cadastro pendente',
    pendente_assinatura: 'Assinatura pendente',
    erro: 'Erro na assinatura',
    inativo: 'Assinatura inativa',
    nao_configurado: 'Sem assinatura',
  };
  return { label: mapa[e.billing_status] || 'Sem assinatura', tone: e.billing_status === 'erro' ? 'warn' : 'muted', showAction: true };
}

const TONE_CLASSES: Record<string, string> = {
  ok: 'text-green-600',
  warn: 'text-red-500',
  muted: 'text-gray-400',
  neutral: 'text-gray-300',
};

// Lista de Empresas e Autônomos (Lote 4, 2026-12-14): compacta e clicável,
// SEM botões-ícone. Clicar numa conta abre a subpágina dela
// (/painel-administrativo/empresas/:id), onde vivem todas as ações
// agrupadas por risco com rótulo, métricas, Torre filtrada e modo de
// trabalho. Aqui ficam só busca/filtros, Nova Conta e o sucesso de criação.
export const PainelEmpresas: React.FC = () => {
  const navigate = useNavigate();
  const [planos, setPlanos] = useState<any[]>([]);
  const [planosLoading, setPlanosLoading] = useState(false);
  const [planosErro, setPlanosErro] = useState(false);
  const [adminCounts, setAdminCounts] = useState<Record<string, number> | null>(null);
  const [adminCountsLoading, setAdminCountsLoading] = useState(true);
  const [adminCountsErro, setAdminCountsErro] = useState(false);
  const [successConta, setSuccessConta] = useState<{ id: string; nome: string } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [tipoFiltro, setTipoFiltro] = useState('todos');
  const [showModal, setShowModal] = useState(false);
  const [formDados, setFormDados] = useState({ nome: '', cnpj: '', email: '', telefone: '', plano_id: '', tipo: 'transportadora' });
  const [salvando, setSalvando] = useState(false);
  const [toast, setToast] = useState<{ message: string; tipo: 'sucesso' | 'erro' } | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => { carregarPlanos(); carregarAdmins(); }, []);
  const { estado: estEmpresas, view: viewEmpresas, recarregar: carregar } = useCarregamento<any>(
    (signal) => api.get('/painel-admin/empresas' + (showArchived ? '?includeArchived=true' : ''), { signal }).then((r) => r.data || []),
    [showArchived],
    { pollingMs: 30000 },
  );
  const empresas = estEmpresas.dados || [];
  const carregandoEmpresas = viewEmpresas.mostrarLoading;
  const erroEmpresas = viewEmpresas.mostrarErro ? viewEmpresas.mensagemErro : null;

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  async function carregarAdmins() {
    setAdminCountsLoading(true);
    setAdminCountsErro(false);
    try {
      const response = await api.get('/admin/usuarios');
      const counts: Record<string, number> = {};
      (response.data || []).forEach((u: any) => {
        if (u.tipo === 'admin' && u.empresa_id) counts[u.empresa_id] = (counts[u.empresa_id] || 0) + 1;
      });
      setAdminCounts(counts);
    } catch {
      setAdminCounts(null);
      setAdminCountsErro(true);
    } finally {
      setAdminCountsLoading(false);
    }
  }

  async function carregarPlanos() {
    setPlanosLoading(true);
    setPlanosErro(false);
    try {
      const response = await api.get('/painel-admin/planos');
      setPlanos(response.data || []);
    } catch {
      setPlanosErro(true);
    } finally {
      setPlanosLoading(false);
    }
  }

  async function handleSalvar() {
    if (salvando) return;
    if (!formDados.nome.trim()) { setToast({ message: 'Nome é obrigatório', tipo: 'erro' }); return; }
    const emailTrim = formDados.email.trim();
    if (emailTrim && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) { setToast({ message: 'E-mail inválido', tipo: 'erro' }); return; }
    setSalvando(true);
    try {
      let novaEmpresa: any = null;
      try {
        const resp = await api.post('/painel-admin/empresas', {
          nome: formDados.nome, cnpj: formDados.cnpj, email: formDados.email,
          telefone: formDados.telefone, plano_id: formDados.plano_id || null,
          tipo: formDados.tipo, status: 'trial',
        });
        novaEmpresa = resp.data;
      } catch (err: any) {
        setToast({ message: err?.response?.data?.message || 'Não foi possível salvar a conta.', tipo: 'erro' });
        return;
      }
      setShowModal(false);
      carregar();
      carregarAdmins();
      if (novaEmpresa?.id) {
        setSuccessConta({ id: novaEmpresa.id, nome: novaEmpresa.nome || formDados.nome });
      } else {
        setToast({ message: 'Empresa criada!', tipo: 'sucesso' });
      }
    } finally { setSalvando(false); }
  }

  const filtered = empresas.filter((e: any) => {
    const porBusca = correspondeBusca(searchTerm, [e.nome], [e.cnpj]);
    const porTipo = tipoFiltro === 'todos' || (tipoFiltro === 'autonomos' ? e.tipo === 'autonomo' : e.tipo !== 'autonomo');
    return porBusca && porTipo;
  });

  const isAutonomo = formDados.tipo === 'autonomo';
  const categoriasPermitidas = isAutonomo ? ['autonomo', 'ambos'] : ['empresa', 'ambos'];
  const opcoesPlano = planos.filter((p: any) =>
    p.ativo !== false && categoriasPermitidas.includes(String(p.categoria || 'ambos')));
  const documentLabel = isAutonomo ? 'CPF' : 'CNPJ';
  const documentMask = isAutonomo ? maskCPF : maskCNPJ;
  const classeCampo = 'w-full min-h-11 border border-gray-200 rounded-xl p-3 outline-none focus:border-green-600 focus-visible:ring-2 focus-visible:ring-green-600/40 bg-white';

  return (
    <div className="space-y-4 animate-fade-in">
      {toast && (
        <div className={`fixed top-6 right-6 z-[100] flex items-center space-x-2 px-5 py-3 rounded-xl shadow-2xl text-sm font-bold ${toast.tipo === 'sucesso' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.tipo === 'sucesso' ? <Check size={18} /> : <AlertTriangle size={18} />}
          <span>{toast.message}</span>
          <button onClick={() => setToast(null)} title="Fechar" aria-label="Fechar notificação" className="ml-1 p-0.5 rounded-full hover:bg-white/20"><X size={16} /></button>
        </div>
      )}

      <div className="flex items-center space-x-3 bg-white p-4 rounded-xl shadow-sm border border-gray-100">
        <div className="bg-gray-800 p-2 rounded-lg text-white"><Shield size={24} /></div>
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Empresas e Autônomos {viewEmpresas.atualizando && <span className="ml-1 align-middle text-xs font-medium text-gray-400">Atualizando…</span>}</h1>
          <p className="text-sm text-gray-500">Clique numa conta para abrir a subpágina dela: operação, pessoas, financeiro, relatórios, auditoria e ações. Pessoas com acesso são geridas separadamente em Usuários.</p>
        </div>
      </div>

      <SolicitacoesComerciais />

      <div className="flex flex-wrap justify-between items-center gap-4">
        <div className="flex items-center gap-2 flex-1 flex-wrap">
          <CampoBusca
            id="busca-empresas"
            className="flex-1 min-w-[180px] max-w-md"
            valor={searchTerm}
            aoMudar={setSearchTerm}
            rotulo="Pesquisar empresa ou autônomo"
            placeholder="Buscar por nome ou CNPJ..."
            contagem={filtered.length}
            rotuloContagem="conta(s)"
          />
          <select value={tipoFiltro} onChange={(e) => setTipoFiltro(e.target.value)} aria-label="Filtrar por tipo de conta" className="min-h-11 bg-white border border-gray-200 rounded-xl px-3 py-2.5 text-sm text-gray-700 shadow-sm">
            <option value="todos">Todos os tipos</option>
            <option value="empresas">Empresas</option>
            <option value="autonomos">Autônomos</option>
          </select>
          <button
            onClick={() => setShowArchived((v) => !v)}
            title={showArchived ? 'Ocultar contas arquivadas' : 'Mostrar contas arquivadas'}
            className={`flex min-h-11 items-center gap-1.5 border rounded-xl px-3 py-2.5 text-sm font-medium shadow-sm ${showArchived ? 'bg-slate-700 text-white border-slate-700' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
          >
            <Archive size={16} aria-hidden="true" /> {showArchived ? 'Ocultando operação' : 'Mostrar arquivadas'}
          </button>
        </div>
        <button onClick={() => { setFormDados({ nome: '', cnpj: '', email: '', telefone: '', plano_id: '', tipo: 'transportadora' }); setShowModal(true); }} className="flex min-h-11 items-center px-4 py-2.5 bg-green-700 text-white rounded-xl font-medium text-sm hover:bg-green-800 active:scale-95"><Plus size={18} className="mr-1.5" aria-hidden="true" /> Nova Conta</button>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 overflow-x-auto">
        <table className="w-full text-left min-w-[720px]">
          <thead>
            <tr className="bg-gray-50 text-gray-600 text-xs font-bold uppercase tracking-wider">
              <th className="px-4 py-2.5 border-b">Conta</th><th className="px-4 py-2.5 border-b">Documento</th><th className="px-4 py-2.5 border-b">Plano</th><th className="px-4 py-2.5 border-b">Assinatura</th><th className="px-4 py-2.5 border-b">Status</th><th className="px-4 py-2.5 border-b text-right">Abrir</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {filtered.map((e: any) => (
              <tr
                key={e.id}
                onClick={() => navigate(`/painel-administrativo/empresas/${e.id}`)}
                className="cursor-pointer hover:bg-green-50/60"
              >
                <td className="px-4 py-2.5">
                  <Link
                    to={`/painel-administrativo/empresas/${e.id}`}
                    onClick={(ev) => ev.stopPropagation()}
                    className="font-bold text-gray-800 underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-green-600"
                    aria-label={`Abrir subpágina de ${e.nome}`}
                  >
                    {e.nome}
                  </Link>
                  <p className="text-[10px] uppercase tracking-wide text-gray-400">{e.tipo === 'autonomo' ? 'Autônomo' : 'Empresa'}</p>
                  <div className="mt-0.5">
                    {adminCountsErro ? (
                      <span className="text-[10px] font-semibold text-gray-300">Administradores indisponível</span>
                    ) : (adminCountsLoading || adminCounts === null) ? (
                      <span className="inline-block h-3 w-24 rounded bg-gray-100 animate-pulse align-middle" />
                    ) : ((adminCounts[e.id] || 0) === 0) ? (
                      <span className="text-[10px] font-bold uppercase tracking-wide text-red-500">Sem administrador</span>
                    ) : (
                      <span className="text-[10px] font-semibold text-gray-500">
                        {adminCounts[e.id]} {adminCounts[e.id] === 1 ? 'administrador' : 'administradores'}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-sm text-gray-600">{e.cnpj || '—'}</td>
                <td className="px-4 py-2.5"><span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-green-50 text-green-700">{e.planos?.nome || e.plano_id || '-'}</span></td>
                <td className="px-4 py-2.5">
                  {(() => {
                    const { label, tone } = estadoAssinatura(e);
                    return <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest ${TONE_CLASSES[tone] || TONE_CLASSES.neutral}`}>{label}</span>;
                  })()}
                </td>
                <td className="px-4 py-2.5">
                  <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest ${e.status === 'ativo' ? 'bg-green-50 text-green-700' : e.status === 'trial' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>{e.status}</span>
                  {e.arquivada_em && (
                    <span className="ml-1 px-2 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-slate-100 text-slate-600" title={`Arquivada em ${formatData(e.arquivada_em)}`}>Arquivada</span>
                  )}
                  <div className="mt-0.5 text-[10px] font-semibold">
                    {e.trial_ends_at
                      ? (trialVencido(e.trial_ends_at)
                          ? <span className="text-red-500">Trial vencido</span>
                          : <span className="text-amber-600">Trial até {formatData(e.trial_ends_at)}</span>)
                      : <span className="text-gray-300">Sem trial definido</span>}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right text-sm font-bold text-green-700">Abrir →</td>
              </tr>
            ))}
            {carregandoEmpresas ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-400">Carregando…</td></tr>
            ) : erroEmpresas ? (
              <tr><td colSpan={6} className="p-4"><ErroCarregamento mensagem={erroEmpresas} onTentar={carregar} compacto /></td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-400">Nenhuma empresa</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b flex justify-between items-center bg-gray-50 flex-shrink-0">
              <h3 className="text-xl font-bold text-gray-800">Nova Conta</h3>
              <button onClick={() => setShowModal(false)} aria-label="Fechar" className="p-2 hover:bg-gray-200 rounded-full"><X size={24} /></button>
            </div>
            <div className="p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Nome da conta</label>
                <input type="text" className={classeCampo} value={formDados.nome} onChange={(e) => setFormDados({ ...formDados, nome: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Tipo de conta</label>
                <select className={classeCampo} value={formDados.tipo} onChange={(e) => {
                  const novoTipo = e.target.value;
                  const novaMask = novoTipo === 'autonomo' ? maskCPF : maskCNPJ;
                  setFormDados({ ...formDados, tipo: novoTipo, cnpj: novaMask(formDados.cnpj), plano_id: '' });
                }}>
                  <option value="transportadora">Empresa / Transportadora</option>
                  <option value="autonomo">Autônomo</option>
                </select>
                {formDados.tipo === 'autonomo' && <p className="text-xs text-emerald-700 mt-1">Depois de criar a conta, adicione a pessoa responsável em Usuários.</p>}
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">{documentLabel}</label>
                <input type="text" className={classeCampo} value={formDados.cnpj} onChange={(e) => setFormDados({ ...formDados, cnpj: documentMask(e.target.value) })} />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">E-mail de contato da conta</label>
                <input type="email" className={classeCampo} value={formDados.email} onChange={(e) => setFormDados({ ...formDados, email: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Telefone de contato da conta</label>
                <input type="tel" inputMode="tel" autoComplete="tel" placeholder={PLACEHOLDER_TELEFONE} className={classeCampo} value={formDados.telefone} onChange={(e) => setFormDados({ ...formDados, telefone: maskPhone(e.target.value) })} />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-400 uppercase mb-1.5 ml-1">Plano</label>
                {planosLoading ? (
                  <div className={`${classeCampo} text-sm text-gray-400`}>Carregando planos…</div>
                ) : planosErro ? (
                  <div className="w-full border border-red-100 rounded-xl p-3 bg-red-50/50 text-sm text-red-600">
                    Não foi possível carregar os planos.{' '}
                    <button type="button" onClick={carregarPlanos} className="underline font-semibold">Tentar novamente</button>
                  </div>
                ) : (
                  <>
                    <select className={classeCampo} value={formDados.plano_id} onChange={(e) => setFormDados({ ...formDados, plano_id: e.target.value })}>
                      <option value="">Sem plano</option>
                      {opcoesPlano.map((p: any) => (
                        <option key={p.id} value={p.id}>{p.nome} — R$ {Number(p.preco_mensal || 0).toFixed(2)}</option>
                      ))}
                    </select>
                    {planos.length === 0 && <p className="text-xs text-amber-600 mt-1">Nenhum plano cadastrado. A conta ficará sem plano.</p>}
                  </>
                )}
              </div>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3 flex-shrink-0">
              <button onClick={() => setShowModal(false)} className="min-h-11 px-4 py-2 text-gray-600 hover:bg-gray-200 rounded-lg text-sm font-medium">Cancelar</button>
              <button onClick={handleSalvar} disabled={salvando} className="flex min-h-11 items-center px-5 py-2 bg-green-700 text-white rounded-lg font-medium text-sm hover:bg-green-800 disabled:opacity-60"><Check size={16} className="mr-1.5" aria-hidden="true" /> {salvando ? 'Salvando…' : 'Salvar'}</button>
            </div>
          </div>
        </div>
      )}

      {successConta && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 flex flex-col items-center text-center space-y-3">
              <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center"><Check size={32} className="text-green-600" /></div>
              <h3 className="text-xl font-bold text-gray-800">Conta criada com sucesso.</h3>
              <p className="text-gray-500">Esta conta ainda não possui administrador. Deseja criar o primeiro administrador agora?</p>
              <p className="text-sm font-semibold text-gray-700">{successConta.nome}</p>
            </div>
            <div className="p-4 bg-gray-50 border-t flex flex-wrap justify-end gap-3">
              <button onClick={() => setSuccessConta(null)} className="min-h-11 px-5 py-2.5 font-bold text-gray-500 hover:bg-gray-200 rounded-xl">Criar depois</button>
              <button
                onClick={() => navigate(`/painel-administrativo/empresas/${successConta.id}`)}
                className="min-h-11 px-5 py-2.5 font-bold text-green-800 bg-green-50 border border-green-200 rounded-xl hover:bg-green-100"
              >
                Abrir subpágina da conta
              </button>
              <button
                onClick={() => {
                  const conta = successConta;
                  setSuccessConta(null);
                  navigate(`/painel-administrativo/usuarios?empresa_id=${encodeURIComponent(conta.id)}&openCreate=true&source=empresa-created`);
                }}
                className="flex min-h-11 items-center px-6 py-2.5 bg-green-700 text-white font-bold rounded-xl shadow hover:bg-green-800"
              >
                <UserPlus size={18} className="mr-2" aria-hidden="true" /> Criar administrador agora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
