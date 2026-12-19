import React, { useEffect, useMemo, useState } from 'react';
import { Building2, CheckCircle2, Globe2, MapPinned, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { usePortalGovernanca } from '../hooks/usePortalGovernanca';
import { CampoCepEndereco } from '../components/CampoCepEndereco';

type Unidade = {
  id: string;
  nome: string;
  codigo?: string | null;
  tipo?: string | null;
  documento?: string | null;
  endereco?: string | null;
  cep?: string | null;
  cidade?: string | null;
  uf?: string | null;
  pais?: string | null;
  moeda?: string | null;
  responsavel_nome?: string | null;
  status: string;
  is_default?: boolean;
};

type CentroCusto = {
  id: string;
  codigo: string;
  nome: string;
  codigo_erp?: string | null;
  unidade_operacional_id?: string | null;
  status: string;
};

type Setup = { passos: { chave: string; titulo: string; feito: boolean }[]; concluidos: number; total: number };

type Regiao = {
  id: string;
  nome: string;
  codigo?: string | null;
  status: string;
  unidades_ids?: string[];
};

type Membership = {
  id: string;
  usuario_id: string;
  scope_level: 'LOCAL' | 'REGIONAL' | 'GLOBAL';
  unidade_operacional_id?: string | null;
  regiao_operacional_id?: string | null;
  papel?: string | null;
  status: string;
};

type UsuarioSistema = { id: string; nome?: string; email?: string; empresa_id?: string | null; tipo?: string | null; status?: string | null };

type Grupo = {
  id: string;
  nome: string;
  status: string;
};

type Empresa = {
  id: string;
  nome: string;
};

type OperationalContext = {
  mode?: string;
  rollout_mode?: string;
};

// Resposta da API fora do formato esperado (objeto de erro, null) não pode
// derrubar a página no .map/.find — vira lista vazia e o toast explica.
function comoLista<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor as T[]) : [];
}

function mensagemErro(error: unknown, fallback: string) {
  if (typeof error === 'object' && error && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response;
    return response?.data?.message || fallback;
  }
  return fallback;
}

function escopoLabel(valor?: string | null) {
  if (valor === 'LOCAL') return 'Unidade';
  if (valor === 'REGIONAL') return 'Região';
  if (valor === 'GLOBAL') return 'Todas as unidades';
  return valor || '-';
}

function modoLabel(valor?: string | null) {
  if (valor === 'LEGACY' || valor === 'legacy') return 'Padrão da empresa';
  if (valor === 'CONFIGURED' || valor === 'configured') return 'Preparado';
  if (valor === 'ENFORCED' || valor === 'enforced') return 'Controle por escopo ativo';
  return 'Padrão da empresa';
}

const emptyUnit = { nome: '', codigo: '', tipo: 'filial', documento: '', endereco: '', bairro: '', cep: '', cidade: '', uf: '', responsavel_nome: '', responsavel_usuario_id: '', is_default: false };

// Código interno é opcional: quem já tem código próprio usa o dele; quem não
// tem pode gerar um legível a partir do nome, sem duplicar os existentes.
function gerarCodigo(prefixo: string, nome: string, existentes: (string | null | undefined)[]) {
  const base = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18) || 'NOVO';
  const usados = new Set(existentes.filter(Boolean).map((c) => String(c).toUpperCase()));
  let codigo = `${prefixo}-${base}`;
  let n = 2;
  while (usados.has(codigo)) codigo = `${prefixo}-${base}-${n++}`;
  return codigo;
}
const emptyCentro = { codigo: '', nome: '', codigo_erp: '', unidade_operacional_id: '' };
const emptyRegion = { nome: '', codigo: '' };
const emptyMembership = { usuario_id: '', scope_level: 'LOCAL', unidade_operacional_id: '', regiao_operacional_id: '', papel: 'operador' };

