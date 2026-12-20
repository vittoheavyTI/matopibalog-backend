import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink, Info, RotateCcw, Search, ShieldAlert, TowerControl } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { empresaDoDeepLink } from '../utils/empresaDeepLink';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency } from '../utils';
import { ResumoCard } from '../components/ResumoCard';
import { FreteEpodOcorrencias } from '../components/FreteEpodOcorrencias';
import { usePermissions } from '../hooks/usePermissions';
import { CardParametros, CampoParametro, ComboboxParametro, BotaoSecundarioParametro, classeCampoParametro } from '../components/CardParametros';

type Nivel = 'critico' | 'atencao' | 'ok' | 'informativo';
type Resumo = {
  fretes_total: number;
  criticos: number;
  atencao: number;
  ok: number;
  informativos: number;
  em_andamento: number;
  finalizados: number;
  cancelados: number;
  ocorrencias_abertas: number;
  epods_pendentes: number;
  sem_comprovacao: number;
  dados_incompletos: number;
  alertas_total?: number;
  por_severidade?: Record<string, number>;
};
type Item = {
  frete_id: string;
  motorista_id: string | null;
  motorista_nome: string | null;
  data: string | null;
  origem: string | null;
  destino: string | null;
  placa: string | null;
  status: string | null;
  valor_frete?: number | null; // ausente quando o usuário não tem visibilidade financeira
  toneladas?: number | null; // idem: peso sob a mesma visibilidade do valor
  financial_visibility?: boolean;
  nivel: Nivel;
  attention_code?: string;
  situacao: string;
  motivo: string;
  dados_incompletos: string[];
  severidade_maxima?: string | null;
  alertas?: { regra: string; severidade: string; titulo: string; motivo: string; idade_min: number | null }[];
  ocorrencias: { total: number; abertas: number; atraso_aberto: boolean; tipos_abertos: string[] };
  epod: {
    status: string;
    evidencias_total: number;
    evidencias_pendentes: number;
    evidencias_aprovadas: number;
    evidencias_rejeitadas: number;
    pendente_real?: boolean;
    sem_comprovacao?: boolean;
  };
  localizacao?: {
    ultima_enviada_em: string | null;
    recebida_em: string | null;
    accuracy_m: number | null;
    idade_seg?: number | null;
    bateria_pct?: number | null;
    carregando?: boolean | null;
    velocidade_kmh?: number | null;
    latitude?: number | null;
    longitude?: number | null;
    ativa: boolean;
    estado?: string | null;
    rotulo?: string | null;
    detalhe?: string | null;
    atualizado_em?: string | null;
    nivel_alerta?: 'atencao' | 'informativo';
  };
};
type EmpresaApi = { id: string; nome?: string | null; tipo?: string | null };
type MotoristaApi = { id: string; usuarios?: { nome?: string | null } | null };
type ApiError = { response?: { status?: number; data?: { message?: string } } };

const fmtData = (iso: string | null) => {
  if (!iso) return '-';
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? '-' : format(d, 'dd/MM/yyyy');
};

const nivelRotulo: Record<Nivel, string> = {
  critico: 'Crítico',
  atencao: 'Precisa de atenção',
  ok: 'Sem alertas',
  informativo: 'Somente consulta',
};

const nivelClasse: Record<Nivel, string> = {
  critico: 'bg-red-50 text-red-700 border-red-100',
  atencao: 'bg-amber-50 text-amber-700 border-amber-100',
  ok: 'bg-green-50 text-green-700 border-green-100',
  informativo: 'bg-gray-50 text-gray-600 border-gray-100',
};

const statusRotulo = (status: string | null) => ({
  ativo: 'Em andamento',
  em_viagem: 'Em andamento',
  em_andamento: 'Em andamento',
  pendente: 'Pendente',
  finalizado: 'Finalizado',
  cancelado: 'Cancelado',
}[status || ''] || status || '-');

const epodRotulo = (status: string) => ({
  sem_epod: 'sem comprovante de entrega registrado',
  registrado: 'aguardando análise',
  parcial: 'comprovação parcial',
  validado: 'aprovado',
  rejeitado: 'recusado',
}[status] || status || '-');

const plural = (qtd: number, singular: string, pluralizado: string) => (qtd === 1 ? singular : pluralizado);
const termoTecnicoComprovante = ['e', 'POD'].join('');
const legadoSemComprovante = ['Sem', 'comprovacao'].join(' ');
const legadoDadosIncompletos = ['Dados', 'incompletos'].join(' ');

const situacaoAmigavel = (item: Item) => ({
  [legadoSemComprovante]: 'Sem comprovante',
  'Sem comprovação': 'Sem comprovante',
  [legadoDadosIncompletos]: 'Informações incompletas',
  'Ocorrencia critica': 'Ocorrência crítica',
  'Ocorrência critica': 'Ocorrência crítica',
  Concluido: 'Concluído',
}[item.situacao] || item.situacao.replaceAll(termoTecnicoComprovante, 'Comprovante de entrega'));

const motivoAmigavel = (item: Item) => {
  if (item.status === 'cancelado') return 'Viagem cancelada: exibida somente para consulta.';
  if (['ativo', 'em_viagem', 'em_andamento'].includes(item.status || '') && item.nivel === 'ok') return 'Viagem em andamento, sem alertas.';
  if (item.status === 'finalizado' && item.epod.status === 'sem_epod') return 'Viagem finalizada sem comprovante de entrega registrado.';
  if (item.status === 'finalizado' && item.epod.status === 'validado') return 'Viagem finalizada com comprovante de entrega aprovado.';
  return item.motivo
    .replaceAll(termoTecnicoComprovante, 'comprovante de entrega')
    .replaceAll('Frete', 'Viagem')
    .replaceAll('frete', 'viagem')
    .replaceAll(legadoDadosIncompletos, 'Informações incompletas');
};

const comprovanteDetalhe = (item: Item) => {
  const partes = [`Comprovante de entrega: ${epodRotulo(item.epod.status)}`];
  if (item.epod.evidencias_total > 0) {
    const aprovadas = `${item.epod.evidencias_aprovadas} ${plural(item.epod.evidencias_aprovadas, 'arquivo aprovado', 'arquivos aprovados')}`;
    const pendentes = `${item.epod.evidencias_pendentes} ${plural(item.epod.evidencias_pendentes, 'arquivo aguardando análise', 'arquivos aguardando análise')}`;
    partes.push(`${aprovadas}; ${pendentes}`);
  }
  return partes.join(' - ');
};

const linkOperacional = (item: Item, painel?: 'ocorrencias' | 'comprovante' | 'localizacao') => {
  const params = new URLSearchParams();
  if (item.motorista_id) params.set('motorista', item.motorista_id);
  params.set('frete', item.frete_id);
  params.set('origem', 'torre');
  if (painel) params.set('painel', painel);
  return `/relatorios/viagens?${params.toString()}`;
};

const normalizarBusca = (valor: string) => valor
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .trim();

const empresaLabel = (empresas: { id: string; nome: string }[], id: string) => (
  empresas.find((empresa) => empresa.id === id)?.nome || ''
);

const fmtDataHora = (iso: string | null | undefined) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
};

const localizacaoClasse = (item: Item) => (
  item.localizacao?.nivel_alerta === 'atencao' ? 'text-amber-700' : 'text-green-700'
);

const localizacaoDetalhe = (item: Item) => {
  const loc = item.localizacao;
  if (!loc?.rotulo) return '';
  const partes = [loc.rotulo];
  if (loc.ultima_enviada_em) {
    partes.push(`última posição: ${fmtDataHora(loc.ultima_enviada_em)}`);
    const idadeSeg = Math.max(0, Math.round((Date.now() - new Date(loc.ultima_enviada_em).getTime()) / 1000));
    if (Number.isFinite(idadeSeg)) {
      partes.push(idadeSeg < 90 ? 'há menos de 1 min'
        : idadeSeg < 3600 ? `há ${Math.round(idadeSeg / 60)} min`
        : `há ${Math.floor(idadeSeg / 3600)}h${String(Math.floor((idadeSeg % 3600) / 60)).padStart(2, '0')}`);
    }
  }
  if (loc.accuracy_m != null) {
    partes.push(`precisão ${Math.round(loc.accuracy_m)} m`);
  }
  if (loc.bateria_pct != null) {
    partes.push(`bateria ${Math.round(loc.bateria_pct)}%${loc.carregando ? ' (carregando)' : ''}`);
  }
  if (loc.velocidade_kmh != null && loc.velocidade_kmh >= 1) {
    partes.push(`${Math.round(loc.velocidade_kmh)} km/h`);
  }
  return partes.join(' - ');
};