export const Operacional: React.FC = () => {
  const { user } = useAuth();
  const { governanca } = usePortalGovernanca();
  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [empresaId, setEmpresaId] = useState(user?.empresa_id || '');
  const [unidades, setUnidades] = useState<Unidade[]>([]);
  const [regioes, setRegioes] = useState<Regiao[]>([]);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [contexto, setContexto] = useState<OperationalContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  const [unitForm, setUnitForm] = useState(emptyUnit);
  const [regionForm, setRegionForm] = useState(emptyRegion);
  const [regionTarget, setRegionTarget] = useState('');
  const [regionUnits, setRegionUnits] = useState<string[]>([]);
  const [membershipForm, setMembershipForm] = useState(emptyMembership);
  const [grupoNome, setGrupoNome] = useState('');
  const [centros, setCentros] = useState<CentroCusto[]>([]);
  const [centrosDisponiveis, setCentrosDisponiveis] = useState(true);
  const [centroForm, setCentroForm] = useState(emptyCentro);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [usuarios, setUsuarios] = useState<UsuarioSistema[]>([]);
  const [responsavelBusca, setResponsavelBusca] = useState('');
  const [usuarioBusca, setUsuarioBusca] = useState('');
  const [confirmarAtivacao, setConfirmarAtivacao] = useState(false);

  const isSuper = user?.is_super_admin === true;
  const estruturaLiberada = isSuper || governanca?.entitlements?.estrutura_operacional?.permitido === true;
  // Mesma regra da API (requirePermission): permissão efetiva, não classe legada.
  const canManage = estruturaLiberada && (isSuper
    || (user?.effective_permissions
      ? user.effective_permissions['estrutura_operacional.gerenciar'] === true
      : user?.role === 'admin'));
  const selectedEmpresa = empresas.find((e) => e.id === empresaId);

  const unidadeById = useMemo(() => {
    const map = new Map<string, Unidade>();
    unidades.forEach((unidade) => map.set(unidade.id, unidade));
    return map;
  }, [unidades]);

  const regiaoById = useMemo(() => {
    const map = new Map<string, Regiao>();
    regioes.forEach((regiao) => map.set(regiao.id, regiao));
    return map;
  }, [regioes]);

  // Mesma regra da RPC p1_ativar_enforcement: admin/master ativo da empresa
  // sem membership ativo bloqueia a ativação. Mostrar antes do clique evita
  // o operador só descobrir pelo erro depois de confirmar.
  const adminsSemEscopo = useMemo(() => {
    const comEscopo = new Set(memberships.filter((m) => m.status === 'ativo').map((m) => m.usuario_id));
    return usuarios.filter((u) => u.empresa_id === empresaId
      && (u.tipo === 'admin' || u.tipo === 'master')
      && (!u.status || u.status === 'ativo')
      && !comEscopo.has(u.id));
  }, [usuarios, memberships, empresaId]);

  async function carregarEmpresas() {
    if (!isSuper) {
      if (user?.empresa_id) setEmpresas([{ id: user.empresa_id, nome: user.empresa_nome || 'Empresa atual' }]);
      return;
    }
    const { data } = await api.get('/painel-admin/empresas?includeArchived=true');
    const lista = comoLista<{ id: string; nome?: string; razao_social?: string }>(data).map((empresa: { id: string; nome?: string; razao_social?: string }) => ({
      id: empresa.id,
      nome: empresa.nome || empresa.razao_social || empresa.id,
    }));
    setEmpresas(lista);
    if (!empresaId && lista[0]) setEmpresaId(lista[0].id);
  }

  async function carregarTudo(targetEmpresaId = empresaId) {
    if (!targetEmpresaId) return;
    setLoading(true);
    try {
      const params = { params: { empresa_id: targetEmpresaId } };
      const [contextoRes, unidadesRes, regioesRes, membershipsRes, gruposRes, centrosRes, setupRes, usuariosRes] = await Promise.all([
        api.get('/operacional/contexto', params),
        api.get('/operacional/unidades', params),
        api.get('/operacional/regioes', params),
        api.get('/operacional/memberships', params),
        isSuper ? api.get('/operacional/grupos') : Promise.resolve({ data: [] }),
        api.get('/operacional/centros-custo', params).catch(() => ({ data: { available: false, itens: [] } })),
        api.get('/operacional/setup', params).catch(() => ({ data: null })),
        api.get('/admin/usuarios', params).catch(() => ({ data: [] })),
      ]);
      setContexto(contextoRes.data && typeof contextoRes.data === 'object' ? contextoRes.data.scope || null : null);
      setUnidades(comoLista<Unidade>(unidadesRes.data));
      setRegioes(comoLista<Regiao>(regioesRes.data));
      setMemberships(comoLista<Membership>(membershipsRes.data));
      setGrupos(comoLista<Grupo>(gruposRes.data));
      setCentros(comoLista<CentroCusto>(centrosRes.data?.itens));
      setCentrosDisponiveis(centrosRes.data?.available !== false);
      setSetup(setupRes.data && Array.isArray(setupRes.data.passos) ? setupRes.data : null);
      setUsuarios(comoLista<UsuarioSistema>(usuariosRes.data).filter((u) => u.id && (!u.empresa_id || u.empresa_id === targetEmpresaId)));
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao carregar estrutura operacional.') });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      carregarEmpresas().catch(() => setToast({ tipo: 'erro', texto: 'Erro ao carregar empresas.' }));
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!empresaId) return undefined;
    const timer = window.setTimeout(() => { carregarTudo(empresaId); }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empresaId]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function rotuloUsuario(u: UsuarioSistema) { return u.email ? `${u.nome || u.email} — ${u.email}` : (u.nome || u.id); }
  function selecionarResponsavel(texto: string) {
    setResponsavelBusca(texto);
    const achado = usuarios.find((u) => rotuloUsuario(u) === texto || u.nome === texto || u.email === texto);
    setUnitForm((prev) => ({ ...prev, responsavel_nome: achado?.nome || texto, responsavel_usuario_id: achado?.id || '' }));
  }
  function selecionarUsuario(texto: string) {
    setUsuarioBusca(texto);
    const achado = usuarios.find((u) => rotuloUsuario(u) === texto || u.nome === texto || u.email === texto);
    setMembershipForm((prev) => ({ ...prev, usuario_id: achado?.id || '' }));
  }
  // CEP pela integração nativa do sistema (CampoCepEndereco, a mesma de
  // Usuários/Motoristas): ela consulta, avisa se não encontrar e entrega um
  // patch; aqui só traduzimos cidade/UF e bairro para os campos da unidade.
  function aoAlterarEndereco(patch: Partial<{ cep: string; endereco: string; bairro: string; cidade: string }>) {
    setUnitForm((prev) => {
      const proximo = { ...prev };
      if (patch.cep !== undefined) proximo.cep = patch.cep;
      if (patch.endereco !== undefined) proximo.endereco = patch.endereco;
      if (patch.bairro !== undefined) proximo.bairro = patch.bairro;
      if (patch.cidade !== undefined) {
        const partes = patch.cidade.split(' - ');
        if (partes.length > 1 && partes[partes.length - 1].length === 2) {
          proximo.uf = partes.pop()!.toUpperCase();
          proximo.cidade = partes.join(' - ');
        } else proximo.cidade = patch.cidade;
      }
      return proximo;
    });
  }

  async function criarUnidade(event: React.FormEvent) {
    event.preventDefault();
    if (!empresaId) return;
    setSaving(true);
    try {
      const { bairro, ...dadosUnidade } = unitForm;
      await api.post('/operacional/unidades', { ...dadosUnidade, endereco: [dadosUnidade.endereco, bairro].filter(Boolean).join(' — '), empresa_id: empresaId });
      setUnitForm(emptyUnit); setResponsavelBusca('');
      setToast({ tipo: 'ok', texto: 'Unidade criada.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao criar unidade.') });
    } finally {
      setSaving(false);
    }
  }

  async function criarRegiao(event: React.FormEvent) {
    event.preventDefault();
    if (!empresaId) return;
    setSaving(true);
    try {
      await api.post('/operacional/regioes', { ...regionForm, empresa_id: empresaId });
      setRegionForm(emptyRegion);
      setToast({ tipo: 'ok', texto: 'Região criada.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao criar região.') });
    } finally {
      setSaving(false);
    }
  }

  async function salvarUnidadesRegiao() {
    if (!regionTarget) return;
    setSaving(true);
    try {
      await api.put(`/operacional/regioes/${regionTarget}/unidades`, { unidades: regionUnits, empresa_id: empresaId });
      setToast({ tipo: 'ok', texto: 'Região atualizada.' });
      setRegionTarget('');
      setRegionUnits([]);
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao atualizar região.') });
    } finally {
      setSaving(false);
    }
  }

  async function criarMembership(event: React.FormEvent) {
    event.preventDefault();
    if (!empresaId) return;
    setSaving(true);
    try {
      await api.post('/operacional/memberships', {
        ...membershipForm,
        empresa_id: empresaId,
        unidade_operacional_id: membershipForm.scope_level === 'LOCAL' ? membershipForm.unidade_operacional_id : null,
        regiao_operacional_id: membershipForm.scope_level === 'REGIONAL' ? membershipForm.regiao_operacional_id : null,
      });
      setMembershipForm(emptyMembership); setUsuarioBusca('');
      setToast({ tipo: 'ok', texto: 'Acesso concedido.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao conceder acesso.') });
    } finally {
      setSaving(false);
    }
  }

  async function revogarMembership(id: string) {
    if (!window.confirm('Revogar este acesso? A pessoa deixa de enxergar as unidades/regiões concedidas.')) return;
    setSaving(true);
    try {
      await api.patch(`/operacional/memberships/${id}/revogar`, { motivo: 'Revogado pelo painel operacional.' });
      setToast({ tipo: 'ok', texto: 'Acesso revogado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao revogar acesso.') });
    } finally {
      setSaving(false);
    }
  }

  async function criarCentroCusto(event: React.FormEvent) {
    event.preventDefault();
    if (!empresaId) return;
    setSaving(true);
    try {
      await api.post('/operacional/centros-custo', {
        ...centroForm, empresa_id: empresaId,
        unidade_operacional_id: centroForm.unidade_operacional_id || null,
      });
      setCentroForm(emptyCentro);
      setToast({ tipo: 'ok', texto: 'Centro de custo criado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao criar centro de custo.') });
    } finally {
      setSaving(false);
    }
  }

  async function atualizarCentroCusto(id: string, payload: Record<string, unknown>) {
    setSaving(true);
    try {
      await api.patch(`/operacional/centros-custo/${id}`, payload);
      setToast({ tipo: 'ok', texto: 'Centro de custo atualizado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao atualizar centro de custo.') });
    } finally {
      setSaving(false);
    }
  }

  async function criarGrupo(event: React.FormEvent) {
    event.preventDefault();
    if (!grupoNome.trim()) return;
    setSaving(true);
    try {
      await api.post('/operacional/grupos', { nome: grupoNome.trim() });
      setGrupoNome('');
      setToast({ tipo: 'ok', texto: 'Grupo criado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao criar grupo.') });
    } finally {
      setSaving(false);
    }
  }

  // Confirmação em modal próprio do painel, não window.confirm: o diálogo
  // nativo é dispensado em silêncio por automação e o clique parecia não
  // responder (validação de 2026-12-17). O modal também lista quem ainda
  // está sem escopo antes de tentar ativar.
  async function ativarEnforcement() {
    if (!empresaId || adminsSemEscopo.length > 0) return;
    setSaving(true);
    try {
      await api.post('/operacional/enforcement', { empresa_id: empresaId, reason: 'Ativação pelo painel operacional.' });
      setConfirmarAtivacao(false);
      setToast({ tipo: 'ok', texto: 'Controle por escopo ativado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setConfirmarAtivacao(false);
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao ativar controle por escopo.') });
    } finally {
      setSaving(false);
    }
  }

  async function atualizarUnidade(id: string, payload: Record<string, unknown>) {
    setSaving(true);
    try {
      await api.patch(`/operacional/unidades/${id}`, { ...payload, reason: 'Atualização pelo painel operacional.' });
      setToast({ tipo: 'ok', texto: 'Unidade atualizada.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao atualizar unidade.') });
    } finally {
      setSaving(false);
    }
  }

  async function atualizarRegiao(id: string, payload: Record<string, unknown>) {
    setSaving(true);
    try {
      await api.patch(`/operacional/regioes/${id}`, { ...payload, reason: 'Atualização pelo painel operacional.' });
      setToast({ tipo: 'ok', texto: 'Região atualizada.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao atualizar região.') });
    } finally {
      setSaving(false);
    }
  }

  async function atualizarGrupo(id: string, payload: Record<string, unknown>) {
    setSaving(true);
    try {
      await api.patch(`/operacional/grupos/${id}`, { ...payload, reason: 'Atualização pelo painel operacional.' });
      setToast({ tipo: 'ok', texto: 'Grupo atualizado.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao atualizar grupo.') });
    } finally {
      setSaving(false);
    }
  }

  async function vincularEmpresaAoGrupo(grupoId: string) {
    if (!empresaId) return;
    setSaving(true);
    try {
      await api.post(`/operacional/grupos/${grupoId}/empresas`, { empresa_id: empresaId, status: 'ativo', reason: 'Vínculo pelo painel operacional.' });
      setToast({ tipo: 'ok', texto: 'Empresa vinculada ao grupo.' });
      await carregarTudo(empresaId);
    } catch (error) {
      setToast({ tipo: 'erro', texto: mensagemErro(error, 'Erro ao vincular empresa ao grupo.') });
    } finally {
      setSaving(false);
    }
  }

  if (!isSuper && !governanca) {
    return <div className="bg-white border border-gray-200 rounded-lg p-6 text-sm text-gray-600">Carregando governança do portal...</div>;
  }

  if (!canManage) {
    return (
      <div className="bg-white border border-gray-200 rounded-lg p-6">
        <h1 className="text-xl font-bold text-gray-900">Estrutura Operacional</h1>
        <p className="mt-2 text-sm text-gray-600">Este recurso depende do plano e das permissões do seu perfil.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {toast && (
        <div className={`fixed top-20 right-6 z-50 rounded-lg px-4 py-3 text-sm font-semibold shadow ${toast.tipo === 'ok' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.texto}
        </div>
      )}

      {confirmarAtivacao && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="ativar-escopo-titulo">
          <div className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl">
            <h2 id="ativar-escopo-titulo" className="text-lg font-bold text-gray-900">Ativar controle por escopo</h2>
            <p className="mt-2 text-sm text-gray-600">Ativar faz o sistema passar a restringir cada pessoa às unidades/regiões concedidas no passo 5. Sem concessão, a pessoa pode ficar sem enxergar a operação.</p>
            {adminsSemEscopo.length > 0 ? (
              <>
                <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
                  Ainda faltam {adminsSemEscopo.length} administrador(es) sem escopo. Conceda o escopo de cada um no passo 5 antes de ativar:
                </p>
                <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-sm text-gray-800">
                  {adminsSemEscopo.map((u) => (
                    <li key={u.id} className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">{rotuloUsuario(u)}</li>
                  ))}
                </ul>
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                  <button type="button" onClick={() => setConfirmarAtivacao(false)} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Voltar</button>
                  <a href="#secao-acessos" onClick={() => setConfirmarAtivacao(false)} className="inline-flex items-center rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800">Ir ao passo 5 · Pessoas e escopos</a>
                </div>
              </>
            ) : (
              <>
                <p className="mt-4 rounded-lg bg-green-50 px-3 py-2 text-sm font-semibold text-green-800">Todos os administradores ativos já têm escopo concedido.</p>
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                  <button type="button" onClick={() => setConfirmarAtivacao(false)} disabled={saving} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Cancelar</button>
                  <button type="button" onClick={ativarEnforcement} disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60">
                    <ShieldCheck size={16} /> {saving ? 'Ativando...' : 'Ativar controle por escopo'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Estrutura Operacional</h1>
          <p className="mt-1 max-w-3xl text-sm text-gray-500">Ordem recomendada: <strong>1</strong> grupo empresarial (opcional, só quando há empresas com CNPJ próprio) → <strong>2</strong> filiais/unidades → <strong>3</strong> regiões agrupando filiais → <strong>4</strong> centros de custo → <strong>5</strong> pessoas e escopos → <strong>6</strong> ativar o controle por escopo por último.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {isSuper && (
            <select
              value={empresaId}
              onChange={(event) => setEmpresaId(event.target.value)}
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-800"
            >
              <option value="">Selecione uma empresa</option>
              {empresas.map((empresa) => <option key={empresa.id} value={empresa.id}>{empresa.nome}</option>)}
            </select>
          )}
          <button
            onClick={() => carregarTudo(empresaId)}
            disabled={loading || !empresaId}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Atualizar
          </button>
          <button
            onClick={() => setConfirmarAtivacao(true)}
            disabled={saving || !empresaId || contexto?.rollout_mode === 'enforced'}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
          >
            <ShieldCheck size={16} /> Ativar controle por escopo (passo final)
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="flex items-center gap-2 text-gray-500"><Building2 size={18} /> Empresa</div>
          <p className="mt-2 truncate text-lg font-bold text-gray-900">{selectedEmpresa?.nome || user?.empresa_nome || '-'}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="flex items-center gap-2 text-gray-500"><Globe2 size={18} /> Modo</div>
          <p className="mt-2 text-lg font-bold text-gray-900">{modoLabel(contexto?.mode || contexto?.rollout_mode)}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="flex items-center gap-2 text-gray-500"><MapPinned size={18} /> Unidades</div>
          <p className="mt-2 text-lg font-bold text-gray-900">{unidades.length}</p>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="flex items-center gap-2 text-gray-500"><ShieldCheck size={18} /> Acessos ativos</div>
          <p className="mt-2 text-lg font-bold text-gray-900">{memberships.filter((m) => m.status === 'ativo').length}</p>
        </div>
      </div>

      {setup && (
        <section className="rounded-lg border border-gray-200 bg-white p-5" aria-label="Configuração guiada da estrutura">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-gray-900">Configuração guiada</h2>
            <span className="text-sm font-semibold text-gray-500">{setup.concluidos} de {setup.total} passos</span>
          </div>
          <p className="mt-1 text-sm text-gray-500">Tem CNPJ próprio? É empresa do grupo. Não tem? É unidade da empresa. Empresa pequena pode parar no primeiro passo.</p>
          <nav aria-label="Ordem de criação" className="mt-3 flex flex-wrap gap-2 text-sm font-semibold text-green-800">
            <a className="rounded-full border border-green-200 px-3 py-1" href="#secao-grupos">1 · Grupo (opcional)</a>
            <a className="rounded-full border border-green-200 px-3 py-1" href="#secao-unidades">2 · Filiais/unidades</a>
            <a className="rounded-full border border-green-200 px-3 py-1" href="#secao-regioes">3 · Regiões</a>
            <a className="rounded-full border border-green-200 px-3 py-1" href="#secao-centros">4 · Centros de custo</a>
            <a className="rounded-full border border-green-200 px-3 py-1" href="#secao-acessos">5 · Pessoas e escopos</a>
          </nav>
          <p className="mt-2 text-sm text-gray-500">A filial vem antes da região: a região apenas agrupa filiais que já existem. O controle por escopo é o botão no topo e só deve ser ativado no fim, quando cada pessoa já tiver sua concessão. Atenção à diferença: o <strong>responsável da filial</strong> (passo 2) é só a pessoa de referência daquela unidade; <strong>vincular usuários aos escopos</strong> (passo 5) é o que define quem enxerga cada filial, região ou a empresa inteira.</p>
          <ol className="mt-4 grid gap-2 md:grid-cols-5">
            {setup.passos.map((passo, indice) => (
              <li key={passo.chave} className={`rounded-lg border px-3 py-2 text-sm ${passo.feito ? 'border-green-200 bg-green-50 text-green-900' : 'border-gray-200 bg-gray-50 text-gray-600'}`}>
                <span className="font-bold">{indice + 1}. {passo.feito ? '✓' : '○'}</span> {passo.titulo}
              </li>
            ))}
          </ol>
          <div className="mt-4 rounded-lg border border-gray-100 bg-gray-50 px-4 py-3 text-sm text-gray-800" aria-label="Árvore da estrutura">
            <p className="font-bold">{selectedEmpresa?.nome || user?.empresa_nome || 'Empresa'}</p>
            <ul className="ml-4 mt-1 space-y-1">
              {unidades.filter((u) => u.status === 'ativo').map((u) => (
                <li key={u.id}>↳ {u.nome}{u.documento ? ` · CNPJ ${u.documento}` : ' · unidade sem CNPJ próprio'}{u.cidade ? ` · ${u.cidade}/${u.uf || ''}` : ''}
                  {centros.filter((c) => c.unidade_operacional_id === u.id && c.status === 'ativo').map((c) => (
                    <span key={c.id} className="block ml-4 text-gray-500">↳ Centro de custo {c.codigo} — {c.nome}</span>
                  ))}
                </li>
              ))}
              {!unidades.length && <li className="text-gray-500">Nenhuma unidade ainda — crie a matriz ou a primeira unidade abaixo.</li>}
            </ul>
          </div>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <section id="secao-unidades" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-gray-900">2 · Filiais e unidades operacionais</h2>
            <span className="text-xs font-semibold text-gray-400">{loading ? 'Carregando' : `${unidades.length} registros`}</span>
          </div>
          <form onSubmit={criarUnidade} className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-semibold text-gray-700">Nome da filial/unidade
              <input value={unitForm.nome} onChange={(e) => setUnitForm({ ...unitForm, nome: e.target.value })} required placeholder="Ex.: Filial Luís Eduardo Magalhães" className={`w-full rounded-lg border border-gray-300 px-3 py-3 text-base mt-1`} />
            </label>
            <label className="text-sm font-semibold text-gray-700">Tipo
              <select value={unitForm.tipo} onChange={(e) => setUnitForm({ ...unitForm, tipo: e.target.value })} aria-label="Tipo da unidade" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base">
                <option value="matriz">Matriz</option><option value="filial">Filial</option><option value="base">Base</option><option value="operacional">Operacional</option><option value="outro">Outro</option>
              </select>
            </label>
            <label className="text-sm font-semibold text-gray-700">Código interno (opcional)
              <span className="mt-1 flex gap-2">
                <input value={unitForm.codigo} onChange={(e) => setUnitForm({ ...unitForm, codigo: e.target.value })} placeholder="Código da empresa, se tiver" className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base" />
                <button type="button" onClick={() => setUnitForm({ ...unitForm, codigo: gerarCodigo('FIL', unitForm.nome, unidades.map((u) => u.codigo)) })} className="shrink-0 rounded-lg border border-green-700 px-3 py-3 text-sm font-semibold text-green-700 hover:bg-green-50">Gerar código</button>
              </span>
              <span className="mt-1 block text-xs font-normal text-gray-500">Sem código próprio? Gere um ou deixe em branco.</span>
            </label>
            <label className="text-sm font-semibold text-gray-700">CNPJ da filial (opcional)
              <input value={unitForm.documento} onChange={(e) => setUnitForm({ ...unitForm, documento: e.target.value })} placeholder="Só se a filial tiver CNPJ próprio" inputMode="numeric" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base" />
            </label>
            <div className="md:col-span-2">
              <p className="mb-1 text-sm font-semibold text-gray-700">CEP primeiro — a integração nativa do sistema preenche rua, bairro, cidade e UF</p>
              <CampoCepEndereco
                idPrefixo="unidade"
                valores={{ cep: unitForm.cep, endereco: unitForm.endereco, bairro: unitForm.bairro, cidade: unitForm.cidade ? `${unitForm.cidade}${unitForm.uf ? ` - ${unitForm.uf}` : ''}` : '' }}
                aoAlterar={aoAlterarEndereco}
              />
            </div>
            <label className="text-sm font-semibold text-gray-700 md:col-span-2">Responsável pela unidade (busque o usuário do sistema)
              <input value={responsavelBusca} onChange={(e) => selecionarResponsavel(e.target.value)} list="usuarios-sistema" placeholder="Digite nome ou e-mail do usuário" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base" />
              <datalist id="usuarios-sistema">{usuarios.map((u) => <option key={u.id} value={rotuloUsuario(u)} />)}</datalist>
              <span className="mt-1 block text-xs font-normal text-gray-500">{unitForm.responsavel_usuario_id ? 'Pessoa de referência desta unidade. Isso não concede acesso: quem enxerga o quê é definido no passo 5.' : 'Pessoa de referência desta unidade, escolhida entre os usuários existentes — isso não concede acesso (quem enxerga o quê é o passo 5). Não achou a pessoa? Convide ou crie o usuário antes, na página Usuários.'}</span>
            </label>
            <label className="flex items-start gap-2 rounded-lg border border-gray-300 px-3 py-3 text-sm text-gray-700 md:col-span-2">
              <input type="checkbox" checked={unitForm.is_default} onChange={(e) => setUnitForm({ ...unitForm, is_default: e.target.checked })} className="mt-1" />
              <span><strong>Unidade padrão</strong> — é a unidade pré-selecionada quando o usuário entra e ainda não escolheu outra. Se não for padrão, ela continua existindo normalmente, só não vem selecionada de início. Só uma unidade fica padrão por vez.</span>
            </label>
            <button disabled={saving || !empresaId} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-3 text-base font-semibold text-white hover:bg-green-800 disabled:opacity-60 md:col-span-2">
              <Plus size={18} /> Criar filial/unidade
            </button>
          </form>
          <div className="mt-5 overflow-hidden rounded-lg border border-gray-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr><th className="px-3 py-2">Nome</th><th className="px-3 py-2">Local</th><th className="px-3 py-2">Status</th><th className="px-3 py-2"></th></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {unidades.map((unidade) => (
                  <tr key={unidade.id}>
                    <td className="px-3 py-2 font-medium text-gray-900">{unidade.nome}{unidade.is_default && <span className="ml-2 rounded bg-green-50 px-2 py-0.5 text-xs text-green-700">padrão</span>}</td>
                    <td className="px-3 py-2 text-gray-600">{[unidade.cidade, unidade.uf].filter(Boolean).join(' / ') || '-'}{unidade.documento && <span className="block text-xs text-gray-400">CNPJ {unidade.documento}</span>}{unidade.responsavel_nome && <span className="block text-xs text-gray-400">Resp.: {unidade.responsavel_nome}</span>}</td>
                    <td className="px-3 py-2 text-gray-600">{unidade.status}</td>
                    <td className="px-3 py-2 text-right">
                      {!unidade.is_default && unidade.status === 'ativo' && <button type="button" onClick={() => atualizarUnidade(unidade.id, { is_default: true })} className="mr-3 text-sm font-semibold text-green-700">Padrão</button>}
                      <button type="button" onClick={() => atualizarUnidade(unidade.id, { status: unidade.status === 'ativo' ? 'arquivado' : 'ativo' })} className="text-sm font-semibold text-gray-700">
                        {unidade.status === 'ativo' ? 'Arquivar' : 'Reativar'}
                      </button>
                    </td>
                  </tr>
                ))}
                {!unidades.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-gray-500">Nenhuma unidade cadastrada.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section id="secao-regioes" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-gray-900">3 · Regiões (agrupam filiais já criadas)</h2>
            <MapPinned size={18} className="text-gray-400" />
          </div>
          <p className="mt-1 text-sm text-gray-500">A região vem <strong>depois</strong> das filiais: ela só agrupa filiais já criadas (ex.: Oeste Baiano = LEM + Barreiras). Nome, código opcional e o vínculo das unidades são suficientes para começar; responsável e metas por região são evolução futura.</p>
          <form onSubmit={criarRegiao} className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-semibold text-gray-700">Nome da região
              <input value={regionForm.nome} onChange={(e) => setRegionForm({ ...regionForm, nome: e.target.value })} required placeholder="Ex.: Oeste Baiano" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base" />
            </label>
            <label className="text-sm font-semibold text-gray-700">Código interno (opcional)
              <span className="mt-1 flex gap-2">
                <input value={regionForm.codigo} onChange={(e) => setRegionForm({ ...regionForm, codigo: e.target.value })} placeholder="Código da empresa, se tiver" className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base" />
                <button type="button" onClick={() => setRegionForm({ ...regionForm, codigo: gerarCodigo('REG', regionForm.nome, regioes.map((r) => r.codigo)) })} className="shrink-0 rounded-lg border border-green-700 px-3 py-3 text-sm font-semibold text-green-700 hover:bg-green-50">Gerar código</button>
              </span>
            </label>
            <button disabled={saving || !empresaId} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-3 text-base font-semibold text-white hover:bg-green-800 disabled:opacity-60 md:col-span-2"><Plus size={18} /> Criar região</button>
          </form>
          <div className="mt-5 space-y-3">
            <select value={regionTarget} onChange={(e) => { setRegionTarget(e.target.value); setRegionUnits(regioes.find((r) => r.id === e.target.value)?.unidades_ids || []); }} className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base">
              <option value="">Selecione uma região para vincular unidades</option>
              {regioes.map((regiao) => <option key={regiao.id} value={regiao.id}>{regiao.nome}</option>)}
            </select>
            {regionTarget && (
              <div className="rounded-lg border border-gray-200 p-3">
                <div className="grid gap-2 md:grid-cols-2">
                  {unidades.map((unidade) => (
                    <label key={unidade.id} className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={regionUnits.includes(unidade.id)}
                        onChange={(e) => setRegionUnits((current) => e.target.checked ? [...current, unidade.id] : current.filter((id) => id !== unidade.id))}
                      />
                      {unidade.nome}
                    </label>
                  ))}
                </div>
                <button onClick={salvarUnidadesRegiao} disabled={saving} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-green-700 px-4 py-2 text-sm font-semibold text-green-700 hover:bg-green-50 disabled:opacity-60" type="button">
                  <CheckCircle2 size={16} /> Salvar vínculos
                </button>
              </div>
            )}
            <div className="grid gap-2">
              {regioes.map((regiao) => (
                <div key={regiao.id} className="flex items-center justify-between rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm font-medium text-gray-800">
                  <span>{regiao.nome} <span className="text-gray-400">{regiao.codigo || ''}</span></span>
                  <button type="button" onClick={() => atualizarRegiao(regiao.id, { status: regiao.status === 'ativo' ? 'arquivado' : 'ativo' })} className="font-semibold text-gray-700">
                    {regiao.status === 'ativo' ? 'Arquivar' : 'Reativar'}
                  </button>
                </div>
              ))}
              {!regioes.length && <p className="py-4 text-center text-sm text-gray-500">Nenhuma região cadastrada.</p>}
            </div>
          </div>
        </section>
      </div>

      <section id="secao-centros" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-gray-900">4 · Centros de custo</h2>
          <span className="text-xs font-semibold text-gray-400">{centros.length} registros</span>
        </div>
        <p className="mt-1 text-sm text-gray-500">Ligável a uma unidade ou à empresa inteira, com código do ERP/contabilidade para rateio de frete, manutenção e combustível.</p>
        {!centrosDisponiveis && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Centros de custo aguardam a migration 101 no banco de produção.</p>}
        <form onSubmit={criarCentroCusto} className="mt-4 grid gap-3 md:grid-cols-5">
          <span className="flex gap-2"><input value={centroForm.codigo} onChange={(e) => setCentroForm({ ...centroForm, codigo: e.target.value })} required placeholder="Código (ou gere)" className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base" /><button type="button" onClick={() => setCentroForm({ ...centroForm, codigo: gerarCodigo('CC', centroForm.nome, centros.map((c) => c.codigo)) })} className="shrink-0 rounded-lg border border-green-700 px-3 py-3 text-sm font-semibold text-green-700 hover:bg-green-50">Gerar</button></span>
          <input value={centroForm.nome} onChange={(e) => setCentroForm({ ...centroForm, nome: e.target.value })} required placeholder="Nome do centro de custo" className="md:col-span-2 rounded-lg border border-gray-300 px-3 py-3 text-base" />
          <input value={centroForm.codigo_erp} onChange={(e) => setCentroForm({ ...centroForm, codigo_erp: e.target.value })} placeholder="Código ERP (opcional)" className="rounded-lg border border-gray-300 px-3 py-3 text-base" />
          <select value={centroForm.unidade_operacional_id} onChange={(e) => setCentroForm({ ...centroForm, unidade_operacional_id: e.target.value })} aria-label="Unidade do centro de custo" className="rounded-lg border border-gray-300 px-3 py-3 text-base">
            <option value="">Empresa inteira</option>
            {unidades.filter((u) => u.status === 'ativo').map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
          </select>
          <button disabled={saving || !empresaId || !centrosDisponiveis} className="md:col-span-5 inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Plus size={16} /> Criar centro de custo</button>
        </form>
        <div className="mt-4 grid gap-2 md:grid-cols-2">
          {centros.map((centro) => (
            <div key={centro.id} className="flex items-center justify-between rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm text-gray-800">
              <span><strong>{centro.codigo}</strong> — {centro.nome}
                <span className="block text-xs text-gray-400">{centro.unidade_operacional_id ? unidadeById.get(centro.unidade_operacional_id)?.nome || 'Unidade' : 'Empresa inteira'}{centro.codigo_erp ? ` · ERP ${centro.codigo_erp}` : ''} · {centro.status}</span>
              </span>
              <button type="button" onClick={() => atualizarCentroCusto(centro.id, { status: centro.status === 'ativo' ? 'arquivado' : 'ativo' })} className="font-semibold text-gray-700">
                {centro.status === 'ativo' ? 'Arquivar' : 'Reativar'}
              </button>
            </div>
          ))}
          {!centros.length && centrosDisponiveis && <p className="py-4 text-center text-sm text-gray-500">Nenhum centro de custo cadastrado.</p>}
        </div>
      </section>

      <section id="secao-acessos" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-gray-900">5 · Vincular usuários aos escopos (quem enxerga o quê)</h2>
          <Users size={18} className="text-gray-400" />
        </div>
        <p className="mt-1 text-sm text-gray-500">Sim: aqui você <strong>vincula cada usuário a um escopo</strong> — uma filial (Local), uma região (Regional) ou a empresa inteira (Global) — para definir o que ele enxerga. Por isso este passo vem <strong>depois</strong> de filiais, regiões e centros de custo, e <strong>antes</strong> de ativar o controle por escopo no topo. É diferente do responsável da filial (passo 2), que é apenas a pessoa de referência da unidade e não concede acesso. A pessoa precisa já ter usuário: se não aparecer na busca, convide ou crie antes na página Usuários.</p>
        <form onSubmit={criarMembership} className="mt-4 grid gap-3 lg:grid-cols-6">
          <span className="lg:col-span-2"><input value={usuarioBusca} onChange={(e) => selecionarUsuario(e.target.value)} list="usuarios-sistema" required placeholder="Busque o usuário por nome ou e-mail" aria-label="Buscar usuário" className="w-full rounded-lg border border-gray-300 px-3 py-3 text-base" /><span className="mt-1 block text-xs text-gray-500">{membershipForm.usuario_id ? 'Usuário selecionado.' : 'Selecione na lista — não precisa saber o ID.'}</span></span>
          <select value={membershipForm.scope_level} onChange={(e) => setMembershipForm({ ...membershipForm, scope_level: e.target.value as Membership['scope_level'], unidade_operacional_id: '', regiao_operacional_id: '' })} className="rounded-lg border border-gray-300 px-3 py-3 text-base">
            <option value="LOCAL">Local</option>
            <option value="REGIONAL">Regional</option>
            <option value="GLOBAL">Global</option>
          </select>
          {membershipForm.scope_level === 'LOCAL' ? (
            <select value={membershipForm.unidade_operacional_id} onChange={(e) => setMembershipForm({ ...membershipForm, unidade_operacional_id: e.target.value })} required className="rounded-lg border border-gray-300 px-3 py-3 text-base">
              <option value="">Unidade</option>
              {unidades.map((unidade) => <option key={unidade.id} value={unidade.id}>{unidade.nome}</option>)}
            </select>
          ) : membershipForm.scope_level === 'REGIONAL' ? (
            <select value={membershipForm.regiao_operacional_id} onChange={(e) => setMembershipForm({ ...membershipForm, regiao_operacional_id: e.target.value })} required className="rounded-lg border border-gray-300 px-3 py-3 text-base">
              <option value="">Região</option>
              {regioes.map((regiao) => <option key={regiao.id} value={regiao.id}>{regiao.nome}</option>)}
            </select>
          ) : (
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm font-medium text-gray-500">Todas as unidades</div>
          )}
          <select value={membershipForm.papel} onChange={(e) => setMembershipForm({ ...membershipForm, papel: e.target.value })} aria-label="Papel do acesso" className="rounded-lg border border-gray-300 px-3 py-3 text-base"><option value="operador">Operador</option><option value="gestor">Gestor</option><option value="admin">Administrador</option></select>
          <button disabled={saving || !empresaId} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><ShieldCheck size={16} /> Conceder</button>
        </form>
        <div className="mt-5 overflow-hidden rounded-lg border border-gray-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr><th className="px-3 py-2">Usuário</th><th className="px-3 py-2">Acesso</th><th className="px-3 py-2">Destino</th><th className="px-3 py-2">Status</th><th className="px-3 py-2"></th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {memberships.map((membership) => (
                <tr key={membership.id}>
                  <td className="px-3 py-2 text-sm text-gray-700">{(() => { const u = usuarios.find((x) => x.id === membership.usuario_id); return u ? rotuloUsuario(u) : membership.usuario_id; })()}</td>
                  <td className="px-3 py-2 font-semibold text-gray-900">{escopoLabel(membership.scope_level)}</td>
                  <td className="px-3 py-2 text-gray-600">
                    {membership.scope_level === 'LOCAL'
                      ? unidadeById.get(membership.unidade_operacional_id || '')?.nome || membership.unidade_operacional_id || '-'
                      : membership.scope_level === 'REGIONAL'
                        ? regiaoById.get(membership.regiao_operacional_id || '')?.nome || membership.regiao_operacional_id || '-'
                        : 'Todas'}
                  </td>
                  <td className="px-3 py-2 text-gray-600">{membership.status}</td>
                  <td className="px-3 py-2 text-right">
                    {membership.status === 'ativo' && (
                      <button type="button" onClick={() => revogarMembership(membership.id)} className="text-sm font-semibold text-red-600 hover:text-red-700">Revogar</button>
                    )}
                  </td>
                </tr>
              ))}
              {!memberships.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-500">Nenhum acesso concedido.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {isSuper && (
        <section id="secao-grupos" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-gray-900">1 · Grupos empresariais (opcional)</h2>
            <Globe2 size={18} className="text-gray-400" />
          </div>
          <p className="mt-1 text-sm text-gray-500">Grupo empresarial reúne <strong>empresas com CNPJ próprio</strong> da mesma família (ex.: matriz em um estado e outra empresa do mesmo dono em outro), para enxergar o conjunto e, no futuro, consolidar relatórios e mover demanda entre elas. Empresa única não precisa de grupo: comece direto pelas filiais.</p>
          <form onSubmit={criarGrupo} className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input value={grupoNome} onChange={(e) => setGrupoNome(e.target.value)} placeholder="Nome do grupo" className="flex-1 rounded-lg border border-gray-300 px-3 py-3 text-base" />
            <button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-60"><Plus size={16} /> Criar grupo</button>
          </form>
          <div className="mt-4 grid gap-2 md:grid-cols-3">
            {grupos.map((grupo) => (
              <div key={grupo.id} className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm font-medium text-gray-800">
                <div className="flex items-center justify-between gap-2">
                  <span>{grupo.nome} <span className="text-gray-400">{grupo.status}</span></span>
                  <button type="button" onClick={() => atualizarGrupo(grupo.id, { status: grupo.status === 'ativo' ? 'arquivado' : 'ativo' })} className="text-gray-700">
                    {grupo.status === 'ativo' ? 'Arquivar' : 'Reativar'}
                  </button>
                </div>
                {empresaId && grupo.status === 'ativo' && (
                  <button type="button" onClick={() => vincularEmpresaAoGrupo(grupo.id)} className="mt-2 text-xs font-semibold text-green-700">
                    Vincular empresa selecionada
                  </button>
                )}
              </div>
            ))}
            {!grupos.length && <p className="text-sm text-gray-500">Nenhum grupo cadastrado.</p>}
          </div>
        </section>
      )}
    </div>
  );
};