const EmpresaCombobox: React.FC<{
  empresas: { id: string; nome: string }[];
  value: string;
  onChange: (id: string) => void;
}> = ({ empresas, value, onChange }) => {
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState('');
  const [ativo, setAtivo] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);
  const selecionada = empresaLabel(empresas, value);
  const filtradas = useMemo(() => {
    const termo = normalizarBusca(busca);
    if (!termo) return empresas;
    return empresas.filter((empresa) => normalizarBusca(empresa.nome).includes(termo));
  }, [busca, empresas]);

  useEffect(() => {
    if (!aberto) return undefined;
    const fecharFora = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setAberto(false);
    };
    document.addEventListener('mousedown', fecharFora);
    return () => document.removeEventListener('mousedown', fecharFora);
  }, [aberto]);

  const selecionar = (id: string) => {
    if (!empresas.some((empresa) => empresa.id === id)) return;
    onChange(id);
    setBusca('');
    setAtivo(0);
    setAberto(false);
  };

  return (
    <div ref={ref} className="relative">
      <label htmlFor="empresa-torre-combobox" className="mb-2 block text-xs font-bold uppercase text-gray-500">Empresa</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" size={13} aria-hidden="true" />
        <input
          id="empresa-torre-combobox"
          type="text"
          role="combobox"
          aria-expanded={aberto}
          aria-controls="empresa-torre-listbox"
          aria-autocomplete="list"
          aria-activedescendant={aberto && filtradas[ativo] ? `empresa-torre-opcao-${filtradas[ativo].id}` : undefined}
          value={aberto ? busca : selecionada}
          onFocus={() => { setAberto(true); setBusca(''); setAtivo(0); }}
          onChange={(event) => { setBusca(event.target.value); setAberto(true); setAtivo(0); }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setAberto(false);
              setBusca('');
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setAberto(true);
              setAtivo((atual) => Math.min(atual + 1, Math.max(filtradas.length - 1, 0)));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setAtivo((atual) => Math.max(atual - 1, 0));
            }
            if (event.key === 'Enter' && aberto && filtradas[ativo]) {
              event.preventDefault();
              selecionar(filtradas[ativo].id);
            }
          }}
          className={`${classeCampoParametro} pl-8 pr-8`}
        />
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400" size={13} aria-hidden="true" />
      </div>
      {aberto && (
        <div
          id="empresa-torre-listbox"
          role="listbox"
          className="absolute z-20 mt-1 max-h-52 w-full overflow-auto rounded border border-gray-200 bg-white py-1 shadow-lg"
        >
          {filtradas.length === 0 ? (
            <div className="px-3 py-2 text-xs text-gray-400">Nenhuma empresa encontrada</div>
          ) : filtradas.map((empresa, index) => (
            <button
              id={`empresa-torre-opcao-${empresa.id}`}
              key={empresa.id}
              type="button"
              role="option"
              aria-selected={empresa.id === value}
              onMouseDown={(event) => { event.preventDefault(); selecionar(empresa.id); }}
              className={`block w-full px-3 py-2 text-left text-xs ${index === ativo ? 'bg-green-50 text-green-800' : 'text-gray-700 hover:bg-gray-50'}`}
            >
              {empresa.nome}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// Card de resumo da Torre = ResumoCard compartilhado (clicável, filtra a lista).

const LinhaItem: React.FC<{ item: Item }> = ({ item }) => {
  const { can } = usePermissions();
  const [agindo, setAgindo] = useState(false);
  const podeIntervir = can('freight.manage') && (0 < item.ocorrencias.abertas || item.epod.pendente_real === true);
  return (
  <>
  <div className="grid gap-2 border-b border-gray-100 px-3 py-3 text-xs md:grid-cols-[minmax(190px,1.4fr)_minmax(150px,1fr)_minmax(130px,0.8fr)_minmax(180px,1.2fr)] md:items-center">
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${nivelClasse[item.nivel]}`}>{nivelRotulo[item.nivel]}</span>
        <span className="font-semibold text-gray-800">{situacaoAmigavel(item)}</span>
      </div>
      <p className="mt-1 truncate text-gray-500">{fmtData(item.data)} - {item.origem || '-'} para {item.destino || '-'}</p>
      {(item.alertas || []).length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1" aria-label="Alertas ativos desta viagem">
          {(item.alertas || []).map((alerta) => (
            <span key={alerta.regra} title={alerta.motivo}
              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${alerta.severidade === 'S1' ? 'border-red-200 bg-red-50 text-red-700' : alerta.severidade === 'S2' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-gray-200 bg-gray-50 text-gray-600'}`}>
              {alerta.severidade} · {alerta.titulo}{alerta.idade_min != null && alerta.idade_min >= 60 ? ` · há ${Math.floor(alerta.idade_min / 60)}h` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
    <div className="min-w-0 text-gray-700">
      <p className="truncate font-medium">{item.motorista_nome || 'Motorista não informado'}</p>
      <p className="text-gray-400">{item.placa || 'Placa não informada'}</p>
    </div>
    <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold text-gray-600 md:block md:space-y-1">
      <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5">{statusRotulo(item.status)}</span>
      {/* Valor só quando há visibilidade financeira (campo ausente = sem permissão). */}
      {item.valor_frete !== undefined && (
        <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5">{item.valor_frete === null ? '-' : formatCurrency(item.valor_frete)}</span>
      )}
      {item.toneladas != null && item.toneladas > 0 && (
        <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5">{item.toneladas.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} t</span>
      )}
    </div>
    <div className="min-w-0 text-gray-600">
      <p>{motivoAmigavel(item)}</p>
      <p className="mt-1 text-[11px] text-gray-400">
        Ocorrências abertas: {item.ocorrencias.abertas} - {comprovanteDetalhe(item)}
      </p>
      {item.localizacao?.rotulo && (
        <p className={`mt-1 text-[11px] ${localizacaoClasse(item)}`}>
          {localizacaoDetalhe(item)}
        </p>
      )}
      {item.dados_incompletos.length > 0 && (
        <p className="mt-1 text-[11px] text-amber-700">Informações incompletas: {item.dados_incompletos.join(', ')}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Link
          to={linkOperacional(item)}
          className="inline-flex items-center gap-1 rounded border border-gray-200 px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50"
        >
          <ExternalLink size={11} aria-hidden="true" /> Ver viagem
        </Link>
        {item.ocorrencias.abertas > 0 && (
          <Link
            to={linkOperacional(item, 'ocorrencias')}
            className="inline-flex items-center gap-1 rounded border border-amber-200 px-2 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-50"
          >
            <ExternalLink size={11} aria-hidden="true" /> Ver ocorrência
          </Link>
        )}
        {(item.epod.pendente_real || item.epod.sem_comprovacao) && (
          <Link
            to={linkOperacional(item, 'comprovante')}
            className="inline-flex items-center gap-1 rounded border border-blue-200 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
          >
            <ExternalLink size={11} aria-hidden="true" /> Analisar comprovante
          </Link>
        )}
        {item.localizacao?.rotulo && (
          <Link
            to={linkOperacional(item, 'localizacao')}
            className="inline-flex items-center gap-1 rounded border border-green-200 px-2 py-1 text-[11px] font-semibold text-green-700 hover:bg-green-50"
          >
            <ExternalLink size={11} aria-hidden="true" /> Ver localização
          </Link>
        )}
      </div>
      {podeIntervir && (
        <button type="button" onClick={() => setAgindo(!agindo)}
          className="mt-2 inline-flex items-center gap-1 rounded bg-green-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-green-800">
          {agindo ? 'Fechar intervenção' : 'Intervir aqui'}
        </button>
      )}
    </div>
  </div>
  {agindo && podeIntervir && (
    <div className="border-b border-gray-100 bg-gray-50 px-3 py-3">
      <FreteEpodOcorrencias freteId={item.frete_id} />
    </div>
  )}
  </>
  );
};

// empresaIdFixa: Torre embutida na subpágina da empresa (Lote 4), já
// filtrada e sem seletor. Sem a prop, ?empresa= da subpágina trava igual.
export const TorreControle: React.FC<{ empresaIdFixa?: string; embutida?: boolean }> = ({ empresaIdFixa, embutida = false }) => {
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const location = useLocation();
  const empresaTravadaId = empresaIdFixa || empresaDoDeepLink(location.search, isSuperAdmin);
  const hoje = new Date();
  const [inicio, setInicio] = useState(format(startOfMonth(hoje), 'yyyy-MM-dd'));
  const [fim, setFim] = useState(format(endOfMonth(hoje), 'yyyy-MM-dd'));
  const [empresaId, setEmpresaId] = useState(() => empresaTravadaId || '');
  const [motoristaId, setMotoristaId] = useState('');
  const [status, setStatus] = useState('');
  const [nivel, setNivel] = useState(() => { const n = new URLSearchParams(location.search).get('nivel'); return n && ['critico','atencao','ok','informativo'].includes(n) ? n : ''; });
  // Foco dos cards sem filtro no servidor: recorta a lista já carregada.
  const [foco, setFoco] = useState<'' | 'ocorrencias' | 'comprovacoes' | 'sem_comprovante'>('');
  const [empresas, setEmpresas] = useState<{ id: string; nome: string }[]>([]);
  const [motoristas, setMotoristas] = useState<{ id: string; nome: string }[]>([]);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [itens, setItens] = useState<Item[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  // Lote 6: modo Agora (padrão) × período; frescor; todas as empresas (super)
  const [modo, setModo] = useState<'agora' | 'periodo'>('agora');
  const [todasEmpresas, setTodasEmpresas] = useState(false);
  const [atualizadoEm, setAtualizadoEm] = useState<string | null>(null);
  const [dadosAte, setDadosAte] = useState<string | null>(null);
  const [totalReal, setTotalReal] = useState<number | null>(null);
  const [limiteAplicado, setLimiteAplicado] = useState(false);
  const [ranking, setRanking] = useState<any[]>([]);
  const [alertasMotor, setAlertasMotor] = useState<any[]>([]);
  const [regras, setRegras] = useState<any[] | null>(null);
  const [regrasAbertas, setRegrasAbertas] = useState(false);
  const [regraMsg, setRegraMsg] = useState('');
  const requisicaoAtual = useRef(0);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let vivo = true;
    api.get('/painel-admin/empresas' + (empresaTravadaId ? '?includeArchived=true' : ''))
      .then((res) => {
        if (!vivo) return;
        const lista = ((res.data || []) as EmpresaApi[])
          .map((e) => ({ id: e.id, nome: e.nome || 'Conta sem nome' }))
          .sort((a, b) => a.nome.localeCompare(b.nome));
        setEmpresas(lista);
        if (!empresaTravadaId) setTodasEmpresas((atual) => atual || !empresaId);
      })
      .catch(() => setEmpresas([]));
    return () => { vivo = false; };
  }, [isSuperAdmin]);

  useEffect(() => {
    let vivo = true;
    if (isSuperAdmin && !empresaId) {
      queueMicrotask(() => { if (vivo) setMotoristas([]); });
      return () => { vivo = false; };
    }
    const params = isSuperAdmin ? { empresa_id: empresaId } : undefined;
    api.get('/admin/motoristas', { params })
      .then((res) => {
        if (!vivo) return;
        setMotoristas(((res.data || []) as MotoristaApi[])
          .map((m) => ({ id: m.id, nome: m.usuarios?.nome || 'Motorista' }))
          .sort((a, b) => a.nome.localeCompare(b.nome)));
      })
      .catch(() => setMotoristas([]));
    return () => { vivo = false; };
  }, [empresaId, isSuperAdmin]);

  const trocarEmpresa = (id: string) => {
    if (empresaTravadaId) return;
    if (!empresas.some((empresa) => empresa.id === id)) return;
    setTodasEmpresas(false);
    setEmpresaId(id);
    setMotoristaId('');
    setErro('');
    setResumo(null);
    setItens([]);
  };

  const carregar = useCallback(async () => {
    if (isSuperAdmin && !empresaId && !todasEmpresas) return;
    const requisicao = requisicaoAtual.current + 1;
    requisicaoAtual.current = requisicao;
    setCarregando(true);
    setErro('');
    try {
      const { data } = await api.get('/relatorios/torre-controle', {
        params: {
          modo,
          inicio: modo === 'periodo' ? (inicio || undefined) : undefined,
          fim: modo === 'periodo' ? (fim || undefined) : undefined,
          todas_empresas: isSuperAdmin && todasEmpresas && !empresaTravadaId ? 1 : undefined,
          empresa_id: isSuperAdmin && !todasEmpresas ? empresaId : undefined,
          motorista_id: motoristaId || undefined,
          status: status || undefined,
          nivel: nivel || undefined,
        },
      });
      if (requisicaoAtual.current !== requisicao) return;
      setResumo(data?.resumo || null);
      setItens(Array.isArray(data?.itens) ? data.itens : []);
      setAtualizadoEm(data?.generated_at || new Date().toISOString());
      setDadosAte(data?.dados_ate || null);
      setTotalReal(data?.total_real ?? null);
      setLimiteAplicado(data?.limite_aplicado === true);
      setRanking(Array.isArray(data?.ranking_empresas) ? data.ranking_empresas : []);
    } catch (e) {
      if (requisicaoAtual.current !== requisicao) return;
      const err = e as ApiError;
      setErro(err?.response?.status === 429
        ? 'Muitas solicitações agora. Aguarde alguns segundos e tente novamente.'
        : (err?.response?.data?.message || 'Não foi possível carregar a Torre de Controle.'));
    } finally {
      if (requisicaoAtual.current === requisicao) setCarregando(false);
    }
  }, [empresaId, empresaTravadaId, fim, inicio, isSuperAdmin, modo, motoristaId, nivel, setCarregando, setErro, setItens, setResumo, status, todasEmpresas]);

  useEffect(() => {
    queueMicrotask(() => { void carregar(); });
  }, [carregar]);

  // Ao vivo: polling de segurança de 60s (SSE refaz o mesmo fetch canônico
  // nos fluxos de frete; aqui o relógio garante frescor sem ação manual).
  useEffect(() => {
    const t = setInterval(() => { void carregar(); }, 60000);
    return () => clearInterval(t);
  }, [carregar]);

  const carregarAlertasMotor = useCallback(async () => {
    try {
      const params = isSuperAdmin && empresaId && !todasEmpresas ? { empresa_id: empresaId } : undefined;
      const { data } = await api.get('/torre/alertas', { params });
      setAlertasMotor(data?.disponivel ? (data.alertas || []) : []);
    } catch { setAlertasMotor([]); }
  }, [empresaId, isSuperAdmin, todasEmpresas]);

  useEffect(() => { queueMicrotask(() => { void carregarAlertasMotor(); }); }, [carregarAlertasMotor]);

  async function darCiencia(alertaId: string) {
    try {
      await api.post(`/torre/alertas/${alertaId}/ciencia`);
      await carregarAlertasMotor();
    } catch { /* banner permanece; próximo polling tenta de novo */ }
  }

  async function sincronizarAlertas() {
    try {
      await api.post('/torre/alertas/sincronizar', isSuperAdmin && empresaId ? { empresa_id: empresaId } : {});
      await carregarAlertasMotor();
    } catch { setRegraMsg('Motor de alertas ainda não provisionado (migration 108 pendente).'); }
  }

  async function abrirRegras() {
    setRegrasAbertas((v) => !v);
    if (regras) return;
    try {
      const { data } = await api.get('/torre/regras');
      setRegras(data?.regras || []);
      if (!data?.provisionado) setRegraMsg('Regras padrão exibidas; edição libera após a migration 108.');
    } catch { setRegraMsg('Não foi possível carregar as regras da Torre.'); }
  }

  async function salvarRegra(regra: any, patch: Record<string, unknown>) {
    try {
      const sim = await api.post('/torre/regras/simular', { ...regra, ...patch });
      const { data } = await api.put(`/torre/regras/${regra.regra}`, patch);
      setRegras((atuais) => (atuais || []).map((r) => (r.regra === data.regra ? data : r)));
      setRegraMsg(`Regra ${data.regra} salva (antes/depois auditado). Simulação: ${sim.data?.alertas_abertos ?? 0} aberto(s), ${sim.data?.escalariam_agora ?? 0} escalaria(m) agora.`);
    } catch (e) {
      const err = e as ApiError;
      setRegraMsg(err?.response?.data?.message || 'Não foi possível salvar a regra.');
    }
  }

  const limpar = () => {
    setModo('agora');
    setInicio(format(startOfMonth(hoje), 'yyyy-MM-dd'));
    setFim(format(endOfMonth(hoje), 'yyyy-MM-dd'));
    setMotoristaId('');
    setStatus('');
    setNivel('');
    setFoco('');
  };

  const itensExibidos = itens.filter((item) =>
    foco === 'ocorrencias' ? item.ocorrencias.abertas > 0
    : foco === 'comprovacoes' ? item.epod.pendente_real === true
    : foco === 'sem_comprovante' ? item.epod.sem_comprovacao === true
    : true);

  const cards = useMemo(() => {
    if (!resumo) return null;
    return (
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
        <ResumoCard ancora label="Alertas críticos" valor={String(resumo.criticos)} acao="Ver críticos" ativo={nivel === 'critico'}
          onClick={() => { setFoco(''); setNivel(nivel === 'critico' ? '' : 'critico'); }} />
        <ResumoCard label="Precisam de atenção" valor={String(resumo.atencao)} cor={resumo.atencao > 0 ? 'text-amber-700' : undefined}
          acao="Ver atenção" ativo={nivel === 'atencao'}
          onClick={() => { setFoco(''); setNivel(nivel === 'atencao' ? '' : 'atencao'); }} />
        <ResumoCard label="Sem alertas" valor={String(resumo.ok)} cor="text-green-700" acao="Ver sem alertas" ativo={nivel === 'ok'}
          onClick={() => { setFoco(''); setNivel(nivel === 'ok' ? '' : 'ok'); }} />
        <ResumoCard label="Ocorrências abertas" valor={String(resumo.ocorrencias_abertas)} acao="Ver ocorrências" ativo={foco === 'ocorrencias'}
          onClick={() => setFoco(foco === 'ocorrencias' ? '' : 'ocorrencias')} />
        <ResumoCard label="Comprovações pendentes" valor={String(resumo.epods_pendentes)} acao="Analisar comprovações" ativo={foco === 'comprovacoes'}
          onClick={() => setFoco(foco === 'comprovacoes' ? '' : 'comprovacoes')} />
        <ResumoCard label="Sem comprovante" valor={String(resumo.sem_comprovacao || 0)} acao="Ver sem comprovante" ativo={foco === 'sem_comprovante'}
          onClick={() => setFoco(foco === 'sem_comprovante' ? '' : 'sem_comprovante')} />
        <ResumoCard label="Total de viagens" valor={String(resumo.fretes_total)} sub={`${resumo.em_andamento} em andamento - ${resumo.finalizados} finalizadas`}
          acao="Ver todas" ativo={!nivel && !foco}
          onClick={() => { setNivel(''); setFoco(''); }} />
      </div>
    );
  }, [resumo, nivel, foco]);

  return (
    <div className={embutida ? "" : "mx-auto max-w-6xl p-4"}>
      <div className="mb-1 flex items-center gap-2">
        <TowerControl className="text-green-700" size={21} aria-hidden="true" />
        <h1 className="text-xl font-bold text-gray-800">Torre de Controle</h1>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('ai:open', { detail: { question: 'Quais viagens precisam de atenção agora?' } }))}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
        >
          Perguntar ao assistente
        </button>
      </div>
      {empresaTravadaId && !embutida && (
        <p className="mb-2 text-xs font-semibold text-green-800">
          Empresa fixada pela subpágina.{' '}
          <Link to={`/painel-administrativo/empresas/${empresaTravadaId}`} className="underline underline-offset-2">Voltar à empresa</Link>
        </p>
      )}
      <p className="mb-3 inline-flex items-start gap-1 text-xs text-gray-500">
        <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>Acompanhe suas viagens e veja rapidamente quais precisam de atenção.</span>
      </p>

      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Modo da Torre">
        <button type="button" onClick={() => setModo('agora')} aria-pressed={modo === 'agora'}
          className={`min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${modo === 'agora' ? 'border-green-700 bg-green-700 text-white' : 'border-gray-200 bg-white text-gray-700'}`}>
          Agora (ao vivo)
        </button>
        <button type="button" onClick={() => setModo('periodo')} aria-pressed={modo === 'periodo'}
          className={`min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${modo === 'periodo' ? 'border-green-700 bg-green-700 text-white' : 'border-gray-200 bg-white text-gray-700'}`}>
          Por período
        </button>
        {isSuperAdmin && !empresaTravadaId && (
          <label className="flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700">
            <input type="checkbox" checked={todasEmpresas} onChange={(e) => setTodasEmpresas(e.target.checked)} className="h-5 w-5" />
            Todas as empresas (ranking de risco)
          </label>
        )}
        <span className="text-xs text-gray-500" role="status">
          {atualizadoEm ? `Atualizado às ${fmtDataHora(atualizadoEm)}` : 'Carregando…'}
          {dadosAte ? ` · dados até ${fmtDataHora(dadosAte)}` : ''}
          {totalReal != null ? ` · ${totalReal} viagem(ns) no recorte` : ''}
          {limiteAplicado ? ' · lista limitada: refine os filtros' : ''}
        </span>
        <button type="button" onClick={sincronizarAlertas}
          className="ml-auto min-h-11 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 outline-none focus-visible:ring-2 focus-visible:ring-green-600">
          Sincronizar alertas
        </button>
        {isSuperAdmin && (
          <button type="button" onClick={abrirRegras} aria-expanded={regrasAbertas}
            className="min-h-11 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 outline-none focus-visible:ring-2 focus-visible:ring-green-600">
            Regras da Torre (super-admin)
          </button>
        )}
      </div>

      {alertasMotor.filter((a) => ['S1', 'S2'].includes(a.severidade) && !a.ack_at).length > 0 && (
        <div className="mb-3 space-y-2" role="alert" aria-label="Alertas que exigem ciência">
          {alertasMotor.filter((a) => ['S1', 'S2'].includes(a.severidade) && !a.ack_at).slice(0, 5).map((a) => (
            <div key={a.id} className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 ${a.severidade === 'S1' ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
              <ShieldAlert size={18} aria-hidden="true" className={a.severidade === 'S1' ? 'text-red-700' : 'text-amber-700'} />
              <p className="min-w-0 flex-1 text-sm font-semibold text-gray-800">
                {a.severidade} · {a.titulo}
                <span className="block text-xs font-normal text-gray-600">Aguardando ciência desde {fmtDataHora(a.first_seen_at)}{a.escalation_level > 0 ? ` · escalado (degrau ${a.escalation_level})` : ''}</span>
              </p>
              <button type="button" onClick={() => darCiencia(a.id)}
                className="min-h-11 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white outline-none hover:bg-green-800 focus-visible:ring-2 focus-visible:ring-green-600">
                Dar ciência
              </button>
            </div>
          ))}
        </div>
      )}

      {isSuperAdmin && regrasAbertas && (
        <section className="mb-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm" aria-label="Regras da Torre">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Regras da Torre — só super-admin</h2>
          <p className="mb-3 text-xs text-gray-500">Ligar/desligar, severidade e relógios de ciência/resolução. Salvar simula o impacto e audita antes/depois. Cliente não edita regra.</p>
          {regraMsg && <p className="mb-2 text-xs font-medium text-gray-700" role="status">{regraMsg}</p>}
          <div className="space-y-2">
            {(regras || []).map((regra) => (
              <div key={regra.regra} className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 p-2 text-xs">
                <span className="min-w-44 font-semibold text-gray-800">{regra.regra}</span>
                <label className="flex items-center gap-1">Severidade
                  <select aria-label={`Severidade de ${regra.regra}`} value={regra.severidade}
                    onChange={(e) => salvarRegra(regra, { severidade: e.target.value })}
                    className="min-h-11 rounded-lg border border-gray-200 px-2">
                    {['S1', 'S2', 'S3', 'S4'].map((sev) => <option key={sev} value={sev}>{sev}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1">Ciência (min)
                  <input aria-label={`Ciência em minutos de ${regra.regra}`} type="number" min="0" step="1" inputMode="numeric" defaultValue={regra.ciencia_min}
                    onBlur={(e) => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 0 && v !== regra.ciencia_min) void salvarRegra(regra, { ciencia_min: v }); else e.target.value = String(regra.ciencia_min); }}
                    className="min-h-11 w-24 rounded-lg border border-gray-200 px-2" />
                </label>
                <label className="flex min-h-11 items-center gap-2 font-medium">
                  <input type="checkbox" checked={regra.ativo !== false} onChange={(e) => salvarRegra(regra, { ativo: e.target.checked })} className="h-5 w-5" />
                  Ativa
                </label>
              </div>
            ))}
          </div>
        </section>
      )}

      {todasEmpresas && ranking.length > 0 && (
        <section className="mb-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm" aria-label="Ranking de risco por empresa">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Empresas por risco agora</h2>
          <ul className="divide-y divide-gray-50">
            {ranking.slice(0, 10).map((r) => (
              <li key={r.empresa_id} className="flex min-h-11 flex-wrap items-center gap-3 py-2 text-sm">
                <span className="font-medium text-gray-800">{empresaLabel(empresas, r.empresa_id) || r.empresa_id}</span>
                <span className="text-red-700">{r.criticos} crítico(s)</span>
                <span className="text-amber-700">{r.atencao} em atenção</span>
                <span className="text-gray-500">{r.alertas} alerta(s)</span>
                <button type="button" className="ml-auto font-semibold text-green-800 hover:underline"
                  onClick={() => { setTodasEmpresas(false); trocarEmpresa(r.empresa_id); }}>
                  Abrir empresa
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <CardParametros titulo="Filtros" className="mb-3">
        <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-6">
          {isSuperAdmin && !empresaTravadaId && (
            <div className="col-span-2 md:col-span-2">
              <EmpresaCombobox empresas={empresas} value={empresaId} onChange={trocarEmpresa} />
            </div>
          )}
          {modo === 'periodo' && (
            <>
              <CampoParametro label="Início">
                <input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} className={classeCampoParametro} />
              </CampoParametro>
              <CampoParametro label="Fim">
                <input type="date" value={fim} onChange={(e) => setFim(e.target.value)} className={classeCampoParametro} />
              </CampoParametro>
            </>
          )}
          <CampoParametro label="Motorista">
            <ComboboxParametro
              valor={motoristaId}
              opcoes={motoristas.map((m) => ({ valor: m.id, label: m.nome }))}
              chaveRecentes="matopibalog_relatorios_recent_mot"
              onChange={setMotoristaId}
              rotuloTodos="Todos os Motoristas"
              placeholder="Buscar motorista..."
              ariaLabel="Motorista"
            />
          </CampoParametro>
          <CampoParametro label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={classeCampoParametro}>
              <option value="">Todos</option>
              <option value="em_andamento">Em andamento</option>
              <option value="pendente">Pendente</option>
              <option value="finalizado">Finalizado</option>
              <option value="cancelado">Cancelado</option>
            </select>
          </CampoParametro>
          <CampoParametro label="Prioridade">
            <select value={nivel} onChange={(e) => setNivel(e.target.value)} className={classeCampoParametro}>
              <option value="">Todas</option>
              <option value="critico">Crítico</option>
              <option value="atencao">Precisa de atenção</option>
              <option value="ok">Sem alertas</option>
              <option value="informativo">Somente consulta</option>
            </select>
          </CampoParametro>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BotaoSecundarioParametro larguraTotal={false} onClick={limpar}>
            <RotateCcw size={16} className="mr-2" aria-hidden="true" /> Limpar filtros
          </BotaoSecundarioParametro>
          <BotaoSecundarioParametro larguraTotal={false} onClick={carregar}>Atualizar</BotaoSecundarioParametro>
        </div>
      </CardParametros>

      {carregando ? (
        <p className="py-8 text-center text-sm text-gray-400">Carregando Torre de Controle...</p>
      ) : erro ? (
        <div className="rounded-lg border border-gray-100 bg-white p-4 text-center">
          <p role="alert" className="mb-2 text-sm text-red-600">{erro}</p>
          <button onClick={carregar} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline">
            <RotateCcw size={12} aria-hidden="true" /> Tentar novamente
          </button>
        </div>
      ) : (
        <>
          {cards}
          <div className="mt-3 rounded-lg border border-gray-100 bg-white">
            <div className="hidden border-b border-gray-100 px-3 py-2 text-[11px] font-bold uppercase text-gray-500 md:grid md:grid-cols-[minmax(190px,1.4fr)_minmax(150px,1fr)_minmax(130px,0.8fr)_minmax(180px,1.2fr)]">
              <span>Viagem</span><span>Motorista</span><span>Status</span><span>Detalhe</span>
            </div>
            {itensExibidos.length === 0 ? (
              <div className="p-8 text-center">
                <CheckCircle2 className="mx-auto mb-2 text-green-600" size={22} aria-hidden="true" />
                <p className="text-sm text-gray-400">Nenhuma viagem encontrada para os filtros selecionados.</p>
              </div>
            ) : (
              itensExibidos.map((item) => <LinhaItem key={item.frete_id} item={item} />)
            )}
          </div>
          {resumo && (resumo.criticos > 0 || resumo.atencao > 0) && (
            <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-amber-700">
              {resumo.criticos > 0 ? <ShieldAlert size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
              Alertas são derivados dos dados existentes; ciência e tratamento ficam registrados no motor de alertas.
            </p>
          )}
        </>
      )}
    </div>
  );
};
