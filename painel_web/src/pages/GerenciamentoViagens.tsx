import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { Plus, X, Truck, MapPin, Calendar, DollarSign, Gauge, Trash2, Edit, Check, AlertTriangle, ChevronLeft, ChevronDown, ChevronRight, Fuel, FileText, TrendingUp, Save, Unlock, Lock, Camera, Upload, RefreshCw, Ban, Download, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { useLancamentosRealtime } from '../hooks/useLancamentosRealtime';
import { usePermissions } from '../hooks/usePermissions';
import { useAuth } from '../contexts/AuthContext';
import { format } from 'date-fns';
import { formatCurrency } from '../utils';
import api, { newClientRequestId } from '../api';
import { gerarPdfEnvelopeDigital } from '../utils/formalEnvelopePdf';
import { gerarPdfFechamentoFrete } from '../utils/freightClosurePdf';
import { mensagemErro } from '../utils/mensagemErro';
import { erroSanidadePorTonelada, erroSanidadeTonKm, erroSanidadeValorFixo, TONELADAS_MAX } from '../utils/limitesFrete';
import { freteTonKmIncompativelAtual, montarRecuperacaoInlineFrete, obterErroLimiteFrete, type InlineFreteRecovery } from '../utils/freteOperationalLimit';
import {
  limparRequestIdFreteFinancialCorrection,
  obterRequestIdFreteFinancialCorrection,
  type FreteFinancialCorrectionRequestState,
} from '../utils/freteFinancialCorrectionRequest';
import {
  completeFreightCreationRequest,
  getFreightCreationRequest,
  markFreightCreationAmbiguous,
  markFreightCreationCreated,
  type FreightCreationRequestState,
} from '../utils/freightCreationRequest';
import { PlanoBloqueadoCard } from '../components/PlanoBloqueadoCard';
import { ResumoCard } from '../components/ResumoCard';
import { EVENTO_NOTIFICACOES_NOVAS } from '../components/NotificacoesDropdown';
import { FreteEpodOcorrencias } from '../components/FreteEpodOcorrencias';
import { FreteLocalizacao } from '../components/FreteLocalizacao';
import { MapaVivoEstradas } from '../components/MapaVivoEstradas';
import { ArquivoPreviewModal, type ArquivoPreview } from '../components/ArquivoPreviewModal';
import { CampoBusca } from '../components/CampoBusca';
import { CampoLocalAutocomplete } from '../components/CampoLocalAutocomplete';
import { CampoValorReais } from '../components/CampoValorReais';
import { IndicadorEtapasNovoFrete, PosCriacaoFrete } from '../components/NovoFretePassos';
import { RotaInteligente } from './RotaInteligente';
import { correspondeBusca } from '../utils/busca';
import { exibicaoKmFrete, seloPesoFrete } from '../utils/freteKmPeso';

const gvFmt = (d: any, fmt: string) => {
  if (!d) return '-';
  try { const dt = new Date(d); if (isNaN(dt.getTime())) return '-'; return format(dt, fmt); } catch { return '-'; }
};

// Detecta o 403 de plano bloqueado / trial expirado (middleware verificarPlano) e
// extrai a mensagem amigável do backend. Token expirado (error: 'Token inválido ou
// expirado.') NÃO entra aqui — esse fluxo é do api.ts (PR #219, dispara logout).
const extrairMensagemPlano = (err: any): string | null => {
  const resp = err?.response;
  if (resp?.status !== 403) return null;
  const data = resp.data;
  if (data?.error === 'Token inválido ou expirado.') return null;
  return typeof data?.message === 'string' ? data.message : null;
};

type TipoDocumentoFrete = 'cte' | 'mdfe' | 'nfe' | 'outro';
type DocumentoFretePendente = {
  id: string;
  tipo: TipoDocumentoFrete;
  file: File;
};

const STATUS_CORRECAO_FINANCEIRA = new Set(['ativo', 'pendente']);
const STATUS_FINANCEIRO_READONLY = new Set(['finalizado', 'cancelado']);

const numeroOuNull = (valor: unknown): number | null => {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
};

const numeroIgual = (a: unknown, b: unknown): boolean => {
  const nA = numeroOuNull(a);
  const nB = numeroOuNull(b);
  return nA === nB;
};

export const GerenciamentoViagens: React.FC = () => {
  const { can, canAny } = usePermissions();
  const podeFiscalNovoFrete = canAny('finance.tax.view', 'finance.operational.view');
  // Novo Frete em telas de passos: etapa atual do assistente e id do frete já
  // criado (tela final de chamar/fiscal). Edição segue em formulário único.
  const [etapaNovoFrete, setEtapaNovoFrete] = useState(0);
  const [freteCriadoId, setFreteCriadoId] = useState<string | null>(null);
  // Sem motorista definido: a revisão vai direto à chamada final (um ou lote
  // aceita); o frete canônico nasce no aceite, sem duplicar registro aguardando.
  const [chamadaSemMotorista, setChamadaSemMotorista] = useState(false);
  const [erroNovoFrete, setErroNovoFrete] = useState('');
  const [chamadaFinalFeita, setChamadaFinalFeita] = useState(false);
  const { user } = useAuth();
  const canCreateFreight = can('freight.create');
  const [fretes, setFretes] = useState<any[]>([]);
  const [motoristas, setMotoristas] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  // Estado terminal de erro/vazio do detalhe do motorista. Evita que a tela fique
  // presa em "Carregando dados do motorista..." quando o carregamento falha (ex.: 403
  // por sessão expirada, 500) ou quando o motorista não vem em /admin/motoristas
  // (fora do escopo do usuário / removido). Sem isso o spinner ficava infinito.
  const [erroCarregamento, setErroCarregamento] = useState(false);
  // Mensagem de plano bloqueado / trial expirado (403 do verificarPlano). Quando
  // definida, a tela mostra o card de regularização no lugar da lista/detalhe —
  // evita "Nenhum frete encontrado" quando a causa real é o bloqueio comercial.
  const [planoBloqueadoMsg, setPlanoBloqueadoMsg] = useState<string | null>(null);
  const navigate = useNavigate();
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('todos');
  // A URL (?motorista=<id>) é a fonte de verdade do motorista em foco; filterMot é sincronizado a partir dela.
  const [searchParams, setSearchParams] = useSearchParams();
  const motoristaQuery = searchParams.get('motorista');
  const freteQuery = searchParams.get('frete');
  const freteQueryIds = useMemo(() => {
    if (!freteQuery) return [];
    return freteQuery.split(',').map(s => s.trim()).filter(Boolean);
  }, [freteQuery]);
  const painelQuery = searchParams.get('painel');
  // ?novoFrete=1 (vindo do botão "Adicionar Frete" do Dashboard) abre o modal "Novo Frete".
  const novoFreteQuery = searchParams.get('novoFrete');
  const [filterMot, setFilterMot] = useState(() => motoristaQuery || 'todos');

  // Troca de motorista (dropdown / clique na lista / "Voltar para Lista"): mantém URL e filterMot juntos.
  const selecionarMotorista = (value: string) => {
    setFilterMot(value);
    if (value === 'todos') setSearchParams({}, { replace: true });
    else setSearchParams({ motorista: value }, { replace: true });
  };

  const [showModal, setShowModal] = useState(false);
  const [editingFrete, setEditingFrete] = useState<any | null>(null);
  const [detalheFrete, setDetalheFrete] = useState<any | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showFinalizarModal, setShowFinalizarModal] = useState(false);
  const [freteFinalizacao, setFreteFinalizacao] = useState<any | null>(null);
  const [kmFinalizacao, setKmFinalizacao] = useState('');
  const [fotoFinalizacao, setFotoFinalizacao] = useState<File | null>(null);
  const [fotoFinalizacaoPreview, setFotoFinalizacaoPreview] = useState<string | null>(null);
  const [finalizandoFrete, setFinalizandoFrete] = useState(false);
  // Fretes ativos/pendentes (2+) oferecidos no modal de seleção ao finalizar.
  // Vazio = modal fechado. Substitui o antigo window.prompt numerado.
  const [fretesParaFinalizar, setFretesParaFinalizar] = useState<any[]>([]);
  // Recuperação: frete criado mas cuja foto inicial NÃO subiu. Em vez de um alerta
  // sem saída, guardamos o frete + o arquivo + o motivo para oferecer reenvio direto
  // ou abrir o frete pendente. null = modal de recuperação fechado.
  const [freteFotoPendente, setFreteFotoPendente] = useState<{ frete: any; foto: File | null; motivo: string | null } | null>(null);
  const [reenviandoFotoInicial, setReenviandoFotoInicial] = useState(false);
  // Accordion da visualização por frete (detalhe do motorista).
  const [fretesExpandidos, setFretesExpandidos] = useState<Set<string>>(new Set());
  const [semFreteExpandido, setSemFreteExpandido] = useState(false);
  // Documentos fiscais do frete (bucket privado): carregados sob demanda ao
  // expandir o frete. Painel apenas lista/baixa (não anexa) — bucket privado,
  // download via signed URL de TTL curto.
  const [docsPorFrete, setDocsPorFrete] = useState<Record<string, any[]>>({});
  const [docsCarregando, setDocsCarregando] = useState<Set<string>>(new Set());
  const [envelopesPorFrete, setEnvelopesPorFrete] = useState<Record<string, any>>({});
  const [envelopesCarregando, setEnvelopesCarregando] = useState<Set<string>>(new Set());
  const envelopesCarregandoRef = useRef<Set<string>>(new Set());
  const freteScrolledRef = useRef<string | null>(null);
  const accordionInitKeyRef = useRef<string | null>(null);
  const [relatorioFechamentoCarregando, setRelatorioFechamentoCarregando] = useState<Set<string>>(new Set());

  const [modalAvisoEnvelope, setModalAvisoEnvelope] = useState<{
    aberto: boolean;
    freteId: string;
    status: string;
    origem?: string;
    destino?: string;
  } | null>(null);
  const [modalErroReporting, setModalErroReporting] = useState<{
    aberto: boolean;
    titulo: string;
    mensagem: string;
  } | null>(null);
  const [arquivoPreview, setArquivoPreview] = useState<ArquivoPreview | null>(null);
  const [tipoDocumentoNovoFrete, setTipoDocumentoNovoFrete] = useState<TipoDocumentoFrete>('cte');
  const [documentosNovoFrete, setDocumentosNovoFrete] = useState<DocumentoFretePendente[]>([]);
  const documentoNovoFreteInputRef = useRef<HTMLInputElement | null>(null);
  // Combobox digitável de motorista no modal de frete (paridade de UX com o Dashboard).
  const [buscaMotorista, setBuscaMotorista] = useState('');
  const [motoristaAberto, setMotoristaAberto] = useState(false);
  // Limpa busca/dropdown do combobox ao abrir/fechar o modal de frete.
  useEffect(() => { setBuscaMotorista(''); setMotoristaAberto(false); }, [showModal]);

  const [fotoInicial, setFotoInicial] = useState<File | null>(null);
  const [fotoInicialPreview, setFotoInicialPreview] = useState<string | null>(null);

  useEffect(() => () => {
    if (fotoInicialPreview) URL.revokeObjectURL(fotoInicialPreview);
  }, [fotoInicialPreview]);
  useEffect(() => () => {
    if (fotoFinalizacaoPreview) URL.revokeObjectURL(fotoFinalizacaoPreview);
  }, [fotoFinalizacaoPreview]);

  const selecionarFotoInicial = (file: File | null) => {
    setFotoInicial(file);
    setFotoInicialPreview(file ? URL.createObjectURL(file) : null);
  };
  const selecionarFotoFinal = (file: File | null) => {
    setFotoFinalizacao(file);
    setFotoFinalizacaoPreview(file ? URL.createObjectURL(file) : null);
  };

  const enviarFotoOdometro = async (freteId: string, tipo: 'inicial' | 'final', file: File) => {
    const form = new FormData();
    form.append('foto', file);
    return api.post(`/fretes/${freteId}/odometro/${tipo}`, form, { timeout: 120000 }); // upload (ate ~10MB/conexao lenta): 120s, override do default de 30s
  };

  const enviarDocumentoFrete = async (freteId: string, doc: DocumentoFretePendente) => {
    const form = new FormData();
    form.append('tipo', doc.tipo);
    form.append('client_request_id', doc.id);
    form.append('document_contract_version', '2');
    if (doc.tipo === 'outro') form.append('nome_documento', doc.file.name);
    form.append('documento', doc.file);
    return api.post(`/fretes/${freteId}/documentos`, form, { timeout: 120000 }); // upload (ate ~10MB/conexao lenta): 120s, override do default de 30s
  };

  const carregarEnvelopeFrete = useCallback(async (freteId: string) => {
    if (envelopesCarregandoRef.current.has(freteId)) return null;
    envelopesCarregandoRef.current.add(freteId);
    setEnvelopesCarregando(prev => new Set(prev).add(freteId));
    try {
      const { data } = await api.get(`/fretes/${freteId}/envelope-digital`);
      setEnvelopesPorFrete(prev => ({ ...prev, [freteId]: data }));
      return data;
    } catch {
      return null;
    } finally {
      envelopesCarregandoRef.current.delete(freteId);
      setEnvelopesCarregando(prev => {
        const next = new Set(prev);
        next.delete(freteId);
        return next;
      });
    }
  }, []);

  const baixarPdfEnvelope = async (freteId: string) => {
    try {
      const resposta = envelopesPorFrete[freteId] || await carregarEnvelopeFrete(freteId);
      if (!resposta?.envelope || resposta?.status !== 'FORMAL_ENVELOPE_SEALED') {
        const freteItem = fretes.find((fr: any) => fr.id === freteId);
        setModalAvisoEnvelope({
          aberto: true,
          freteId,
          status: resposta?.status || (freteItem?.status === 'finalizado' ? 'LEGACY_NO_FORMAL_ENVELOPE' : 'NO_FORMAL_ENVELOPE_YET'),
          origem: freteItem?.origem,
          destino: freteItem?.destino,
        });
        return;
      }

      await gerarPdfEnvelopeDigital(resposta, { geradoPor: user?.nome || user?.email || null, isSuperAdmin: user?.is_super_admin === true, empresaNome: user?.empresa_nome || null });
    } catch (err: any) {
      console.error('Erro ao gerar PDF do envelope digital:', err);
      setModalErroReporting({
        aberto: true,
        titulo: 'Erro no Envelope Digital',
        mensagem: 'Não foi possível gerar o PDF do envelope digital. Tente novamente mais tarde.',
      });
    }
  };

  const baixarPdfFechamento = async (freteId: string) => {
    if (relatorioFechamentoCarregando.has(freteId)) return;
    setRelatorioFechamentoCarregando(prev => new Set(prev).add(freteId));
    try {
      const { data } = await api.get(`/fretes/${freteId}/relatorio-fechamento`);
      await gerarPdfFechamentoFrete(data, { geradoPor: user?.nome || user?.email || null, isSuperAdmin: user?.is_super_admin === true, empresaNome: user?.empresa_nome || null });
    } catch (err: any) {
      console.error('Erro ao gerar relatório de fechamento:', err);
      setModalErroReporting({
        aberto: true,
        titulo: 'Erro no Relatório de Fechamento',
        mensagem: 'Não foi possível gerar o relatório de fechamento deste frete.',
      });
    } finally {
      setRelatorioFechamentoCarregando(prev => {
        const next = new Set(prev);
        next.delete(freteId);
        return next;
      });
    }
  };

  const [formData, setFormData] = useState({
    motorista_id: '',
    cliente_contratante: '',
    observacao_lancamento: '',
    carga_descricao: '',
    equipamento: '',
    origem: '',
    destino: '',
    modalidade_calculo: 'valor_fixo',
    valor_frete: '',
    toneladas: '',
    valor_tonelada_km: '',
    valor_tonelada: '',
    km_inicial: '',
    km_final: '',
    quem_recebeu: 'proprietario',
    status: 'ativo',
    data: format(new Date(), 'yyyy-MM-dd')
  });
  const [correcaoFinanceiraReason, setCorrecaoFinanceiraReason] = useState('');
  const [rotaEstimativa, setRotaEstimativa] = useState<any>(null);
  const correcaoFinanceiraRequestRef = useRef<FreteFinancialCorrectionRequestState | null>(null);
  const freightCreationRequestRef = useRef<FreightCreationRequestState | null>(null);

  const [despesas, setDespesas] = useState<any[]>([]);
  const [abastecimentos, setAbastecimentos] = useState<any[]>([]);
  const [vales, setVales] = useState<any[]>([]);
  const [editingItem, setEditingItem] = useState<{ id: string, type: string, data: any } | null>(null);
  const [inlineRecovery, setInlineRecovery] = useState<InlineFreteRecovery | null>(null);
  const [showAddModal, setShowAddModal] = useState<'despesa' | 'abastecimento' | 'vale' | 'manutencao' | null>(null);
  const [newItemData, setNewItemData] = useState<any>({});

  const loadData = async () => {
    try {
      setLoading(true);
      setErroCarregamento(false);
      setPlanoBloqueadoMsg(null);
      const [resFretes, resMots] = await Promise.all([
        api.get('/fretes'),
        api.get('/admin/motoristas')
      ]);
      const fretesData = resFretes.data || [];
      const motsData = resMots.data || [];
      setFretes(fretesData);
      setMotoristas(motsData.map((m: any) => ({
        uid: m.id,
        nome: m.usuarios?.nome || m.nome,
        placa: m.placa_veiculo || m.placa,
        comissao: m.paga_comissao === false ? 0 : (m.percentual_comissao ?? m.comissao ?? m.percentualComissao),
        pagaComissao: m.paga_comissao,
        status: m.usuarios?.status || m.status,
        empresaTipo: m.empresa_tipo || m.empresaTipo
      })));
    } catch (err) {
      if (import.meta.env.DEV) console.error('[Fretes] carregar falhou');
      const msgPlano = extrairMensagemPlano(err);
      if (msgPlano) setPlanoBloqueadoMsg(msgPlano);
      else setErroCarregamento(true);
    } finally {
      setLoading(false);
    }
  };

  const loadMotoristaData = async (motId: string) => {
    try {
      setErroCarregamento(false);
      setPlanoBloqueadoMsg(null);
      const [resF, resD, resA, resV] = await Promise.all([
        api.get('/fretes?motorista_id=' + motId),
        api.get('/despesas?motorista_id=' + motId),
        api.get('/abastecimentos?motorista_id=' + motId),
        api.get('/vales?motorista_id=' + motId)
      ]);
      const fretesData = (resF.data || []).filter((f: any) => f.status !== 'finalizado' || freteQueryIds.includes(f.id));
      const despesasData = (resD.data || []).filter((d: any) => d.status !== 'finalizado');
      const abastData = (resA.data || []).filter((a: any) => a.status !== 'finalizado');
      const valesData = (resV.data || []).filter((v: any) => v.status !== 'finalizado');
      setFretes(fretesData.map((f: any) => ({
        id: f.id, motorista_id: f.motorista_id, motoristaUid: f.motorista_id,
        motoristas: f.motoristas,
        origem: f.origem, destino: f.destino,
        valor_frete: f.valor_frete, valorFrete: f.valor_frete,
        km_inicial: f.km_inicial, km_final: f.km_final,
        kmInicial: f.km_inicial, kmFinal: f.km_final,
        modalidade_calculo: f.modalidade_calculo || 'valor_fixo',
        toneladas: f.toneladas, valor_tonelada_km: f.valor_tonelada_km, valor_tonelada: f.valor_tonelada,
        // Estimativa da Mesa: sem preservar, a coluna KM perde o
        // fallback "≈ X km (estimativa)" na visão por motorista.
        rota_estimativa: f.rota_estimativa || null,
        data: f.data, criadoEm: f.data,
        // Paths de odômetro: sem eles o pré-check de finalização (foto final
        // obrigatória no novo fluxo) fica sempre desligado. Preserva ambos.
        foto_odometro_inicial_path: f.foto_odometro_inicial_path || null,
        foto_odometro_final_path: f.foto_odometro_final_path || null,
        status: f.status, placa: f.placa
      })));
      setDespesas(despesasData.filter((d: any) => d.status !== 'finalizado').map((d: any) => ({
        id: d.id, motoristaUid: d.motorista_id, descricao: d.descricao, fotoUrl: d.foto_url,
        obsResolucao: d.obs_resolucao, version: d.version,
        motivoCancelamento: d.motivo_cancelamento, canceladoEm: d.cancelado_em,
        valor: d.valor, quemPagou: d.quem_pagou, status: d.status, data: d.data, frete_id: d.frete_id,
        tipo: d.tipo === 'manutencao' ? 'manutencao' : 'despesa'  // preserva sub-tipo (consistente com Dashboard)
      })));
      setAbastecimentos(abastData.filter((a: any) => a.status !== 'finalizado').map((a: any) => ({
        id: a.id, motoristaUid: a.motorista_id, posto: a.posto, litros: a.litros, fotoUrl: a.foto_url,
        obsResolucao: a.obs_resolucao, version: a.version,
        // Onda 1 (paridade painel↔app): todos os campos ricos que o app coleta.
        arlaLitros: a.arla_litros, arlaValor: a.arla_valor, odometro: a.odometro,
        observacao: a.observacao, motivoCancelamento: a.motivo_cancelamento, canceladoEm: a.cancelado_em,
        valorTotal: a.valor_total, quemPagou: a.quem_pagou, status: a.status,
        data: a.data, frete_id: a.frete_id, tipo: 'abastecimento'
      })));
      setVales(valesData.filter((v: any) => v.status !== 'finalizado').map((v: any) => ({
        // Vale: descricao é o campo correto; posto é fallback p/ registros antigos.
        // fotoUrl mapeado só por consistência — Vale NÃO renderiza comprovante.
        id: v.id, motoristaUid: v.motorista_id, descricao: v.descricao || v.posto || '', fotoUrl: v.foto_url,
        obsResolucao: v.obs_resolucao, version: v.version,
        motivoCancelamento: v.motivo_cancelamento, canceladoEm: v.cancelado_em,
        valor: v.valor, quemPagou: v.quem_pagou, status: v.status, data: v.data, frete_id: v.frete_id, tipo: 'vale'
      })));
    } catch (err) {
      if (import.meta.env.DEV) console.error('[Fretes] carregar dados do motorista falhou');
      const msgPlano = extrairMensagemPlano(err);
      if (msgPlano) setPlanoBloqueadoMsg(msgPlano);
      else setErroCarregamento(true);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Reage à navegação do Dashboard / sidebar: ?motorista=<id> muda → atualiza o filtro
  // mesmo sem o componente desmontar. Sem query → volta a "todos".
  useEffect(() => {
    setFilterMot(motoristaQuery || 'todos');
  }, [motoristaQuery]);

  // Carrega os dados conforme o modo. CAUSA-RAIZ: loadMotoristaData() sobrescreve os arrays
  // globais (fretes/despesas/abastecimentos/vales) com os de UM motorista; ao voltar para
  // "Todos" é preciso recarregar loadData() para a lista geral não ficar contaminada.
  // O mount já chama loadData(); o guard evita um segundo fetch redundante no 1º render.
  const isFirstFilterRun = useRef(true);
  useEffect(() => {
    if (filterMot !== 'todos') {
      loadMotoristaData(filterMot);
    } else if (!isFirstFilterRun.current) {
      loadData();
    }
    isFirstFilterRun.current = false;
  }, [filterMot, freteQuery]);

  // Refresh automático ao chegar notificação nova (evento global do sino):
  // refaz o fetch conforme o modo atual (todos x motorista), sem recarregar a
  // página. Listener limpo no unmount / a cada troca de filtro.
  useEffect(() => {
    const handler = () => {
      if (filterMot !== 'todos') loadMotoristaData(filterMot);
      else loadData();
    };
    window.addEventListener(EVENTO_NOTIFICACOES_NOVAS, handler);
    return () => window.removeEventListener(EVENTO_NOTIFICACOES_NOVAS, handler);
  }, [filterMot]);

  // Realtime (Onda 1): o backend empurra eventos de lançamento por SSE; refazemos o
  // fetch canônico do modo atual (sem F5). Debounce leve evita rajada de refetch quando
  // vários eventos chegam juntos. Reconnect/visibility já disparam refetch dentro do hook.
  const realtimeRefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLancamentosRealtime(() => {
    if (realtimeRefetchTimer.current) clearTimeout(realtimeRefetchTimer.current);
    realtimeRefetchTimer.current = setTimeout(() => {
      if (filterMot !== 'todos') loadMotoristaData(filterMot);
      else loadData();
    }, 350);
  });

  const carregarDocumentosFrete = useCallback(async (freteId: string) => {
    setDocsCarregando(prev => new Set(prev).add(freteId));
    try {
      const res = await api.get('/fretes/' + freteId + '/documentos');
      setDocsPorFrete(prev => ({ ...prev, [freteId]: res.data || [] }));
    } catch {
      setDocsPorFrete(prev => ({ ...prev, [freteId]: [] }));
    } finally {
      setDocsCarregando(prev => { const n = new Set(prev); n.delete(freteId); return n; });
    }
  }, []);

  // Inicialização ONE-SHOT dos accordions para o contexto atual de navegação.
  // Ao entrar em um novo motorista / URL (?frete=), os fretes padrão (ativos, pendentes
  // e em foco na URL) abrem uma única vez. A partir desse momento, as decisões manuais
  // do usuário (fechar/abrir) são estritamente autoritativas e NUNCA serão sobrescritas
  // por refetch de dados, SSE, polling, carregamento de documentos/envelopes ou re-renderizações.
  useEffect(() => {
    if (filterMot === 'todos') {
      accordionInitKeyRef.current = null;
      return;
    }
    const navKey = `${filterMot}::${freteQueryIds.slice().sort().join(',')}`;
    if (fretes.length > 0 && accordionInitKeyRef.current !== navKey) {
      accordionInitKeyRef.current = navKey;
      const abertosPorPadrao = fretes
        .filter(f => f.status === 'ativo' || f.status === 'pendente' || freteQueryIds.includes(f.id))
        .map(f => f.id as string);
      freteQueryIds.forEach(id => {
        if (!abertosPorPadrao.includes(id)) abertosPorPadrao.push(id);
      });
      setFretesExpandidos(new Set(abertosPorPadrao));
      setSemFreteExpandido(false);

      // Pré-carregamento determinístico de documentos e envelopes dos fretes em foco
      freteQueryIds.forEach(id => {
        if (!(id in docsPorFrete)) void carregarDocumentosFrete(id);
        if (!(id in envelopesPorFrete)) void carregarEnvelopeFrete(id);
      });
    }
  }, [filterMot, fretes, freteQueryIds, docsPorFrete, envelopesPorFrete, carregarDocumentosFrete, carregarEnvelopeFrete]);

  // Rolagem visual ONE-SHOT para o primeiro frete em foco na URL.
  // Após a primeira rolagem bem-sucedida, o scroll pertence inteiramente ao usuário.
  // Nenhuma re-renderização, SSE, refetch ou carregamento subsequente forçará a tela de volta.
  useEffect(() => {
    const targetScrollId = freteQueryIds[0] || null;
    if (!targetScrollId) {
      freteScrolledRef.current = null;
      return;
    }

    if (freteScrolledRef.current === targetScrollId) {
      return;
    }

    const elem = document.getElementById(`frete-${targetScrollId}`);
    if (elem) {
      elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
      freteScrolledRef.current = targetScrollId;
    }
  }, [freteQueryIds, fretes]);


  // Preview interno via signed URL curta. O backend continua sendo a autoridade do
  // path privado; abrir fora/salvar ficam dentro do modal.
  const abrirDocumento = async (freteId: string, docId: string) => {
    try {
      const res = await api.get('/fretes/' + freteId + '/documentos/' + docId + '/url');
      const url = res.data?.url;
      if (url) {
        setArquivoPreview({
          url,
          nome: res.data?.nome_documento || res.data?.nome_arquivo || 'Documento',
          mime: res.data?.mime || null,
        });
      }
    } catch {
      /* link indisponível/expirado: usuário pode tentar novamente */
    }
  };

  const toggleFreteExpandido = (freteId: string) => {
    const jaAberto = fretesExpandidos.has(freteId);
    setFretesExpandidos(prev => {
      const next = new Set(prev);
      if (next.has(freteId)) next.delete(freteId);
      else next.add(freteId);
      return next;
    });
    if (!jaAberto) {
      // Ao expandir, recarrega os documentos sem usar cache: anexos feitos
      // pelo app aparecem ao reabrir o frete sem recarregar a página.
      void carregarDocumentosFrete(freteId);
      // Envelope mantém lazy-load na primeira expansão.
      if (!(freteId in envelopesPorFrete)) void carregarEnvelopeFrete(freteId);
    }
  };

  const rotuloTipoDoc = (t: string): string =>
    ({ cte: 'CT-e', mdfe: 'MDF-e', nfe: 'NF-e' } as Record<string, string>)[t] || 'Outro';

  const adicionarDocumentoNovoFrete = (file: File | null) => {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      alert('O documento deve ter no máximo 15 MB.');
      return;
    }
    const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${file.name}`;
    setDocumentosNovoFrete(prev => [...prev, { id, tipo: tipoDocumentoNovoFrete, file }]);
    if (documentoNovoFreteInputRef.current) documentoNovoFreteInputRef.current.value = '';
  };

  const removerDocumentoNovoFrete = (id: string) => {
    setDocumentosNovoFrete(prev => prev.filter(doc => doc.id !== id));
  };

  const renderDocumentosFrete = (freteId: string) => {
    const docs = docsPorFrete[freteId];
    const carregando = docsCarregando.has(freteId);
    return (
      <div className="border-t border-gray-100 pt-2 mt-1">
        <div className="flex items-center justify-between mb-1">
          <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">Documentos</p>
          <button
            type="button"
            onClick={() => carregarDocumentosFrete(freteId)}
            disabled={carregando}
            title="Atualizar documentos"
            className="flex items-center gap-1 text-[11px] font-semibold text-gray-400 hover:text-gray-600 disabled:opacity-40"
          >
            <RefreshCw size={12} className={carregando ? 'animate-spin' : ''} />
            Atualizar
          </button>
        </div>
        {carregando ? (
          <p className="text-xs text-gray-400">Carregando documentos…</p>
        ) : !docs || docs.length === 0 ? (
          <p className="text-xs text-gray-400">Nenhum documento anexado.</p>
        ) : (
          <ul className="space-y-1">
            {docs.map((d: any) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-xs bg-gray-50 rounded px-2 py-1">
                <span className="truncate text-gray-700">
                  <span className="font-semibold">{rotuloTipoDoc(d.tipo)}</span>
                  {d.nome_documento || d.nome_arquivo ? ' · ' + (d.nome_documento || d.nome_arquivo) : ''}
                </span>
                <button
                  onClick={() => abrirDocumento(freteId, d.id)}
                  className="text-blue-600 hover:underline font-semibold whitespace-nowrap"
                >
                  Ver
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  // Ordenação por data desc (mais recente → mais antigo). Data ausente/inválida → fim.
  const tsFrete = (f: any): number => {
    const t = new Date(f?.data ?? f?.criadoEm ?? 0).getTime();
    return Number.isNaN(t) ? 0 : t;
  };

  const openNewModal = (motId?: string) => {
    if (!canCreateFreight) return;
    setEditingFrete(null);
    setEtapaNovoFrete(0);
    setFreteCriadoId(null);
    setChamadaSemMotorista(false);
    setChamadaFinalFeita(false);
    setErroNovoFrete('');
    setCorrecaoFinanceiraReason('');
    limparRequestIdFreteFinancialCorrection(correcaoFinanceiraRequestRef);
    selecionarFotoInicial(null);
    setDocumentosNovoFrete([]);
    setTipoDocumentoNovoFrete('cte');
    let estimativa: any = null;
    try { estimativa = JSON.parse(sessionStorage.getItem('matopiba:rota-estimativa') || 'null'); } catch { estimativa = null; }
    setRotaEstimativa(estimativa?.ok ? estimativa : null);
    setFormData({
      motorista_id: motId || '',
      cliente_contratante: '',
      observacao_lancamento: '',
      carga_descricao: '',
      equipamento: '',
      origem: estimativa?.origin || '',
      destino: estimativa?.destination || '',
      modalidade_calculo: 'valor_fixo',
      valor_frete: '',
      toneladas: '',
      valor_tonelada_km: '',
      valor_tonelada: '',
      km_inicial: '',
      km_final: '',
      quem_recebeu: 'proprietario',
      status: 'ativo',
      data: format(new Date(), 'yyyy-MM-dd')
    });
    setShowModal(true);
  };

  // Abre o modal "Novo Frete" automaticamente quando o Dashboard navega com ?novoFrete=1.
  // Após abrir, remove o parâmetro (replace) preservando ?motorista — assim não reabre em loop.
  useEffect(() => {
    if (novoFreteQuery === '1' && canCreateFreight) {
      openNewModal();
      const next = new URLSearchParams(searchParams);
      next.delete('novoFrete');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novoFreteQuery, canCreateFreight]);

  const openEditModal = (frete: any) => {
    setFreteCriadoId(null);
    setChamadaSemMotorista(false);
    setChamadaFinalFeita(false);
    setErroNovoFrete('');
    setEtapaNovoFrete(0);
    setEditingFrete(frete);
    setCorrecaoFinanceiraReason('');
    limparRequestIdFreteFinancialCorrection(correcaoFinanceiraRequestRef);
    setInlineRecovery(null);
    selecionarFotoInicial(null);
    setDocumentosNovoFrete([]);
    setTipoDocumentoNovoFrete('cte');
    setFormData({
      motorista_id: frete.motorista_id,
      cliente_contratante: frete.cliente_contratante || '',
      observacao_lancamento: frete.observacao_lancamento || '',
      carga_descricao: frete.carga_descricao || '',
      equipamento: frete.equipamento || '',
      origem: frete.origem,
      destino: frete.destino,
      modalidade_calculo: frete.modalidade_calculo || 'valor_fixo',
      valor_frete: frete.valor_frete != null ? String(frete.valor_frete) : '',
      toneladas: frete.toneladas != null ? String(frete.toneladas) : '',
      valor_tonelada_km: frete.valor_tonelada_km != null ? String(frete.valor_tonelada_km) : '',
      valor_tonelada: frete.valor_tonelada != null ? String(frete.valor_tonelada) : '',
      km_inicial: frete.km_inicial ? String(frete.km_inicial) : '',
      km_final: frete.km_final ? String(frete.km_final) : '',
      quem_recebeu: frete.quem_recebeu,
      status: frete.status,
      data: frete.data ? format(new Date(frete.data), 'yyyy-MM-dd') : ''
    });
    setShowModal(true);
    setDetalheFrete(null);
    api.get(`/fretes/${frete.id}`).then((r: any) => setDetalheFrete(r.data)).catch(() => {});
  };

  const montarCamposCorrecaoFinanceira = () => {
    if (!editingFrete) return {};
    const fields: any = {};
    const modalidadeAtual = editingFrete.modalidade_calculo || 'valor_fixo';
    if (formData.modalidade_calculo !== modalidadeAtual) fields.modalidade_calculo = formData.modalidade_calculo;

    for (const campo of ['km_inicial', 'km_final'] as const) {
      if (!numeroIgual(formData[campo], editingFrete[campo])) fields[campo] = numeroOuNull(formData[campo]);
    }

    if (formData.modalidade_calculo === 'tonelada_km' || formData.modalidade_calculo === 'por_tonelada') {
      const campos = formData.modalidade_calculo === 'por_tonelada'
        ? (['toneladas', 'valor_tonelada'] as const)
        : (['toneladas', 'valor_tonelada_km'] as const);
      for (const campo of campos) {
        if (!numeroIgual(formData[campo], editingFrete[campo])) fields[campo] = numeroOuNull(formData[campo]);
      }
    } else if (!numeroIgual(formData.valor_frete, editingFrete.valor_frete)) {
      fields.valor_frete = numeroOuNull(formData.valor_frete);
    }

    return fields;
  };

  const handleSave = async () => {
    let currentCreationIntent: FreightCreationRequestState | null = null;
    // Validação client-side dos obrigatórios (paridade com o modal do Dashboard). Bloqueia antes
    // de chamar o backend. Motorista só é exigido na CRIAÇÃO — na edição vem do frete e o campo é
    // oculto. KM, data, status e quem_recebeu seguem opcionais.
    // Motorista é OPCIONAL: sem ele, quem estiver disponível aceita na chamada final.
    if (!formData.origem || !formData.origem.trim()) { setErroNovoFrete('Informe a origem.'); setEtapaNovoFrete(0); return; }
    if (!formData.destino || !formData.destino.trim()) { setErroNovoFrete('Informe o destino.'); setEtapaNovoFrete(0); return; }
    // Foto e KM inicial são OPCIONAIS na criação pelo painel: o admin abre a viagem
    // e o frete nasce ATIVO (não enviamos odometro_obrigatorio). Só exigimos foto+KM
    // quando o admin está ATIVANDO um frete que JÁ está pendente (ex.: criado antes
    // desta regra, ou upload da foto que falhou) — aí a foto inicial é o que o backend
    // usa para ativar. O fluxo do app (motorista) não passa por aqui.
    const ativandoPendenteExistente = !!editingFrete
      && editingFrete.status === 'pendente'
      && !editingFrete.foto_odometro_inicial_path;
    if (ativandoPendenteExistente && Number(formData.km_inicial) <= 0) {
      alert('Informe o KM inicial para ativar este frete pendente.');
      return;
    }
    if (ativandoPendenteExistente && !fotoInicial) {
      alert('Envie a foto do odômetro inicial para ativar este frete pendente.');
      return;
    }
    if (fotoInicial && fotoInicial.size > 10 * 1024 * 1024) {
      alert('A foto do odômetro deve ter no máximo 10 MB.');
      return;
    }
    // Validação por modalidade:
    //  - tonelada/km: exige toneladas > 0 e valor por tonelada/km > 0. O valor do
    //    frete é CALCULADO no backend (na finalização, com o km_final) — não é digitado.
    //  - valor fixo: exige o valor do frete > 0 (comportamento histórico).
    const isTonKm = formData.modalidade_calculo === 'tonelada_km';
    const isPorTonelada = formData.modalidade_calculo === 'por_tonelada';
    if (isPorTonelada) {
      const ton = parseFloat(formData.toneladas);
      const vt = parseFloat(formData.valor_tonelada);
      if (!formData.toneladas || isNaN(ton) || ton <= 0) { setErroNovoFrete('Informe as toneladas (maior que zero).'); return; }
      if (!formData.valor_tonelada || isNaN(vt) || vt <= 0) { setErroNovoFrete('Informe o valor por tonelada (maior que zero).'); return; }
    } else if (isTonKm) {
      const ton = parseFloat(formData.toneladas);
      const vtk = parseFloat(formData.valor_tonelada_km);
      if (!formData.toneladas || isNaN(ton) || ton <= 0) { setErroNovoFrete('Informe as toneladas (maior que zero).'); return; }
      if (!formData.valor_tonelada_km || isNaN(vtk) || vtk <= 0) { setErroNovoFrete('Informe o valor por tonelada/km (maior que zero).'); return; }
    } else {
      const valorFrete = parseFloat(formData.valor_frete);
      if (!formData.valor_frete || isNaN(valorFrete) || valorFrete <= 0) { setErroNovoFrete('Informe um valor de frete válido.'); return; }
    }
    // Guardrail de sanidade (espelha o backend): mesma checagem do botão desabilitado,
    // aqui como rede de segurança caso o clique escape. Bloqueia antes de chamar a API.
    const erroSanidade = isPorTonelada
      ? erroSanidadePorTonelada({
          toneladas: formData.toneladas,
          valorTonelada: formData.valor_tonelada,
        })
      : isTonKm
      ? erroSanidadeTonKm({
          toneladas: formData.toneladas,
          valorToneladaKm: formData.valor_tonelada_km,
          kmInicial: formData.km_inicial,
          kmFinal: formData.km_final,
        })
      : erroSanidadeValorFixo(formData.valor_frete);
    if (erroSanidade) { setErroNovoFrete(erroSanidade); return; }
    if (!editingFrete && !formData.motorista_id) {
      // Sem motorista não há frete canônico ainda (banco exige motorista/placa):
      // vai à chamada final; um motorista aceita (simples) ou vários (lote) e
      // cada aceite materializa o seu frete. Documentos/fiscal após o aceite.
      setErroNovoFrete('');
      setChamadaSemMotorista(true);
      setEtapaNovoFrete(podeFiscalNovoFrete ? 4 : 3);
      return;
    }
    try {
      setIsSubmitting(true);
      const payload: any = {
         ...(formData.cliente_contratante?.trim() ? { cliente_contratante: formData.cliente_contratante.trim() } : {}),
        ...(formData.observacao_lancamento?.trim() ? { observacao_lancamento: formData.observacao_lancamento.trim() } : {}),
        origem: formData.origem,
        destino: formData.destino,
        modalidade_calculo: formData.modalidade_calculo,
        // PR-G2: KM é opcional — manda null quando vazio, 0 ou negativo (o backend trata null
        // como "não enviado"); evita coagir a 0 e reprovar na validação de número positivo.
        km_inicial: Number(formData.km_inicial) > 0 ? parseInt(formData.km_inicial) : null,
        km_final: Number(formData.km_final) > 0 ? parseInt(formData.km_final) : null,
        // Autônomo nunca recebe via 'proprietario': força 'motorista' (regra de produto). Vale na
        // criação E na edição. Vinculado usa o valor escolhido no select (default 'proprietario').
        quem_recebeu: isAutonomoNoModal ? 'motorista' : formData.quem_recebeu,
        status: formData.status,
        data: formData.data
      };
      if (isPorTonelada) {
        // valor_frete = toneladas × valor_tonelada, derivado no backend.
        payload.toneladas = parseFloat(formData.toneladas);
        payload.valor_tonelada = parseFloat(formData.valor_tonelada);
      } else if (isTonKm) {
        // valor_frete é derivado no backend; enviamos só os insumos.
        payload.toneladas = parseFloat(formData.toneladas);
        payload.valor_tonelada_km = parseFloat(formData.valor_tonelada_km);
      } else {
        payload.valor_frete = parseFloat(formData.valor_frete);
        if (Number(formData.toneladas) > 0) payload.toneladas = parseFloat(formData.toneladas);
      }

      let freteId: string;
      let freteResultante: any = editingFrete;
      if (editingFrete) {
        // Frete pendente sem foto não pode ser ativado por PATCH. Mantém pendente
        // até o endpoint de upload inicial gravar o path e ativá-lo atomicamente.
        if (editingFrete.status === 'pendente' && !editingFrete.foto_odometro_inicial_path) {
          payload.status = 'pendente';
        }
        const camposFinanceiros = montarCamposCorrecaoFinanceira();
        const temCorrecaoFinanceira = Object.keys(camposFinanceiros).length > 0;
        if (temCorrecaoFinanceira && !STATUS_CORRECAO_FINANCEIRA.has(editingFrete.status)) {
          alert('Fretes finalizados ou cancelados ficam somente leitura para correção financeira.');
          return;
        }
        if (temCorrecaoFinanceira && correcaoFinanceiraReason.trim().length < 8) {
          alert('Informe o motivo da correção financeira.');
          return;
        }

        const payloadOperacional: any = {};
        if ((formData.motorista_id || '') !== (editingFrete.motorista_id || '')) payloadOperacional.motorista_id = formData.motorista_id;
        if ((formData.origem || '') !== (editingFrete.origem || '')) payloadOperacional.origem = payload.origem;
        if ((formData.destino || '') !== (editingFrete.destino || '')) payloadOperacional.destino = payload.destino;
        if ((formData.cliente_contratante?.trim() || '') !== (editingFrete.cliente_contratante || '')) payloadOperacional.cliente_contratante = formData.cliente_contratante?.trim() || null;
        if ((payload.quem_recebeu || '') !== (editingFrete.quem_recebeu || '')) payloadOperacional.quem_recebeu = payload.quem_recebeu;
        if ((payload.status || '') !== (editingFrete.status || '')) payloadOperacional.status = payload.status;
        if ((payload.data || '') !== (editingFrete.data ? format(new Date(editingFrete.data), 'yyyy-MM-dd') : '')) payloadOperacional.data = payload.data;

        if (temCorrecaoFinanceira && Object.keys(payloadOperacional).length > 0) {
          alert('Salve a correção financeira separadamente das demais alterações do frete.');
          return;
        }

        if (temCorrecaoFinanceira) {
          const requestId = obterRequestIdFreteFinancialCorrection(
            correcaoFinanceiraRequestRef,
            {
              freteId: editingFrete.id,
              fields: camposFinanceiros,
              reason: correcaoFinanceiraReason,
            },
            newClientRequestId,
          );
          await api.post('/fretes/' + editingFrete.id + '/correcao-financeira', {
            fields: camposFinanceiros,
            reason: correcaoFinanceiraReason.trim(),
            request_id: requestId,
          });
          limparRequestIdFreteFinancialCorrection(correcaoFinanceiraRequestRef);
        } else if (Object.keys(payloadOperacional).length > 0) {
          await api.patch('/fretes/' + editingFrete.id, payloadOperacional);
        }
        freteId = editingFrete.id;
      } else {
        // Na CRIAÇÃO enviamos quem_recebeu (autônomo travado em 'motorista'; vinculado escolhe,
        // default 'proprietario'). O backend ainda força 'motorista' p/ autônomo (defense-in-depth).
        // status continua omitido: o backend o ignora na criação (insert não inclui o campo).
        // NÃO enviamos odometro_obrigatorio: o frete criado pelo painel nasce ATIVO (foto/KM
        // inicial opcionais). Se o admin anexar a foto, ela é enviada abaixo e fica registrada,
        // sem prender o frete em 'pendente'.
        const { status: _statusOmitido, ...payloadCriacao } = payload;
        const createPayload = {
          ...payloadCriacao,
          motorista_id: formData.motorista_id,
          ...(rotaEstimativa ? { rota_estimativa: rotaEstimativa } : {}),
        };
        currentCreationIntent = await getFreightCreationRequest(
          freightCreationRequestRef,
          createPayload,
          { tenantId: user?.empresa_id, userId: user?.uid },
          newClientRequestId,
        );
        if (currentCreationIntent.confirmedFreightId) {
          freteId = currentCreationIntent.confirmedFreightId;
          freteResultante = { id: freteId };
        } else {
          const criado = await api.post('/fretes', {
            ...createPayload,
            client_request_id: currentCreationIntent.clientRequestId,
          });
          freteId = criado.data.id;
          freteResultante = criado.data;
          currentCreationIntent = markFreightCreationCreated(
            currentCreationIntent,
            freteId,
          );
          freightCreationRequestRef.current = currentCreationIntent;
        }
        try { sessionStorage.removeItem('matopiba:rota-estimativa'); } catch { /* ignore */ }
        setRotaEstimativa(null);
      }
      if (fotoInicial) {
        try {
          await enviarFotoOdometro(freteId, 'inicial', fotoInicial);
        } catch (uploadErr: any) {
          // O frete JÁ persistiu, mas a foto inicial não subiu (falha de rede/storage ou
          // endpoint de upload ainda não disponível no backend). Em vez de um alerta sem
          // saída, atualiza a lista e abre o modal de recuperação apontando para o frete
          // correto — com o arquivo já selecionado para reenvio em um clique.
          if (filterMot !== 'todos') { await loadMotoristaData(filterMot); } else { await loadData(); }
          setShowModal(false);
          setFreteFotoPendente({
            frete: { ...(freteResultante || {}), id: freteId, foto_odometro_inicial_path: null },
            foto: fotoInicial,
            motivo: uploadErr?.response?.data?.message || null,
          });
          selecionarFotoInicial(null);
          return;
        }
      }
      let documentosComFalha = 0;
      if ((!editingFrete || freteCriadoId) && documentosNovoFrete.length > 0) {
        for (const doc of documentosNovoFrete) {
          try {
            await enviarDocumentoFrete(freteId, doc);
          } catch {
            documentosComFalha += 1;
          }
        }
      }
      if (filterMot !== 'todos') {
        await loadMotoristaData(filterMot);
      } else {
        await loadData();
      }
      if ((!editingFrete || freteCriadoId) && documentosNovoFrete.length > documentosComFalha) {
        await carregarDocumentosFrete(freteId);
      }
      if (!editingFrete && currentCreationIntent) {
        completeFreightCreationRequest(
          freightCreationRequestRef,
          currentCreationIntent,
        );
      }
      if (!editingFrete && freteResultante?.aprovacao_status === 'aguardando') {
        // Empresa exige aprovação do gestor: nada de chamar/fiscal antes da
        // decisão. O gestor aprova/recusa na Mesa de Frete.
        setShowModal(false);
        alert('Frete lançado e aguardando aprovação do gestor. O motorista só será notificado depois que o gestor aprovar na Mesa de Frete.');
      } else if (!editingFrete && (canCreateFreight || podeFiscalNovoFrete)) {
        // Frete criado -> tela final do assistente: chamar motoristas e/ou
        // Fiscal operacional deste frete, sem trocar de página. A chamada só
        // existe depois da criação (nunca antes de salvar). Snapshot editável
        // permite voltar pelas etapas clicáveis, revisar/editar e salvar de
        // novo sem criar outro frete.
        setFreteCriadoId(freteId);
        setEditingFrete({ id: freteId, motorista_id: formData.motorista_id, origem: formData.origem, destino: formData.destino, modalidade_calculo: formData.modalidade_calculo, valor_frete: formData.valor_frete, toneladas: formData.toneladas, valor_tonelada: formData.valor_tonelada, valor_tonelada_km: formData.valor_tonelada_km, km_inicial: formData.km_inicial, km_final: formData.km_final, quem_recebeu: formData.quem_recebeu, status: 'ativo', data: formData.data });
        setEtapaNovoFrete(podeFiscalNovoFrete ? 4 : 3);
      } else if (editingFrete && freteCriadoId) {
        setEditingFrete({ ...editingFrete, motorista_id: formData.motorista_id, origem: formData.origem, destino: formData.destino, modalidade_calculo: formData.modalidade_calculo, valor_frete: formData.valor_frete, toneladas: formData.toneladas, valor_tonelada: formData.valor_tonelada, valor_tonelada_km: formData.valor_tonelada_km, km_inicial: formData.km_inicial, km_final: formData.km_final, quem_recebeu: formData.quem_recebeu, data: formData.data });
        setEtapaNovoFrete(podeFiscalNovoFrete ? 4 : 3);
      } else {
        setShowModal(false);
      }
      selecionarFotoInicial(null);
      setDocumentosNovoFrete([]);
      setTipoDocumentoNovoFrete('cte');
      if (documentosComFalha > 0) {
        alert(`Frete salvo, mas ${documentosComFalha} documento(s) não foram anexados. Anexe depois no detalhe do frete.`);
      }
    } catch (err: any) {
      const data = err.response?.data;
      if (err.response?.status === 409 && data?.error === 'frete_financial_correction_concurrent_change') {
        limparRequestIdFreteFinancialCorrection(correcaoFinanceiraRequestRef);
        if (filterMot !== 'todos') { await loadMotoristaData(filterMot); } else { await loadData(); }
        alert(data.message || 'Este frete foi alterado por outra operação. Atualize os dados e tente novamente.');
        return;
      }
      if (!editingFrete && currentCreationIntent &&
          (!err.response || err.code === 'ECONNABORTED' || err.response?.status >= 500)) {
        try {
          currentCreationIntent = markFreightCreationAmbiguous(currentCreationIntent);
        } catch (intentError: any) {
          alert(intentError?.message || 'Não foi possível preservar a identidade da tentativa. Nenhum novo frete será enviado até a reconciliação.');
          return;
        }
        freightCreationRequestRef.current = currentCreationIntent;
        alert(
          'O resultado da criação ainda é incerto. O servidor pode ter concluído o frete. ' +
          'Mantenha os mesmos dados e clique em Salvar novamente: a mesma chave será reutilizada ' +
          'para consultar ou concluir a intenção sem duplicar o frete.',
        );
        return;
      }
      // PR-G2: mostra o(s) campo(s) inválido(s) que o backend devolve em errors[], em vez de
      // só "Dados inválidos." — facilita diagnosticar qual campo reprovou.
      const detalhe = Array.isArray(data?.errors) && data.errors.length
        ? ' (' + data.errors.map((e: any) => `${e.campo}: ${e.mensagem}`).join('; ') + ')'
        : '';
      alert('Erro ao salvar frete: ' + mensagemErro(err, 'verifique os campos e tente novamente.') + detalhe);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Reenvia a foto inicial de um frete que ficou sem ela (fluxo de recuperação). Reaproveita
  // o arquivo já selecionado; em sucesso, ativa o frete e fecha o modal. Em falha, mantém o
  // modal aberto e mostra o motivo — o usuário ainda pode "Abrir frete pendente".
  const reenviarFotoInicialPendente = async () => {
    const alvo = freteFotoPendente;
    if (!alvo?.frete?.id || !alvo.foto) return;
    try {
      setReenviandoFotoInicial(true);
      await enviarFotoOdometro(alvo.frete.id, 'inicial', alvo.foto);
      if (filterMot !== 'todos') { await loadMotoristaData(filterMot); } else { await loadData(); }
      const recoveredIntent = freightCreationRequestRef.current;
      if (recoveredIntent && recoveredIntent.confirmedFreightId === alvo.frete.id) {
        completeFreightCreationRequest(
          freightCreationRequestRef,
          recoveredIntent,
        );
      }
      setFreteFotoPendente(null);
      selecionarFotoInicial(null);
      alert('Foto do odômetro inicial enviada. O frete foi ativado.');
    } catch (err: any) {
      alert('Ainda não foi possível enviar a foto: ' + mensagemErro(err, 'tente novamente.') + '.');
    } finally {
      setReenviandoFotoInicial(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.delete('/fretes/' + deleteTarget.id);
      setDeleteTarget(null);
      if (filterMot !== 'todos') {
        await loadMotoristaData(filterMot);
      } else {
        await loadData();
      }
    } catch (err: any) {
      alert('Erro ao excluir frete: ' + mensagemErro(err, 'tente novamente.'));
    } finally {
      setIsDeleting(false);
    }
  };

  // Base de URL por tipo de lançamento (endpoints de transição audit-safe da Onda 1).
  const baseLancamento = (tipoItem: string) =>
    tipoItem === 'abastecimento' ? '/abastecimentos' : tipoItem === 'vale' ? '/vales' : '/despesas';

  // Transição audit-safe (aprovar/rejeitar/cancelar). O backend é a autoridade: valida
  // estado/motivo/tenant/CAS. 409 = alguém alterou o lançamento em paralelo → refetch.
  const handleTransicao = async (
    item: any, tipoItem: string, acao: 'aprovar' | 'rejeitar' | 'cancelar', motivo?: string,
  ) => {
    const payload: any = {};
    if (motivo !== undefined) payload.motivo = motivo;
    if (item?.version != null) payload.expected_version = item.version; // CAS otimista
    try {
      await api.post(`${baseLancamento(tipoItem)}/${item.id}/${acao}`, payload);
      if (filterMot !== 'todos') await loadMotoristaData(filterMot);
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 409) {
        alert('Este lançamento foi alterado por outra pessoa. Atualizando a lista…');
        if (filterMot !== 'todos') await loadMotoristaData(filterMot);
      } else {
        alert('Não foi possível concluir a ação: ' + mensagemErro(err, 'Tente novamente.'));
      }
    }
  };

  // Motivo obrigatório (rejeição/cancelamento): repete o prompt até vir texto ou o
  // usuário desistir. Retorna null se desistir.
  const pedirMotivo = (titulo: string): string | null => {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const v = window.prompt(titulo);
      if (v === null) return null; // desistiu
      const t = v.trim();
      if (t.length >= 2) return t;
      alert('É obrigatório informar o motivo.');
    }
  };

  const handleResolverComObservacao = async (item: any, tipoItem: string, aprovado: boolean) => {
    if (aprovado) {
      const obs = window.prompt('Observação ao aprovar (opcional):');
      if (obs === null) return; // cancelou
      await handleTransicao(item, tipoItem, 'aprovar', obs.trim() || undefined);
    } else {
      const motivo = pedirMotivo('Motivo da rejeição (obrigatório):');
      if (motivo === null) return;
      await handleTransicao(item, tipoItem, 'rejeitar', motivo);
    }
  };

  const handleCancelarLancamento = async (item: any, tipoItem: string) => {
    const motivo = pedirMotivo('Motivo do cancelamento (obrigatório):');
    if (motivo === null) return;
    await handleTransicao(item, tipoItem, 'cancelar', motivo);
  };

  const handleResetStatus = async (id: string, tipoItem: string) => {
    try {
      if (tipoItem === 'despesa' || tipoItem === 'manutencao') {
        await api.patch('/despesas/' + id, { status: 'pendente' });
      } else if (tipoItem === 'abastecimento') {
        await api.patch('/abastecimentos/' + id, { status: 'pendente' });
      } else if (tipoItem === 'vale') {
        await api.patch('/vales/' + id, { status: 'pendente' });
      }
      if (filterMot !== 'todos') loadMotoristaData(filterMot);
    } catch (err) {
      alert('Erro ao resetar status.');
    }
  };

  const handleStartEdit = (item: any, type: any) => {
    setInlineRecovery(null);
    setEditingItem({ id: item.id, type, data: { ...item } });
  };

  const abrirEditorCompletoRecuperacao = () => {
    if (!inlineRecovery?.frete) return;
    setEditingItem(null);
    openEditModal(inlineRecovery.frete);
  };

  // Baixa o comprovante via fetch->blob. Em falha (CORS/erro), abre em nova aba
  // como fallback seguro — nunca quebra a tela.
  const baixarComprovante = async (url: string, id: string) => {
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = `comprovante-${id}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (e) {
      if (import.meta.env.DEV) console.warn('[Fretes] download do comprovante falhou; abrindo em nova aba');
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleSaveEdit = async () => {
    if (!editingItem) return;
    const { id, type, data } = editingItem;
    try {
      if (type === 'frete') {
        const payload: any = {};
        if (data.origem) payload.origem = data.origem;
        if (data.destino) payload.destino = data.destino;
        if (data.kmInicial) payload.km_inicial = Number(data.kmInicial);
        if (data.kmFinal) payload.km_final = Number(data.kmFinal);
        await api.patch('/fretes/' + id, {...payload});
      } else if (type === 'despesa' || type === 'manutencao') {
        await api.patch('/despesas/' + id, { descricao: data.descricao, valor: parseFloat(data.valor) });
      } else if (type === 'abastecimento') {
        await api.patch('/abastecimentos/' + id, {
          posto: data.posto, litros: parseFloat(data.litros), valor_total: parseFloat(data.valorTotal || data.valor_total)
        });
      } else if (type === 'vale') {
        // Vale usa descricao (não posto/litros). posto fica só como fallback de leitura.
        await api.patch('/vales/' + id, { valor: parseFloat(data.valor), descricao: data.descricao });
      }
      if (filterMot !== 'todos') loadMotoristaData(filterMot);
      setEditingItem(null);
    } catch (err) {
      if (type === 'frete') {
        const limite = obterErroLimiteFrete(err);
        if (limite) {
          setInlineRecovery(montarRecuperacaoInlineFrete(fretes, id, data, limite));
          return;
        }
      }
      alert(mensagemErro(err, 'Erro ao salvar edição.'));
    }
  };

  // Idempotência do lançamento: id estável por sessão do modal (gerado na abertura),
  // reusado em retry do mesmo envio e limpo só após sucesso. savingItem evita o
  // clique duplo (o botão "Lançar Registro" não era desabilitado durante o envio).
  const reqIdItemRef = useRef<string | null>(null);
  const [savingItem, setSavingItem] = useState(false);

  const handleAddItem = async () => {
    if (!selectedMotorista || !showAddModal || savingItem) return;
    setSavingItem(true);
    try {
      // Resolve o frete ativo: 0 → bloqueia, 1 → usa direto, >1 → solicita seleção.
      // Evita escolher o primeiro silenciosamente quando há múltiplos ativos.
      const ativos = fretes.filter(f =>
        (f.motoristaUid === filterMot || f.motorista_id === filterMot) &&
        (f.status === 'ativo' || f.status === 'pendente'));
      let freteId: string | undefined;
      if (ativos.length === 0) {
        alert('Não há frete ativo para lançar.');
        return;
      } else if (ativos.length === 1) {
        freteId = ativos[0].id;
      } else {
        const escolha = window.prompt(
          `Há ${ativos.length} fretes ativos para este motorista. Digite o número do frete desejado:\n\n` +
          ativos.map((f: any, i: number) =>
            `${i + 1}: ${f.origem || '-'} → ${f.destino || '-'} (${f.status} - R$ ${f.valorFrete ?? f.valor_frete ?? '0'})`
          ).join('\n') +
          '\n\nCancelar para não lançar.'
        );
        if (escolha === null) return;
        const idx = parseInt(escolha) - 1;
        if (isNaN(idx) || idx < 0 || idx >= ativos.length) {
          alert('Opção inválida.');
          return;
        }
        freteId = ativos[idx].id;
      }
      // Idempotência: garante um id mesmo se o modal foi aberto por caminho atípico.
      // Reusado em retry do mesmo envio; limpo só após sucesso.
      if (!reqIdItemRef.current) reqIdItemRef.current = newClientRequestId();
      const clientRequestId = reqIdItemRef.current;
      if (showAddModal === 'despesa' || showAddModal === 'manutencao') {
        await api.post('/despesas', { motorista_id: filterMot, frete_id: freteId, tipo: showAddModal === 'manutencao' ? 'manutencao' : 'geral', descricao: newItemData.descricao, valor: Number(newItemData.valor), quem_pagou: newItemData.quemPagou || 'proprietario', client_request_id: clientRequestId });
      } else if (showAddModal === 'abastecimento') {
        await api.post('/abastecimentos', { motorista_id: filterMot, frete_id: freteId, posto: newItemData.posto, litros: Number(newItemData.litros), valor_total: Number(newItemData.valorTotal), observacao: newItemData.observacao, quem_pagou: newItemData.quemPagou || 'proprietario', client_request_id: clientRequestId });
      } else if (showAddModal === 'vale') {
        await api.post('/vales', { motorista_id: filterMot, frete_id: freteId, descricao: newItemData.descricao, valor: Number(newItemData.valor), quem_pagou: newItemData.quemPagou || 'proprietario', client_request_id: clientRequestId });
      }
      reqIdItemRef.current = null; // sucesso: próximo lançamento recebe id novo
      if (filterMot !== 'todos') loadMotoristaData(filterMot);
      setShowAddModal(null);
      setNewItemData({});
    } catch (err: any) {
      alert(err?.response?.status === 409
        ? (err.response.data?.message || 'Não é possível lançar em uma viagem encerrada.')
        : 'Erro ao adicionar item.');
    } finally {
      setSavingItem(false);
    }
  };

  const abrirModalFinalizacao = (frete: any) => {
    if (frete?.status === 'pendente' && !frete?.foto_odometro_inicial_path) {
      alert('Envie a foto do odômetro inicial para ativar o frete antes de finalizar.');
      return;
    }
    setFreteFinalizacao(frete);
    setKmFinalizacao(frete?.km_final ? String(frete.km_final) : '');
    selecionarFotoFinal(null);
    setShowFinalizarModal(true);
  };

  const handleFinalizarViagem = () => {
    if (!selectedMotorista) return;
    const ativos = mFretes.filter(f => f.status === 'ativo' || f.status === 'pendente');
    if (ativos.length === 0) {
      alert('Nenhum frete ativo encontrado para finalizar.');
      return;
    }
    if (ativos.length === 1) {
      abrirModalFinalizacao(ativos[0]);
      return;
    }
    // 2+ ativos: abre modal de seleção visual (substitui o window.prompt).
    // Nunca escolhe o primeiro silenciosamente — o usuário decide no modal.
    setFretesParaFinalizar(ativos);
  };

  const confirmFinalizarViagem = async () => {
    if (!selectedMotorista) return;
    const ativo = freteFinalizacao;
    if (!ativo) {
      setShowFinalizarModal(false);
      alert('Nenhum frete ativo encontrado para finalizar.');
      return;
    }
    const novoFluxoOdometro = Boolean(ativo.foto_odometro_inicial_path);
    const exigeKmFinal = novoFluxoOdometro || ativo.modalidade_calculo === 'tonelada_km';
    const kmInicial = Number(ativo.km_inicial ?? ativo.kmInicial);
    const kmFinal = Number(kmFinalizacao);
    if (exigeKmFinal && (!Number.isFinite(kmInicial) || kmInicial <= 0)) {
      alert('O frete não possui KM inicial válido. Edite-o antes de finalizar.');
      return;
    }
    if (exigeKmFinal) {
      // Distingue "KM final ausente" (mensagem por modalidade) de "KM final inválido".
      const kmFinalVazio = String(kmFinalizacao).trim() === '' || !Number.isFinite(kmFinal);
      if (kmFinalVazio) {
        alert(ativo.modalidade_calculo === 'tonelada_km'
          ? 'Informe o KM final para calcular e finalizar o frete por tonelada/km.'
          : 'Informe o KM final para finalizar este frete.');
        return;
      }
      if (kmFinal <= kmInicial) {
        alert('Informe um KM final maior que o KM inicial.');
        return;
      }
    }
    if (ativo.foto_odometro_inicial_path && !ativo.foto_odometro_final_path && !fotoFinalizacao) {
      alert('Envie a foto do odômetro final para concluir o frete.');
      return;
    }
    if (fotoFinalizacao && fotoFinalizacao.size > 10 * 1024 * 1024) {
      alert('A foto do odômetro deve ter no máximo 10 MB.');
      return;
    }
    try {
      setFinalizandoFrete(true);
      if (fotoFinalizacao) await enviarFotoOdometro(ativo.id, 'final', fotoFinalizacao);
      // Finaliza via rota dedicada — o backend é a trava final (409 se houver pendência)
      await api.post('/fretes/' + ativo.id + '/finalizar', exigeKmFinal ? { km_final: kmFinal } : {});
      // Marca como finalizado SOMENTE os aprovados DESTA viagem (frete ativo), após sucesso
      const promises = [
        ...despesas.filter(d => d.status === 'aprovado' && d.frete_id === ativo.id).map(d => api.patch('/despesas/' + d.id, { status: 'finalizado' })),
        ...abastecimentos.filter(a => a.status === 'aprovado' && a.frete_id === ativo.id).map(a => api.patch('/abastecimentos/' + a.id, { status: 'finalizado' })),
        ...vales.filter(v => v.status === 'aprovado' && v.frete_id === ativo.id).map(v => api.patch('/vales/' + v.id, { status: 'finalizado' }))
      ];
      await Promise.all(promises);
      setShowFinalizarModal(false);
      setFreteFinalizacao(null);
      selecionarFotoFinal(null);
      setFilterMot('todos');
      await loadData();
      alert('Frete finalizado! Os dados foram movidos para o resumo histórico.');
    } catch (err: any) {
      // Plano suspenso/bloqueado/expirado (403 do verificarPlano): não é erro de
      // servidor. Mostra o card de regularização com caminho para Faturas / Regularização.
      const planoMsg = extrairMensagemPlano(err);
      if (planoMsg) {
        setShowFinalizarModal(false);
        setPlanoBloqueadoMsg(planoMsg);
        return;
      }
      const msg = err?.response?.status === 409
        ? (err.response.data?.message || 'Há lançamentos pendentes deste motorista.')
        : (err?.response?.data?.message || 'Erro ao finalizar frete no servidor.');
      alert(msg);
    } finally {
      setFinalizandoFrete(false);
    }
  };

  /// Prepara a finalização de um frete específico e verifica suas pendências.
  const handleFinalizarFreteEspecifico = async (frete: any) => {
    if (!frete?.id) return;
    const pendente = mDesp.some(d => d.frete_id === frete.id && d.status === 'pendente') ||
      mAbs.some(a => a.frete_id === frete.id && a.status === 'pendente') ||
      mVales.some(v => v.frete_id === frete.id && v.status === 'pendente');
    if (pendente) {
      alert('Este frete possui lançamentos pendentes. Aprove ou rejeite todos antes de finalizar.');
      return;
    }
    abrirModalFinalizacao(frete);
  };

  const handleToggleBlock = async () => {
    if (!selectedMotorista) return;
    const newStatus = selectedMotorista.status === 'bloqueado' ? 'ativo' : 'bloqueado';
    try {
      await api.patch('/admin/motoristas/' + filterMot + '/block', { status: newStatus });
      setMotoristas(prev => prev.map(m => m.uid === filterMot ? { ...m, status: newStatus } : m));
    } catch (err) {
      alert('Erro ao bloquear/desbloquear motorista.');
    }
  };

  const getStatusBadge = (status: string) => {
    const config: Record<string, string> = {
      ativo: 'bg-slate-100 text-slate-700', pendente: 'bg-yellow-100 text-yellow-700',
      finalizado: 'bg-green-100 text-green-700', cancelado: 'bg-red-100 text-red-700',
      aprovado: 'bg-green-100 text-green-700', rejeitado: 'bg-red-100 text-red-700'
    };
    return config[status] || 'bg-gray-100 text-gray-700';
  };

  const selectedMotorista = filterMot !== 'todos' ? motoristas.find(m => m.uid === filterMot) : null;
  // Autônomo do frete aberto no modal: na EDIÇÃO usa o motorista do frete editado (não o filtro,
  // que pode estar em "Todos"); na criação, o motorista escolhido no formulário. Detecção pelo
  // tipo real da empresa (empresaTipo), nunca pelo nome.
  const motoristaIdNoModal = editingFrete?.motorista_id ?? formData.motorista_id;
  const isAutonomoNoModal = motoristas.find(m => m.uid === motoristaIdNoModal)?.empresaTipo === 'autonomo';
  // Combobox de motorista: rótulo do selecionado e lista filtrada pela busca digitada.
  const motoristaSelecionadoModal = motoristas.find(m => m.uid === formData.motorista_id);
  const motoristaSelecionadoLabel = motoristaSelecionadoModal ? `${motoristaSelecionadoModal.nome} - ${motoristaSelecionadoModal.placa}` : '';
  const buscaMotNorm = buscaMotorista.trim().toLowerCase();
  const motoristasEmViagem = new Set(fretes.filter((f: any) => f.status === 'ativo').map((f: any) => f.motorista_id || f.motoristaUid));
  const disponibilidadeMotorista = (m: any) => motoristasEmViagem.has(m.uid)
    ? { rotulo: 'Em viagem', cls: 'bg-amber-100 text-amber-800' }
    : ['aprovado', 'ativo'].includes(String(m.status || '').toLowerCase()) || !m.status
      ? { rotulo: 'Disponível para atender', cls: 'bg-green-100 text-green-800' }
      : { rotulo: `Indisponível (${m.status})`, cls: 'bg-red-100 text-red-800' };
  const listaMotoristasModal = buscaMotNorm
    ? motoristas.filter(m => (m.nome || '').toLowerCase().includes(buscaMotNorm))
    : motoristas;

  const mFretes = fretes.filter(f => f.motoristaUid === filterMot || f.motorista_id === filterMot);
  // Cancelados continuam visíveis na lista/badge (mFretes), mas ficam FORA de TODAS as agregações
  // financeiras (Faturamento, Comissão, Saldo, Resultado) e operacionais (KM total, média de consumo).
  const fretesParaCalculo = mFretes.filter(f => f.status !== 'cancelado');
  const opTotalFretes = fretesParaCalculo.reduce((acc, f) => acc + parseFloat(f.valorFrete), 0);
  const opComissao = opTotalFretes * ((selectedMotorista?.comissao || 0) / 100);
  const mDesp = despesas;
  const mAbs = abastecimentos;
  const mVales = vales;
  // Pendência de um frete específico: algum lançamento (desp/abast/vale) pendente
  // vinculado a ele. Mesma regra da trava de finalização, reusada no modal de seleção.
  const fretePossuiPendencia = (freteId: string) =>
    mDesp.some(d => d.frete_id === freteId && d.status === 'pendente') ||
    mAbs.some(a => a.frete_id === freteId && a.status === 'pendente') ||
    mVales.some(v => v.frete_id === freteId && v.status === 'pendente');
  const fretesCanceladosIds = new Set(mFretes.filter(f => f.status === 'cancelado').map(f => f.id));
  const isLancamentoDeFreteCancelado = (item: any) =>
    item.frete_id !== null && item.frete_id !== undefined && fretesCanceladosIds.has(item.frete_id);
  const despesasParaCalculo = mDesp.filter(d => !isLancamentoDeFreteCancelado(d));
  const abastecimentosParaCalculo = mAbs.filter(a => !isLancamentoDeFreteCancelado(a));
  const valesParaCalculo = mVales.filter(v => !isLancamentoDeFreteCancelado(v));
  const opDespMot = despesasParaCalculo.filter(d => d.status === 'aprovado' && d.quemPagou === 'motorista').reduce((acc, d) => acc + parseFloat(d.valor), 0);
  const opAbastMot = abastecimentosParaCalculo.filter(a => a.status === 'aprovado' && a.quemPagou === 'motorista').reduce((acc, a) => acc + parseFloat(a.valorTotal), 0);
  const opDespOwner = despesasParaCalculo.filter(d => d.status === 'aprovado' && d.quemPagou === 'proprietario').reduce((acc, d) => acc + parseFloat(d.valor), 0);
  const opAbastOwner = abastecimentosParaCalculo.filter(a => a.status === 'aprovado' && a.quemPagou === 'proprietario').reduce((acc, a) => acc + parseFloat(a.valorTotal), 0);
  const opValesOwner = valesParaCalculo.filter(v => v.status === 'aprovado' && v.quemPagou === 'proprietario').reduce((acc, v) => acc + parseFloat(v.valor), 0);
  const opSaldoLiquido = opComissao + opDespMot + opAbastMot - opValesOwner;
  const opLucroEmpresa = opTotalFretes - opComissao - opDespOwner - opAbastOwner;
  // Autônomo: modelo faturamento - gastos (sem comissão/saldo/resultado-empresa).
  // Gastos ignoram quem_pagou e somam despesas + abastecimentos + vales aprovados.
  const isAutonomo = selectedMotorista?.empresaTipo === 'autonomo';
  const autGastos =
    despesasParaCalculo.filter(d => d.status === 'aprovado').reduce((acc, d) => acc + (parseFloat(d.valor) || 0), 0) +
    abastecimentosParaCalculo.filter(a => a.status === 'aprovado').reduce((acc, a) => acc + (parseFloat(a.valorTotal) || 0), 0) +
    valesParaCalculo.filter(v => v.status === 'aprovado').reduce((acc, v) => acc + (parseFloat(v.valor) || 0), 0);
  const autResultado = opTotalFretes - autGastos;
  const temFreteAtivo = mFretes.some(f => f.status === 'ativo' || f.status === 'pendente');
  const totalLiters = abastecimentosParaCalculo.filter(a => a.status === 'aprovado').reduce((acc, a) => acc + (parseFloat(a.litros) || 0), 0);
  const totalKM = fretesParaCalculo.reduce((acc, f) => {
    if (f.kmFinal && f.kmInicial && f.kmFinal > f.kmInicial) return acc + (f.kmFinal - f.kmInicial);
    return acc;
  }, 0);
  const mediaConsumo = totalLiters > 0 && totalKM > 0 ? (totalKM / totalLiters).toFixed(2) : '0.00';
  // Avisos de média (apenas visuais — NÃO alteram totalKM/totalLiters/mediaConsumo nem cálculos financeiros).
  const mediaForaEsperado = totalKM > 0 && totalLiters > 0 && (totalKM / totalLiters) > 8;
  const temAbastPendente = mAbs.some(a => a.status === 'pendente');

  // Recorte de exibição da lista principal (não altera dados nem cálculos):
  // o default "Todos Status" prioriza o mês vigente + fretes ativos/pendentes de
  // qualquer mês (carry-over). Finalizados/cancelados de meses anteriores saem do
  // default, mas continuam acessíveis ao escolher o status correspondente.
  const ymAtual = format(new Date(), 'yyyy-MM');
  const isFreteAtivoOuPendente = (f: any) => f.status === 'ativo' || f.status === 'pendente';
  const isFreteDoMesAtual = (f: any) => typeof f.data === 'string' && f.data.slice(0, 7) === ymAtual;

  const filtered = fretes.filter(f => {
    if (filterMot !== 'todos') return f.motoristaUid === filterMot || f.motorista_id === filterMot;
    const matchSearch = correspondeBusca(searchTerm, [f.origem, f.destino, f.cliente_contratante, f.motoristas?.usuarios?.nome, f.motoristaNome, f.placa]);
    if (filterStatus === 'todos') {
      return matchSearch && (isFreteDoMesAtual(f) || isFreteAtivoOuPendente(f));
    }
    return matchSearch && f.status === filterStatus;
  });

  const renderLista = () => (
    <>
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Gerenciamento de Fretes</h2>
          <p className="text-gray-600 text-sm">Cadastro e acompanhamento de fretes</p>
        </div>
        {canCreateFreight && (
          <button onClick={() => openNewModal()} className="flex items-center px-4 py-2 bg-green-700 text-white rounded-lg hover:bg-green-800 transition-all shadow-md active:scale-95 font-bold">
            <Plus size={20} className="mr-2" /> Novo Frete
          </button>
        )}
      </div>

      {/* Cards de resumo clicáveis: filtram a lista pelo status (mesmo padrão
          de Dashboard/Frota/Rentabilidade). Contagens sobre os fretes carregados. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <ResumoCard ancora label="Em andamento" valor={String(fretes.filter(f => f.status === 'ativo').length)}
          sub="Viagens acontecendo agora" acao="Ver em andamento" ativo={filterStatus === 'ativo'}
          onClick={() => setFilterStatus(filterStatus === 'ativo' ? 'todos' : 'ativo')} />
        <ResumoCard label="Pendentes" valor={String(fretes.filter(f => f.status === 'pendente').length)}
          cor={fretes.some(f => f.status === 'pendente') ? 'text-amber-700' : undefined}
          sub="Aguardando início ou decisão" acao="Ver pendentes" ativo={filterStatus === 'pendente'}
          onClick={() => setFilterStatus(filterStatus === 'pendente' ? 'todos' : 'pendente')} />
        <ResumoCard label="Finalizados no mês" valor={String(fretes.filter(f => f.status === 'finalizado' && isFreteDoMesAtual(f)).length)}
          sub="Concluídos no mês vigente" acao="Ver finalizados" ativo={filterStatus === 'finalizado'}
          onClick={() => setFilterStatus(filterStatus === 'finalizado' ? 'todos' : 'finalizado')} />
        <ResumoCard label="Cancelados" valor={String(fretes.filter(f => f.status === 'cancelado').length)}
          sub="Somente consulta e auditoria" acao="Ver cancelados" ativo={filterStatus === 'cancelado'}
          onClick={() => setFilterStatus(filterStatus === 'cancelado' ? 'todos' : 'cancelado')} />
      </div>

      {/* Busca única (origem/destino/motorista/placa) + status numa linha só.
          O antigo seletor "Todos os Motoristas" duplicava a busca por nome;
          abrir o detalhe do motorista continua clicando na linha do frete. */}
      <div className="bg-white p-3 rounded-xl shadow-sm border border-gray-100">
        <div className="flex flex-col sm:flex-row sm:items-start gap-3">
          <CampoBusca
            id="busca-fretes"
            valor={searchTerm}
            aoMudar={setSearchTerm}
            rotulo="Pesquisar frete"
            placeholder="Buscar por origem, destino, motorista ou placa..."
            contagem={filterMot === 'todos' ? filtered.length : undefined}
            rotuloContagem="frete(s)"
            className="flex-1 min-w-0"
          />
          <select aria-label="Status" value={filterStatus} onChange={e => setFilterStatus(e.target.value)} className="min-h-[44px] shrink-0 border rounded-xl px-3 outline-none bg-white text-gray-600 text-sm">
            <option value="todos">Todos Status</option>
            <option value="ativo">Ativo</option>
            <option value="pendente">Pendente</option>
            <option value="finalizado">Finalizado</option><option value="cancelado">Cancelado</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          {loading ? (<p className="p-8 text-center text-gray-600">Carregando fretes...</p>)
          : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50 text-gray-600 text-xs font-bold uppercase tracking-wider">
                  <th className="px-3 py-2 border-b">Data</th>
                  <th className="px-3 py-2 border-b">Motorista</th>
                  <th className="px-3 py-2 border-b">Rota</th>
                  <th className="px-3 py-2 border-b">Valor</th>
                  <th className="px-3 py-2 border-b">KM</th>
                  <th className="px-3 py-2 border-b">Status</th>
                  <th className="px-3 py-2 border-b text-center">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {[...filtered].sort((a: any, b: any) => {
                  const prioA = a.status === 'ativo' || a.status === 'pendente' ? 0 : 1;
                  const prioB = b.status === 'ativo' || b.status === 'pendente' ? 0 : 1;
                  if (prioA !== prioB) return prioA - prioB;
                  const tsA = new Date(a.data || a.criadoEm).getTime();
                  const tsB = new Date(b.data || b.criadoEm).getTime();
                  return tsB - tsA;
                }).map(frete => {
                  const motoristaId = frete.motorista_id || frete.motoristaUid;
                  const nomeMotorista = frete.motoristas?.usuarios?.nome || frete.motoristaNome || 'N/A';
                  const abrirMotorista = () => { if (motoristaId) selecionarMotorista(motoristaId); };
                  return (
                  <tr
                    key={frete.id}
                    onClick={abrirMotorista}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrirMotorista(); }
                    }}
                    tabIndex={motoristaId ? 0 : undefined}
                    aria-label={motoristaId ? `Gerenciar fretes de ${nomeMotorista}` : undefined}
                    title={motoristaId ? 'Gerenciar fretes deste motorista' : undefined}
                    className={`hover:bg-gray-50/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${motoristaId ? 'cursor-pointer' : ''}`}
                  >
                    <td className="px-3 py-2">
                      <span className="text-sm text-gray-700 flex items-center">
                        <Calendar size={14} className="mr-1.5 text-gray-400" />
                        {gvFmt(frete.data || frete.criadoEm, 'dd/MM/yyyy')}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="text-sm font-medium text-gray-800">{nomeMotorista}</span>
                      <span className="text-xs text-gray-400 block">{frete.placa}</span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center text-sm text-gray-700">
                        <MapPin size={14} className="mr-1 text-green-500 flex-shrink-0" />
                        <span className="truncate max-w-[150px]">{frete.origem}</span>
                        <span className="mx-1.5 text-gray-300">→</span>
                        <MapPin size={14} className="mr-1 text-red-500 flex-shrink-0" />
                        <span className="truncate max-w-[150px]">{frete.destino}</span>
                      </div>
                      {frete.cliente_contratante && (
                        <span className="mt-0.5 block truncate text-xs text-gray-500">Cliente: {frete.cliente_contratante}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="text-sm font-bold text-gray-800 flex items-center">
                        <DollarSign size={14} className="mr-0.5 text-green-600" />
                        {/* Tonelada/km sem KM final guarda 0 provisório no banco (coluna NOT NULL):
                            mostra "a calcular" em vez de R$ 0,00. Assim que o KM final é informado
                            (na edição ou na finalização), o valor real é calculado e exibido — mesmo
                            que o frete ainda esteja ativo. */}
                        {frete.modalidade_calculo === 'tonelada_km' && !(frete.km_final ?? frete.kmFinal)
                          ? <span className="text-xs text-orange-400 italic">a calcular</span>
                          : ((frete.valor_frete ?? frete.valorFrete) != null ? formatCurrency(frete.valor_frete ?? frete.valorFrete) : <span className="text-xs text-orange-400 italic">a calcular</span>)}
                      </span>
                      {seloPesoFrete(frete) && (
                        <span className="mt-0.5 inline-block text-[10px] font-bold uppercase tracking-wide text-blue-600 bg-blue-50 rounded px-1.5 py-0.5">
                          {seloPesoFrete(frete)}
                        </span>
                      )}
                      {freteTonKmIncompativelAtual(frete) && (
                        <span className="ml-1 mt-0.5 inline-block text-[10px] font-bold uppercase tracking-wide text-amber-700 bg-amber-50 rounded px-1.5 py-0.5">
                          Dado legado
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {exibicaoKmFrete(frete).tipo !== 'nenhum' ? (
                        <span className="text-sm text-gray-600 flex items-center">
                          <Gauge size={14} className="mr-1 text-blue-500" />
                          {exibicaoKmFrete(frete).texto}
                        </span>
                      ) : (<span className="text-sm text-gray-400">—</span>)}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-widest ${getStatusBadge(frete.status)}`}>{frete.status}</span>
                    </td>
                    <td className="px-3 py-2 text-center" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-center space-x-1">
                        <button type="button" aria-label="Editar frete" onClick={(e) => { e.stopPropagation(); openEditModal(frete); }} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="Editar"><Edit size={16} /></button>
                        <button type="button" aria-label="Cancelar frete" onClick={(e) => { e.stopPropagation(); setDeleteTarget(frete); }} className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors" title="Cancelar frete"><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-gray-400"><Truck size={40} className="mx-auto mb-2 text-gray-300" />Nenhum frete encontrado.</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );

  // Renderiza um item de lançamento (despesa/abastecimento/vale) com os mesmos
  // estilos e ações de antes. Extraído para reuso nos grupos por frete e no grupo legado.
  const renderLancamentoItem = (item: any) => {
    // Usar item.tipo diretamente (definido no mapeamento de loadMotoristaData)
    // Evita inferência por heurística que falhava quando litros=0 ou quemPagou='motorista'
    const type: string = item.tipo || 'despesa';
    return (
      <div key={item.id} className={`group flex justify-between items-center p-3 border rounded-lg transition-all ${item.status === 'aprovado' ? 'bg-green-50/50 border-green-100' : item.status === 'rejeitado' ? 'bg-red-50/50 border-red-100' : 'border-gray-100'}`}>
        <div className="flex-1">
          <p className="font-medium text-gray-800">
            {type === 'manutencao' && <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded mr-2 font-bold">MANUTENÇÃO</span>}
            {item.descricao || item.posto || 'Vale/Adiantamento'} {item.litros && <span className="text-xs text-blue-600">({item.litros}L)</span>}
          </p>
          <p className="text-xs text-gray-600">Pago por: {item.quemPagou} • {gvFmt(item.data, 'dd/MM HH:mm')}</p>
          {type !== 'vale' && (
            item.fotoUrl ? (
              <p className="text-xs mt-0.5">
                <button type="button" onClick={() => baixarComprovante(item.fotoUrl, item.id)} className="text-blue-600 hover:underline">Baixar comprovante</button>
              </p>
            ) : (
              <p className="text-xs text-gray-400 mt-0.5">Sem comprovante</p>
            )
          )}
          {item.obsResolucao && item.status !== 'pendente' && (
            <p className="text-xs mt-0.5 text-gray-600 italic">
              <span className="font-semibold not-italic">
                {item.status === 'rejeitado' ? 'Obs. rejeição: ' : 'Justificativa do admin: '}
              </span>
              {item.obsResolucao}
            </p>
          )}
          {/* Onda 1 — paridade painel↔app: todos os detalhes coletados no abastecimento */}
          {type === 'abastecimento' && (
            <p className="text-xs text-gray-500 mt-0.5">
              {item.litros != null && <>Diesel: {item.litros}L</>}
              {item.valorTotal != null && <> • R$ {Number(item.valorTotal).toFixed(2)}</>}
              {Number(item.litros) > 0 && item.valorTotal != null && <> ({(Number(item.valorTotal) / Number(item.litros)).toFixed(2)}/L)</>}
              {(Number(item.arlaLitros) > 0 || Number(item.arlaValor) > 0) && <> • ARLA: {item.arlaLitros || 0}L / R$ {Number(item.arlaValor || 0).toFixed(2)}</>}
              {item.odometro != null && <> • Odôm.: {item.odometro} km</>}
              {item.posto && <> • Posto: {item.posto}</>}
            </p>
          )}
          {item.observacao && (
            <p className="text-xs text-gray-500 mt-0.5"><span className="font-semibold">Obs.:</span> {item.observacao}</p>
          )}
          {item.status === 'cancelado' && item.motivoCancelamento && (
            <p className="text-xs mt-0.5 text-gray-500 italic"><span className="font-semibold not-italic">Motivo do cancelamento: </span>{item.motivoCancelamento}</p>
          )}
        </div>
        <div className="flex items-center space-x-2">
          <span className={`font-bold ${type === 'vale' ? 'text-red-600' : 'text-gray-700'}`}>{formatCurrency(Math.abs(item.valor || item.valorTotal))}</span>
          {item.status === 'pendente' ? (
            <div className="flex space-x-1">
              <button onClick={() => handleResolverComObservacao(item, type, true)} className="p-1 text-green-600 hover:bg-green-100 rounded transition-colors" title="Aprovar com observação"><Check size={18} /></button>
              <button onClick={() => handleResolverComObservacao(item, type, false)} className="p-1 text-red-600 hover:bg-red-100 rounded transition-colors" title="Rejeitar com motivo"><X size={18} /></button>
              <button onClick={() => handleCancelarLancamento(item, type)} className="p-1 text-gray-500 hover:bg-gray-100 rounded transition-colors" title="Cancelar com motivo"><Ban size={18} /></button>
            </div>
          ) : item.status === 'cancelado' ? (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded uppercase bg-gray-200 text-gray-600" title={item.motivoCancelamento || 'Cancelado'}>cancelado</span>
          ) : (
            <div className="flex items-center space-x-1">
              <button onClick={() => handleResetStatus(item.id, type)}
                className={`text-[10px] font-bold px-1.5 py-0.5 rounded uppercase transition-all hover:opacity-80 active:scale-95 ${item.status === 'aprovado' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}
                title="Clique para reverter para pendente">{item.status}</button>
              {item.status === 'aprovado' && (
                <button onClick={() => handleCancelarLancamento(item, type)} className="p-1 text-gray-500 hover:bg-red-100 rounded transition-colors" title="Cancelar com motivo"><Ban size={16} /></button>
              )}
              {editingItem?.id === item.id
                ? <button onClick={handleSaveEdit} className="p-1 bg-green-600 text-white rounded shadow-sm"><Save size={16} /></button>
                : <button onClick={() => handleStartEdit(item, type)} className="p-1 text-gray-400 hover:text-blue-600 transition-colors" title="Editar"><Edit size={16} /></button>}
            </div>
          )}
        </div>
      </div>
    );
  };

  // Ordena lançamentos por data desc (mais recente primeiro); data ausente/inválida → fim.
  const ordenarLancamentos = (itens: any[]) =>
    [...itens].sort((x, y) => {
      const tx = new Date(x?.data ?? 0).getTime();
      const ty = new Date(y?.data ?? 0).getTime();
      return (Number.isNaN(ty) ? 0 : ty) - (Number.isNaN(tx) ? 0 : tx);
    });

  const renderDetalheMotorista = () => {
    // Enquanto o carregamento inicial está em andamento, mantém o spinner.
    if (loading) {
      return (
        <div className="py-20 text-center text-gray-600">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto mb-4"></div>
          Carregando dados do motorista...
        </div>
      );
    }
    // Estado terminal: carregamento terminou mas o motorista não veio na lista
    // (fora do escopo / removido / sessão expirada gerando 403) ou uma chamada falhou.
    // Mostra mensagem amigável com saída para a lista, em vez de spinner infinito.
    if (erroCarregamento || !selectedMotorista) {
      return (
        <div className="py-16 px-6 text-center">
          <div className="mx-auto w-12 h-12 rounded-full bg-yellow-100 flex items-center justify-center mb-4">
            <AlertTriangle size={24} className="text-yellow-600" />
          </div>
          <h3 className="text-lg font-bold text-gray-800 mb-1">Motorista não encontrado, sem acesso ou sessão expirada.</h3>
          <p className="text-sm text-gray-500 mb-6">Volte para a lista e tente novamente. Se o problema continuar, faça login novamente.</p>
          <button onClick={() => selecionarMotorista('todos')}
            className="inline-flex items-center px-4 py-2 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition-colors">
            <ChevronLeft size={18} className="mr-1" /> Voltar para lista
          </button>
        </div>
      );
    }

    return (
    <>
      <button onClick={() => selecionarMotorista('todos')} className="flex items-center text-blue-600 hover:text-blue-800 font-bold transition-colors">
        <ChevronLeft size={20} className="mr-1" /> Voltar para Lista
      </button>

      {selectedMotorista && (
        <div id="selected-motorista-banner" className="bg-blue-600 p-4 rounded-xl shadow-lg flex flex-wrap justify-between items-center gap-3 text-white">
          <div className="flex items-center space-x-3">
            <div className="bg-white w-10 h-10 rounded-lg flex items-center justify-center text-blue-600 font-bold text-lg">
              {selectedMotorista.nome?.charAt(0) || '?'}
            </div>
            <div>
              <h2 className="text-xl font-bold">{selectedMotorista.nome}</h2>
              <p className="text-blue-100 text-sm">
                Placa: {selectedMotorista.placa && selectedMotorista.placa !== 'undefined' && selectedMotorista.placa !== 'null' ? selectedMotorista.placa : 'Não informada'}
                {isAutonomo
                  ? ' | Motorista Autônomo'
                  : (() => {
                      const com = selectedMotorista.comissao;
                      if (com != null && com !== '' && com !== 'undefined' && com !== 'null' && !Number.isNaN(Number(com))) {
                        return ` | Comissão: ${com}%`;
                      }
                      return ' | Comissão: Não informada';
                    })()
                }
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-3">
            <div className="bg-white/20 px-3 py-1.5 rounded-lg flex items-center border border-white/10">
              <Fuel size={18} className="mr-2" />
              <div className="text-left">
                <p className="text-[10px] uppercase font-bold text-blue-100">Média Consumo</p>
                <p className="font-bold">
                  {totalKM > 0 && totalLiters > 0
                    ? `${mediaConsumo} KM/L`
                    : totalKM > 0 ? 'Sem abastecimento aprovado' : 'Pendente de KM'}
                </p>
                {mediaForaEsperado && <p className="text-[10px] text-yellow-200 font-semibold mt-0.5">Média fora do esperado — conferir KM/abastecimentos</p>}
                {totalKM > 0 && totalLiters > 0 && temAbastPendente && <p className="text-[10px] text-orange-200 font-semibold mt-0.5">Média parcial — há abastecimentos pendentes</p>}
              </div>
            </div>
            <button onClick={handleToggleBlock} className="p-2 rounded-lg transition-colors bg-white/20 hover:bg-white/30 border border-white/10">
              {selectedMotorista.status === 'bloqueado' ? <Unlock size={20} /> : <Lock size={20} />}
            </button>
          </div>
        </div>
      )}

      {inlineRecovery && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start">
              <AlertTriangle size={18} className="mr-2 mt-0.5 shrink-0 text-amber-700" />
              <div>
                <p className="text-sm font-bold">Dado legado incompatível com regras atuais</p>
                <p className="mt-1 whitespace-pre-line text-sm leading-relaxed">{inlineRecovery.message}</p>
              </div>
            </div>
            {inlineRecovery.mostrarEditorCompleto && (
              <button
                onClick={abrirEditorCompletoRecuperacao}
                className="inline-flex shrink-0 items-center justify-center rounded-lg bg-amber-700 px-3 py-2 text-sm font-bold text-white transition-colors hover:bg-amber-800"
              >
                <Edit size={16} className="mr-1.5" /> Editar frete completo
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4">
        <div className="space-y-6 order-2 lg:order-1">
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="bg-gray-50 p-4 border-b border-gray-100 font-bold text-gray-700 flex items-center justify-between">
              <span className="flex items-center"><FileText className="mr-2" size={18} /> Lançamentos</span>
              <div className="flex space-x-2">
                <button onClick={() => { reqIdItemRef.current = newClientRequestId(); setShowAddModal('despesa'); }} disabled={!temFreteAtivo} title={!temFreteAtivo ? 'Não há frete ativo para lançar' : undefined} className="flex items-center px-3 py-1.5 bg-blue-100 text-blue-600 rounded-lg hover:bg-blue-200 transition-colors font-bold text-xs shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                  <Plus size={14} className="mr-1" /> Despesa
                </button>
                <button onClick={() => { reqIdItemRef.current = newClientRequestId(); setShowAddModal('abastecimento'); }} disabled={!temFreteAtivo} title={!temFreteAtivo ? 'Não há frete ativo para lançar' : undefined} className="flex items-center px-3 py-1.5 bg-blue-100 text-blue-600 rounded-lg hover:bg-blue-200 transition-colors font-bold text-xs shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                  <Plus size={14} className="mr-1" /> Abast.
                </button>
                <button onClick={() => { reqIdItemRef.current = newClientRequestId(); setShowAddModal('vale'); }} disabled={!temFreteAtivo} title={!temFreteAtivo ? 'Não há frete ativo para lançar' : undefined} className="flex items-center px-3 py-1.5 bg-blue-100 text-blue-600 rounded-lg hover:bg-blue-200 transition-colors font-bold text-xs shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                  <Plus size={14} className="mr-1" /> Vale
                </button>
              </div>
            </div>
            <div className="p-4 space-y-3">
              {mFretes.length === 0 && mDesp.length === 0 && mAbs.length === 0 && mVales.length === 0 &&
                <p className="text-gray-600 text-center py-8">Nenhum lançamento.</p>}

              {/* Área OPERACIONAL: só fretes ativos/pendentes. Finalizados e cancelados
                  não aparecem aqui — o histórico fica no Resumo do Motorista e no filtro
                  "Finalizado" da lista geral. É também defesa contra a corrida
                  loadData()×loadMotoristaData() no mount com ?motorista=<id>, que pode
                  deixar finalizados (da carga global não filtrada) no estado. Display-only. */}
              {[...mFretes]
                .filter((f: any) => (f.status !== 'cancelado' && f.status !== 'finalizado') || freteQueryIds.includes(f.id))
                .sort((a: any, b: any) => {
                  const prioA = a.status === 'ativo' || a.status === 'pendente' ? 0 : 1;
                  const prioB = b.status === 'ativo' || b.status === 'pendente' ? 0 : 1;
                  if (prioA !== prioB) return prioA - prioB;
                  return tsFrete(b) - tsFrete(a);
                })
                .map((f: any) => {
                const despFrete = mDesp.filter((d: any) => d.frete_id === f.id);
                const abastFrete = mAbs.filter((a: any) => a.frete_id === f.id);
                const valesFrete = mVales.filter((v: any) => v.frete_id === f.id);
                const itensFrete = ordenarLancamentos([...despFrete, ...abastFrete, ...valesFrete]);
                const pendentesFrete = itensFrete.filter((i: any) => i.status === 'pendente').length;
                const deducoesAprov = itensFrete
                  .filter((i: any) => i.status === 'aprovado')
                  .reduce((acc: number, i: any) => acc + (parseFloat(i.valor ?? i.valorTotal) || 0), 0);
                const aberto = fretesExpandidos.has(f.id);
                const consultaFocada = freteQueryIds.includes(f.id) && (f.status === 'finalizado' || f.status === 'cancelado');
                const editandoFrete = editingItem?.id === f.id;
                const litrosFrete = abastFrete.filter((a: any) => a.status === 'aprovado').reduce((acc: number, a: any) => acc + (parseFloat(a.litros) || 0), 0);
                const distFrete = (f.kmFinal || 0) - (f.kmInicial || 0);

                return (
                  <div key={f.id} id={`frete-${f.id}`} className="scroll-mt-4 border border-blue-100 rounded-lg overflow-hidden">
                    <div className="group flex justify-between items-center gap-3 p-3 bg-blue-50/40">
                      {editandoFrete ? (
                        <div className="flex-1 grid grid-cols-3 gap-2 pr-2">
                          <input className="border rounded px-2 py-1 text-sm" placeholder="Origem" value={editingItem?.data.origem || ''}
                            onChange={e => setEditingItem(prev => prev ? {...prev, data: {...prev.data, origem: e.target.value}} : prev)} />
                          <input className="border rounded px-2 py-1 text-sm" placeholder="Destino" value={editingItem?.data.destino || ''}
                            onChange={e => setEditingItem(prev => prev ? {...prev, data: {...prev.data, destino: e.target.value}} : prev)} />
                          <div className="flex space-x-1">
                            <input type="number" className="border rounded px-2 py-1 text-sm w-1/2" placeholder="KM Ini" value={editingItem?.data.kmInicial || ''}
                              onChange={e => setEditingItem(prev => prev ? {...prev, data: {...prev.data, kmInicial: Number(e.target.value)}} : prev)} />
                            <input type="number" className="border rounded px-2 py-1 text-sm w-1/2" placeholder="KM Fim" value={editingItem?.data.kmFinal || ''}
                              onChange={e => setEditingItem(prev => prev ? {...prev, data: {...prev.data, kmFinal: Number(e.target.value)}} : prev)} />
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          id={`btn-expandir-frete-${f.id}`}
                          data-testid={`btn-expandir-frete-${f.id}`}
                          onClick={() => toggleFreteExpandido(f.id)}
                          className="flex-1 text-left"
                        >
                          <div className="flex items-center gap-2">
                            {aberto ? <ChevronDown size={16} className="text-blue-600 flex-shrink-0" /> : <ChevronRight size={16} className="text-blue-600 flex-shrink-0" />}
                            <p className="font-bold text-gray-800">{f.origem} ➔ {f.destino}</p>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${getStatusBadge(f.status)}`}>{f.status}</span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-gray-600 mt-1 pl-6">
                            <span>{gvFmt(f.criadoEm || f.data, 'dd/MM/yyyy')}</span>
                            {f.placa && <span className="bg-gray-100 px-1.5 py-0.5 rounded">{f.placa}</span>}
                            {f.kmInicial && f.kmFinal ? (
                              <span className="bg-gray-100 px-1.5 py-0.5 rounded">KM: {f.kmInicial} - {f.kmFinal} ({f.kmFinal - f.kmInicial} km)</span>
                            ) : (<span className="text-orange-500 italic">KM Final Pendente</span>)}
                            {litrosFrete > 0 && distFrete > 0 &&
                              <span className="text-blue-600 font-bold bg-blue-50 px-1.5 py-0.5 rounded">Média: {(distFrete / litrosFrete).toFixed(2)} KM/L</span>}
                            <span className="bg-gray-100 px-1.5 py-0.5 rounded">{despFrete.length} desp · {abastFrete.length} abast · {valesFrete.length} vale</span>
                            {deducoesAprov > 0 && <span className="text-gray-600">Deduções aprov.: {formatCurrency(deducoesAprov)}</span>}
                            {pendentesFrete > 0 && <span className="bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded font-bold">{pendentesFrete} pendente(s)</span>}
                            {freteTonKmIncompativelAtual(f) && <span className="bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-bold">dado legado</span>}
                            {consultaFocada && <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-bold">consulta via Torre</span>}
                            {f.id === freteQuery && painelQuery === 'ocorrencias' && <span className="bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-bold">ocorrências em foco</span>}
                            {f.id === freteQuery && painelQuery === 'comprovante' && <span className="bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-bold">comprovante em foco</span>}
                            {f.id === freteQuery && painelQuery === 'localizacao' && <span className="bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-bold">localização em foco</span>}
                          </div>
                        </button>
                      )}
                      <div className="flex items-center space-x-3">
                        <span className="font-bold text-blue-600">{formatCurrency(f.valorFrete)}</span>
                        {editandoFrete
                          ? <button onClick={handleSaveEdit} className="p-1 bg-green-600 text-white rounded shadow-sm"><Save size={16} /></button>
                          : consultaFocada ? null : <button onClick={() => handleStartEdit(f, 'frete')} className="p-1 text-gray-400 hover:text-blue-600 opacity-0 group-hover:opacity-100 transition-opacity"><Edit size={16} /></button>}
                        {/* Cancelar frete: só para fretes ativos/pendentes e fora do modo edição.
                            Reusa o fluxo de confirmação (setDeleteTarget → modal → handleDelete),
                            que faz soft-cancel (status 'cancelado', nunca delete físico). */}
                        {!editandoFrete && (f.status === 'ativo' || f.status === 'pendente') && (
                          <button
                            onClick={() => setDeleteTarget(f)}
                            className="p-1 text-red-500 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                            title="Cancelar frete"
                            aria-label="Cancelar frete"
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                    </div>

                    {aberto && (
                      <div className="p-3 space-y-3 bg-white">
                        {itensFrete.length === 0
                          ? <p className="text-gray-400 text-sm text-center py-3">Nenhum lançamento financeiro vinculado a este frete.</p>
                          : itensFrete.map(renderLancamentoItem)}
                        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/70">
                          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                            <div className="flex items-start gap-2.5">
                              <ShieldCheck size={20} className={
                                envelopesPorFrete[f.id]?.status === 'FORMAL_ENVELOPE_SEALED'
                                  ? 'text-emerald-600 mt-0.5 shrink-0'
                                  : envelopesPorFrete[f.id]?.status === 'LEGACY_NO_FORMAL_ENVELOPE'
                                    ? 'text-amber-500 mt-0.5 shrink-0'
                                    : 'text-slate-400 mt-0.5 shrink-0'
                              } />
                              <div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <p className="text-sm font-bold text-slate-800">Produtos de Fechamento e Relatórios</p>
                                  {envelopesPorFrete[f.id]?.status === 'FORMAL_ENVELOPE_SEALED' && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                      <CheckCircle2 size={10} /> Selo Formal E3.8 Ativo
                                    </span>
                                  )}
                                  {envelopesPorFrete[f.id]?.status === 'LEGACY_NO_FORMAL_ENVELOPE' && (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                      Legado (sem envelope formal)
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500 mt-0.5">
                                  {envelopesPorFrete[f.id]?.status === 'FORMAL_ENVELOPE_SEALED'
                                    ? `Selado em ${gvFmt(envelopesPorFrete[f.id]?.envelope?.sealed_at, 'dd/MM/yyyy HH:mm')}${envelopesPorFrete[f.id]?.envelope?.envelope_hash ? ` · SHA: ${envelopesPorFrete[f.id]?.envelope?.envelope_hash.slice(0, 10)}...` : ''}`
                                    : envelopesPorFrete[f.id]?.status === 'LEGACY_NO_FORMAL_ENVELOPE'
                                      ? 'Viagem finalizada anteriormente à vigência do envelope formal'
                                      : 'Envelope formal é gerado no momento do encerramento da viagem'}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                id={`btn-envelope-digital-${f.id}`}
                                data-testid="btn-envelope-digital"
                                onClick={() => baixarPdfEnvelope(f.id)}
                                disabled={envelopesCarregando.has(f.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-300 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 transition-colors shadow-xs"
                                title="Baixar Envelope Digital Formal (Selo de Integridade E3.8)"
                              >
                                <ShieldCheck size={14} className="text-emerald-700" />
                                {envelopesCarregando.has(f.id) ? 'Carregando...' : 'Envelope Digital'}
                              </button>
                              <button
                                type="button"
                                id={`btn-relatorio-fechamento-${f.id}`}
                                data-testid="btn-relatorio-fechamento"
                                onClick={() => baixarPdfFechamento(f.id)}
                                disabled={relatorioFechamentoCarregando.has(f.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-blue-300 bg-blue-50 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60 transition-colors shadow-xs"
                                title="Baixar Relatório Operacional de Fechamento de Frete"
                              >
                                <Download size={14} className="text-blue-700" />
                                {relatorioFechamentoCarregando.has(f.id) ? 'Gerando...' : 'Relatório de Fechamento'}
                              </button>
                            </div>
                          </div>
                        </div>
                        {renderDocumentosFrete(f.id)}
                        <FreteEpodOcorrencias freteId={f.id} />
                        {(f.id === freteQuery && painelQuery === 'localizacao') && <FreteLocalizacao freteId={f.id} />}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Grupo legado: lançamentos sem frete_id — ocultos da visão operacional
                  (não deletados, permanecem no banco). Se necessário no futuro, reativar
                  em seção técnica/admin separada. */}
              {false && (() => {
                const itensSemFrete = ordenarLancamentos([
                  ...mDesp.filter((d: any) => !d.frete_id),
                  ...mAbs.filter((a: any) => !a.frete_id),
                  ...mVales.filter((v: any) => !v.frete_id),
                ]);
                if (itensSemFrete.length === 0) return null;
                return (
                  <div className="border border-gray-200 rounded-lg overflow-hidden">
                    <button type="button" onClick={() => setSemFreteExpandido(v => !v)} className="w-full flex justify-between items-center gap-3 p-3 bg-gray-50 text-left">
                      <div className="flex items-center gap-2">
                        {semFreteExpandido ? <ChevronDown size={16} className="text-gray-600 flex-shrink-0" /> : <ChevronRight size={16} className="text-gray-600 flex-shrink-0" />}
                        <div>
                          <p className="font-bold text-gray-700">Lançamentos sem frete vinculado</p>
                          <p className="text-[10px] text-gray-400">Itens legados, anteriores ao vínculo obrigatório</p>
                        </div>
                      </div>
                      <span className="bg-gray-100 text-gray-600 px-2 py-0.5 rounded text-[10px] font-bold">{itensSemFrete.length}</span>
                    </button>
                    {semFreteExpandido && (
                      <div className="p-3 space-y-3 bg-white">
                        {itensSemFrete.map(renderLancamentoItem)}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 h-fit order-1 lg:order-2 lg:sticky lg:top-6">
          <h4 className="flex items-center text-gray-800 mb-4 font-bold text-lg"><DollarSign className="mr-2 text-green-600" /> Balanço Atual</h4>
          <div className="space-y-2">
            {isAutonomo ? (
              <>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Em andamento (previsto):</span>
                  <span className="font-bold text-gray-800 text-right whitespace-nowrap tabular-nums min-w-[96px]">{formatCurrency(opTotalFretes)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Gastos:</span>
                  <span className="font-bold text-red-600 text-right whitespace-nowrap tabular-nums min-w-[96px]">-{formatCurrency(autGastos)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-base font-extrabold bg-gray-50 -mx-2 px-2 py-2 rounded-lg">
                  <span className="text-gray-700 min-w-0">RESULTADO:</span>
                  <span className={`text-right whitespace-nowrap tabular-nums min-w-[96px] ${autResultado >= 0 ? 'text-green-600' : 'text-red-600'}`}>{formatCurrency(Math.abs(autResultado))}</span>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Em andamento (previsto):</span>
                  <span className="font-bold text-gray-800 text-right whitespace-nowrap tabular-nums min-w-[96px]">{formatCurrency(opTotalFretes)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Porcentagem Motorista ({selectedMotorista?.comissao != null && !Number.isNaN(Number(selectedMotorista.comissao)) ? `${selectedMotorista.comissao}%` : 'Não informada'}):</span>
                  <span className="font-bold text-blue-600 text-right whitespace-nowrap tabular-nums min-w-[96px]">+{formatCurrency(opComissao)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Desp./Abast. (Motorista):</span>
                  <span className="font-bold text-green-600 text-right whitespace-nowrap tabular-nums min-w-[96px]">+{formatCurrency(opDespMot + opAbastMot)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm border-b border-gray-50 pb-1">
                  <span className="text-gray-600 min-w-0">Vales / Adiantamentos:</span>
                  <span className="font-bold text-red-600 text-right whitespace-nowrap tabular-nums min-w-[96px]">-{formatCurrency(opValesOwner)}</span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-base font-extrabold bg-gray-50 -mx-2 px-2 py-2 rounded-lg">
                  <span className="text-gray-700 min-w-0">SALDO MOTORISTA:</span>
                  <span className={`text-right whitespace-nowrap tabular-nums min-w-[96px] ${opSaldoLiquido >= 0 ? 'text-green-600' : 'text-red-600'}`}>{formatCurrency(Math.abs(opSaldoLiquido))}</span>
                </div>
                <div className="pt-3 border-t border-gray-100 mt-2">
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm font-bold text-gray-600">
                    <span className="flex items-center min-w-0"><TrendingUp size={16} className="mr-2 text-green-500 shrink-0" /> RESULTADO EMPRESA:</span>
                    <span className="text-gray-900 text-right whitespace-nowrap tabular-nums min-w-[96px]">{formatCurrency(Math.abs(opLucroEmpresa))}</span>
                  </div>
                  <p className="text-[10px] text-gray-400 mt-1">* Frete Total (-) Comissão (-) Despesas/Abast. pagos pela empresa.</p>
                </div>
              </>
            )}
          </div>
          <button onClick={handleFinalizarViagem}
            disabled={!temFreteAtivo}
            className="mt-3 w-full py-2.5 bg-green-600 text-white rounded-xl font-bold text-lg shadow-lg hover:bg-green-700 transition-all disabled:opacity-50 disabled:shadow-none active:scale-95 flex items-center justify-center">
            {temFreteAtivo
              ? <><Check size={20} className="mr-2" /> FINALIZAR FRETE</>
              : <span className="flex items-center"><Check size={20} className="mr-2" /> FRETE FINALIZADO</span>}
          </button>
        </div>
      </div>
    </>
  );
  };

  // Guardrail de sanidade do modal (espelha as travas do backend em utils/limitesFrete):
  // avisa/bloqueia valores absurdos ANTES de salvar. Só reprova campos preenchidos, então
  // não alarma enquanto o formulário está incompleto. null = sem problema de sanidade.
  const sanidadeFreteErro = formData.modalidade_calculo === 'por_tonelada'
    ? erroSanidadePorTonelada({
        toneladas: formData.toneladas,
        valorTonelada: formData.valor_tonelada,
      })
    : formData.modalidade_calculo === 'tonelada_km'
    ? erroSanidadeTonKm({
        toneladas: formData.toneladas,
        valorToneladaKm: formData.valor_tonelada_km,
        kmInicial: formData.km_inicial,
        kmFinal: formData.km_final,
      })
    : erroSanidadeValorFixo(formData.valor_frete);
  const legadoIncompativelModal = Boolean(editingFrete && formData.modalidade_calculo === 'tonelada_km' && sanidadeFreteErro);
  const valorTonKmForaLimiteModal = legadoIncompativelModal && Number(formData.valor_tonelada_km) > 10;
  const financeiroReadOnly = Boolean(editingFrete && STATUS_FINANCEIRO_READONLY.has(editingFrete.status));
  const camposCorrecaoFinanceiraModal = montarCamposCorrecaoFinanceira();
  const correcaoFinanceiraNecessaria = Boolean(editingFrete && Object.keys(camposCorrecaoFinanceiraModal).length > 0);
  const motivoCorrecaoInvalido = correcaoFinanceiraNecessaria
    && STATUS_CORRECAO_FINANCEIRA.has(editingFrete?.status)
    && correcaoFinanceiraReason.trim().length < 8;
  const salvarDesabilitado = isSubmitting || !!sanidadeFreteErro || motivoCorrecaoInvalido || (correcaoFinanceiraNecessaria && financeiroReadOnly);
  const textoBotaoSalvar = isSubmitting
    ? 'Salvando...'
    : correcaoFinanceiraNecessaria && STATUS_CORRECAO_FINANCEIRA.has(editingFrete?.status)
      ? 'Corrigir dados financeiros'
      : 'Salvar';

  // Assistente do Novo Frete (só na criação; edição mantém formulário único).
  // Etapa sem permissão nem entra na lista (documentos/fiscal).
  const ehNovoFrete = !editingFrete || !!freteCriadoId || chamadaSemMotorista;
  const etapasNovoFrete = [
    { id: 'rota', rotulo: 'Motorista e rota' },
    { id: 'valores', rotulo: 'Valores e detalhes' },
    ...(podeFiscalNovoFrete ? [{ id: 'documentos', rotulo: 'Documentos fiscais' }] : []),
    { id: 'revisao', rotulo: 'Revisão' },
    ...((freteCriadoId || chamadaSemMotorista) ? [{ id: 'pos', rotulo: 'Chamar e fiscal' }] : []),
  ];
  const etapaAtualId = etapasNovoFrete[Math.min(etapaNovoFrete, etapasNovoFrete.length - 1)]?.id;
  const mostrarEtapa = (id: string) => !ehNovoFrete || etapaAtualId === id;
  const validarEtapaNovoFrete = (): boolean => {
    // Erro dentro do próprio formulário, nunca alert do navegador.
    // Motorista opcional: sem ele, a chamada final define quem aceita.
    if (etapaAtualId === 'rota') {
      if (!formData.origem?.trim()) { setErroNovoFrete('Informe a origem.'); return false; }
      if (!formData.destino?.trim()) { setErroNovoFrete('Informe o destino.'); return false; }
    }
    if (etapaAtualId === 'valores') {
      if (formData.modalidade_calculo === 'por_tonelada') {
        if (!(parseFloat(formData.toneladas) > 0)) { setErroNovoFrete('Informe as toneladas (maior que zero).'); return false; }
        if (!(parseFloat(formData.valor_tonelada) > 0)) { setErroNovoFrete('Informe o valor por tonelada (maior que zero).'); return false; }
      } else if (formData.modalidade_calculo === 'tonelada_km') {
        if (!(parseFloat(formData.toneladas) > 0)) { setErroNovoFrete('Informe as toneladas (maior que zero).'); return false; }
        if (!(parseFloat(formData.valor_tonelada_km) > 0)) { setErroNovoFrete('Informe o valor por tonelada/km (maior que zero).'); return false; }
      } else if (!(parseFloat(formData.valor_frete) > 0)) { setErroNovoFrete('Informe um valor de frete válido.'); return false; }
      if (sanidadeFreteErro) { setErroNovoFrete(sanidadeFreteErro); return false; }
    }
    setErroNovoFrete('');
    return true;
  };
  const avancarEtapaNovoFrete = () => { if (validarEtapaNovoFrete()) setEtapaNovoFrete((e) => e + 1); };

  return (

    <div className="space-y-3 pb-20 px-6">
      {planoBloqueadoMsg ? (
        <div className="pt-10">
          <PlanoBloqueadoCard message={planoBloqueadoMsg} onRegularizar={() => navigate('/minhas-faturas')} />
        </div>
      ) : filterMot === 'todos' ? renderLista() : renderDetalheMotorista()}

      {showModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className={`bg-white rounded-2xl shadow-xl w-full ${(freteCriadoId || chamadaSemMotorista) ? 'max-w-5xl' : 'max-w-2xl'} overflow-hidden max-h-[90vh] flex flex-col`}>
            <div className="p-5 border-b border-gray-100 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-800"><Truck size={20} className="inline mr-2 text-blue-600" />{etapaAtualId === 'pos' && chamadaSemMotorista && !freteCriadoId ? 'Chamar motoristas' : freteCriadoId && etapaAtualId === 'pos' ? 'Frete criado' : freteCriadoId ? 'Revisar frete criado' : editingFrete ? 'Editar Frete' : 'Novo Frete'}</h3>
              <button onClick={() => setShowModal(false)} className="p-2 hover:bg-gray-100 rounded-lg transition-colors"><X size={18} /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4">
              {editingFrete && (() => {
                const d = detalheFrete || editingFrete;
                const h = d.historico || {};
                const moeda = (v: any) => v != null && v !== '' ? Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : null;
                const dataHora = (v: any) => v ? new Date(v).toLocaleString('pt-BR') : null;
                const linhas: Array<[string, any]> = [
                  ['Cliente/embarcador', d.cliente_contratante || h.chamada?.cliente_contratante],
                  ['Carga', d.carga_descricao || h.chamada?.carga_descricao],
                  ['Origem/coleta', d.origem], ['Destino exato', d.destino],
                  ['Peso', d.toneladas ? `${d.toneladas} t` : (h.chamada?.peso_total_kg ? `${Number(h.chamada.peso_total_kg) / 1000} t` : null)],
                  ['Caminhões', h.chamada?.caminhoes_necessarios],
                  ['Valor total', moeda(d.valor_frete)], ['Valor por tonelada', moeda(d.valor_tonelada)],
                  ['Motorista', d.motoristas?.usuarios?.nome], ['Placa', d.placa],
                  ['Status', d.status],
                  ['Lançado por', h.lancado_por_nome], ['Lançado em', dataHora(d.criado_em)],
                  ['Observação do Comercial', d.observacao_lancamento || h.chamada?.observacao_lancamento],
                  ['Aprovação', d.aprovacao_status],
                  ['Decidido por', h.decidido_por_nome], ['Decidido em', dataHora(d.aprovacao_decidida_em)],
                  ['Observação do gestor', d.aprovacao_observacao],
                  ['Motivo da recusa', d.aprovacao_motivo_recusa],
                  ['Chamada', h.chamada ? `${h.chamada.status} · ${h.chamada.aceitos} aceito(s) · ${h.chamada.aguardando} aguardando · ${h.chamada.recusados} recusado(s)` : null],
                  ['Validade da chamada', dataHora(h.chamada?.expires_at)],
                  ['Inserção manual', h.insercao_manual ? `${h.insercao_manual.caminho === 'apos_duas_expiradas' ? 'Após duas chamadas expiradas sem resposta (ciência ao gestor)' : h.insercao_manual.caminho === 'imediato_com_gestor' ? 'Imediata, com aprovação do gestor' : h.insercao_manual.caminho || 'Registrada'}${h.insercao_manual.motivo ? ` · Motivo: ${h.insercao_manual.motivo}` : ''}${h.insercao_manual.tentativas_expiradas_sem_resposta != null ? ` · Tentativas expiradas: ${h.insercao_manual.tentativas_expiradas_sem_resposta}` : ''}` : null],
                  ['Distância estimada', d.rota_estimativa?.distancia_km ? `${d.rota_estimativa.distancia_km} km` : null],
                  ['Pedágio estimado', moeda(d.rota_estimativa?.pedagio)],
                ].filter(([, v]) => v != null && v !== '') as Array<[string, any]>;
                return (
                  <section aria-label="Detalhes e histórico do frete" className="rounded-xl border border-gray-200 bg-gray-50 p-3">
                    <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-600">Detalhes e histórico do frete</h4>
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                      {linhas.map(([rotulo, valor]) => (
                        <div key={rotulo} className="flex justify-between gap-2">
                          <dt className="text-gray-500">{rotulo}</dt>
                          <dd className="text-right font-medium text-gray-800">{String(valor)}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                );
              })()}
              {ehNovoFrete && (
                <IndicadorEtapasNovoFrete
                  etapas={etapasNovoFrete}
                  etapaAtual={Math.min(etapaNovoFrete, etapasNovoFrete.length - 1)}
                  onIrEtapa={setEtapaNovoFrete}
                />
              )}
              {ehNovoFrete && erroNovoFrete && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{erroNovoFrete}</div>
              )}
              {(freteCriadoId || chamadaSemMotorista) && etapaAtualId === 'pos' && (
                <PosCriacaoFrete
                  freteId={freteCriadoId || undefined}
                  podeChamar={canCreateFreight}
                  podeFiscal={podeFiscalNovoFrete && !!freteCriadoId}
                  onChamadaCriada={() => { setChamadaFinalFeita(true); setErroNovoFrete(''); }}
                  iniciaisChamada={{
                    origem: formData.origem || '',
                    destino: formData.destino || '',
                    pesoToneladas: formData.toneladas || '',
                    valorPorCaminhao: formData.modalidade_calculo === 'por_tonelada' ? String(formData.valor_tonelada || '') : formData.modalidade_calculo === 'valor_fixo' ? String(formData.valor_frete || '') : '',
                    modalidadeValor: formData.modalidade_calculo === 'por_tonelada' ? 'valor_por_tonelada' : 'valor_fixo_caminhao',
                    clienteContratante: formData.cliente_contratante || '',
                    observacao: formData.observacao_lancamento || '',
                    carga: formData.carga_descricao || '',
                    equipamento: formData.equipamento || '',
                  }}
                />
              )}
              {mostrarEtapa('rota') && (<>
              {ehNovoFrete && (
                <div className="relative">
                  <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Motorista (opcional)</label>
                  <input
                    type="text"
                    value={motoristaAberto ? buscaMotorista : motoristaSelecionadoLabel}
                    onChange={e => setBuscaMotorista(e.target.value)}
                    onFocus={() => { setMotoristaAberto(true); setBuscaMotorista(''); }}
                    onBlur={() => setMotoristaAberto(false)}
                    placeholder="Opcional — ou deixe para chamar no final..."
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500"
                  />
                  {motoristaAberto && (
                    <ul className="absolute z-20 mt-1 w-full max-h-56 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                      {listaMotoristasModal.length === 0 ? (
                        <li className="px-3 py-2 text-sm text-gray-400">Nenhum motorista encontrado</li>
                      ) : (
                        listaMotoristasModal.map(m => (
                          <li
                            key={m.uid}
                            onMouseDown={() => { setFormData(prev => ({ ...prev, motorista_id: m.uid })); setMotoristaAberto(false); setBuscaMotorista(''); }}
                            className="px-3 py-2 text-sm hover:bg-blue-50 cursor-pointer"
                          >
                            {m.nome} - {m.placa}{' '}
                            <span className={`ml-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${disponibilidadeMotorista(m).cls}`}>{disponibilidadeMotorista(m).rotulo}</span>
                          </li>
                        ))
                      )}
                    </ul>
                  )}
                  {!formData.motorista_id && (
                    <p className="mt-1 text-xs text-gray-500">Sem motorista aqui, no final você chama quem estiver disponível: um aceita no frete simples ou vários aceitam no lote.</p>
                  )}
                  {formData.motorista_id && motoristaSelecionadoModal && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${disponibilidadeMotorista(motoristaSelecionadoModal).cls}`}>{disponibilidadeMotorista(motoristaSelecionadoModal).rotulo}</span>
                      <button type="button" onClick={() => { setFormData(prev => ({ ...prev, motorista_id: '' })); setBuscaMotorista(''); }} className="font-bold text-red-700 hover:underline">Retirar motorista</button>
                      <span className="text-xs text-gray-500">Para incluir outro, digite e selecione acima.</span>
                    </div>
                  )}
                </div>
              )}
              {legadoIncompativelModal && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <div className="flex items-start">
                    <AlertTriangle size={14} className="mr-1.5 mt-0.5 shrink-0 text-amber-700" />
                    <div>
                      <p className="font-bold">Dado legado incompatível com regras atuais</p>
                      <p className="mt-1">Este frete foi criado antes dos limites operacionais atuais. Não altere o valor sem confirmar o dado comercial correto.</p>
                    </div>
                  </div>
                </div>
              )}
              {financeiroReadOnly && freteTonKmIncompativelAtual(editingFrete) && (
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700">
                  Frete finalizado ou cancelado: dados financeiros ficam somente leitura e não podem ser corrigidos por este fluxo.
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                {rotaEstimativa && !editingFrete && (<div className="col-span-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900">Estimativa da Mesa de Frete: <b>{rotaEstimativa.distance_km ?? '—'} km</b>{rotaEstimativa.duration_minutes ? <> · {Math.floor(rotaEstimativa.duration_minutes/60)}h {rotaEstimativa.duration_minutes%60}min</> : null}{rotaEstimativa.cost?.estimated_route_cost != null ? <> · custo estimado <b>{Number(rotaEstimativa.cost.estimated_route_cost).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})}</b>{rotaEstimativa.cost.partial ? ' (parcial)' : ''}</> : null} · fonte {rotaEstimativa.provider || rotaEstimativa.route_source}. Será salva junto ao frete.</div>)}
                <CampoLocalAutocomplete id="frete-origem" rotulo="Origem *" valor={formData.origem} placeholder="Cidade, povoado, sítio ou fazenda" inputCls="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" labelCls="block text-xs font-bold text-gray-600 uppercase mb-1" ajuda={null} aoDigitar={(t) => setFormData({...formData, origem: t})} />
                <div className="col-span-2">
                  <label className="block text-xs font-bold text-gray-600 uppercase mb-1" htmlFor="frete-cliente">Cliente/embarcador contratante (opcional)</label>
                  <input id="frete-cliente" type="text" list="frete-clientes-anteriores" autoComplete="off"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500"
                    placeholder="Quem está comprando o serviço — ex.: Fazenda Boa Vista"
                    value={formData.cliente_contratante || ''}
                    onChange={e => setFormData({...formData, cliente_contratante: e.target.value})} />
                  <datalist id="frete-clientes-anteriores">
                    {[...new Set((fretes || []).map((x: any) => (typeof x?.cliente_contratante === 'string' ? x.cliente_contratante.trim() : '')).filter(Boolean))].slice(0, 50).map((nome: string) => <option key={nome} value={nome} />)}
                  </datalist>
                </div>
                                <div>
                  <label className="block text-xs font-bold text-gray-600 uppercase mb-1" htmlFor="frete-carga">Carga (opcional)</label>
                  <input id="frete-carga" type="text" autoComplete="off" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" placeholder="Ex.: soja a granel" value={formData.carga_descricao || ''} onChange={e => setFormData({...formData, carga_descricao: e.target.value})} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-600 uppercase mb-1" htmlFor="frete-equipamento">Equipamento / tipo de carreta (opcional)</label>
                  <select id="frete-equipamento" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500" value={formData.equipamento || ''} onChange={e => setFormData({...formData, equipamento: e.target.value})}>
                    <option value="">Qualquer equipamento</option>
                    <option value="graneleiro">Graneleiro</option>
                    <option value="basculante">Basculante</option>
                    <option value="baú">Baú</option>
                    <option value="sider">Sider</option>
                    <option value="tanque">Tanque</option>
                    <option value="plataforma">Plataforma</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-bold text-gray-600 uppercase mb-1" htmlFor="frete-observacao-gestor">Observação para o gestor (opcional)</label>
                  <textarea id="frete-observacao-gestor" rows={2} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" placeholder="Ex.: cliente pede coleta só após as 7h" value={formData.observacao_lancamento || ''} onChange={e => setFormData({...formData, observacao_lancamento: e.target.value})} />
                </div>
                <CampoLocalAutocomplete id="frete-destino" rotulo="Destino *" valor={formData.destino} placeholder="Cidade, povoado, sítio ou fazenda" inputCls="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" labelCls="block text-xs font-bold text-gray-600 uppercase mb-1" ajuda={null} aoDigitar={(t) => setFormData({...formData, destino: t})} />
              </div>
              {!editingFrete && (
                <MapaVivoEstradas origem={formData.origem || ''} destino={formData.destino || ''} />
              )}
              {!editingFrete && (
                <details className="rounded-xl border border-green-200 bg-green-50/50 p-3">
                  <summary className="cursor-pointer text-sm font-bold text-green-900">Estimar rota (opcional)</summary>
                  <RotaInteligente
                    origemInicial={formData.origem || ''}
                    destinoInicial={formData.destino || ''}
                    onEstimate={(e: any) => {
                      setRotaEstimativa(e);
                      if (e?.origin || e?.destination) {
                        setFormData((prev: any) => ({ ...prev, origem: e.origin || prev.origem, destino: e.destination || prev.destino }));
                      }
                    }}
                  />
                </details>
              )}
              </>)}
              {mostrarEtapa('documentos') && podeFiscalNovoFrete && ehNovoFrete && (
                <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 space-y-3">
                  <div>
                    <label className="text-xs font-bold text-gray-700 uppercase flex items-center">
                      <FileText size={15} className="mr-1.5 text-green-700" />Documentos fiscais
                    </label>
                    <p className="text-xs text-gray-500 mt-1">Opcional. Você também pode anexar depois no detalhe do frete.</p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-[140px_minmax(0,1fr)] gap-2">
                    <select
                      value={tipoDocumentoNovoFrete}
                      onChange={e => setTipoDocumentoNovoFrete(e.target.value as TipoDocumentoFrete)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500"
                    >
                      <option value="cte">CT-e</option>
                      <option value="mdfe">MDF-e</option>
                      <option value="nfe">NF-e</option>
                      <option value="outro">Outro</option>
                    </select>
                    <div>
                      <input
                        ref={documentoNovoFreteInputRef}
                        type="file"
                        accept="application/pdf,application/xml,text/xml,image/jpeg,image/png,image/webp"
                        onChange={e => adicionarDocumentoNovoFrete(e.target.files?.[0] || null)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => documentoNovoFreteInputRef.current?.click()}
                        className="w-full inline-flex items-center justify-center rounded-lg border border-green-200 bg-white px-3 py-2 text-sm font-bold text-green-700 hover:bg-green-50"
                      >
                        <Upload size={16} className="mr-2" />Adicionar documento
                      </button>
                    </div>
                  </div>
                  {documentosNovoFrete.length === 0 ? (
                    <p className="text-xs text-gray-400">Nenhum documento selecionado.</p>
                  ) : (
                    <ul className="space-y-2">
                      {documentosNovoFrete.map(doc => (
                        <li key={doc.id} className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-semibold text-gray-700 truncate">{doc.file.name}</p>
                            <p className="text-gray-500">{rotuloTipoDoc(doc.tipo)} · {(doc.file.size / 1024 / 1024).toFixed(2)} MB</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => removerDocumentoNovoFrete(doc.id)}
                            className="shrink-0 p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded"
                            aria-label="Remover documento"
                            title="Remover documento"
                          >
                            <X size={16} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[11px] text-gray-500">PDF, XML, JPG, PNG ou WebP, até 15 MB por arquivo.</p>
                </div>
              )}
              {mostrarEtapa('valores') && (<>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">Modalidade de Cálculo</label>
                  <select disabled={financeiroReadOnly} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.modalidade_calculo} onChange={e => setFormData({...formData, modalidade_calculo: e.target.value})}>
                    <option value="valor_fixo">Valor fixo</option>
                    <option value="por_tonelada">Valor por tonelada</option>
                    <option value="tonelada_km">Tonelada / km</option>
                  </select>
                </div>
                <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">Data</label><input type="date" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" value={formData.data} onChange={e => setFormData({...formData, data: e.target.value})} /></div>
              </div>
              {formData.modalidade_calculo === 'por_tonelada' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Toneladas *</label>
                      <input disabled={financeiroReadOnly} type="number" step="0.001" min="0" max={TONELADAS_MAX} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.toneladas} onChange={e => setFormData({...formData, toneladas: e.target.value})} placeholder="Ex.: 30" />
                      <p className="text-[10px] text-gray-400 mt-0.5">Peso da carga neste caminhão, até {TONELADAS_MAX} t.</p>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Valor por Tonelada (R$/t) *</label>
                      <input disabled={financeiroReadOnly} type="number" step="0.01" min="0" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.valor_tonelada} onChange={e => setFormData({...formData, valor_tonelada: e.target.value})} placeholder="Ex.: 95,50" />
                      <p className="text-[10px] text-gray-400 mt-0.5">Valor fechado por tonelada, sem depender do km.</p>
                    </div>
                  </div>
                  {sanidadeFreteErro ? (
                    <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 flex items-start">
                      <AlertTriangle size={14} className="mr-1.5 mt-0.5 shrink-0" />
                      <span>{sanidadeFreteErro}</span>
                    </div>
                  ) : (
                    <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
                      {Number(formData.toneladas) > 0 && Number(formData.valor_tonelada) > 0 ? (
                        <span><b>Valor do frete:</b> {formatCurrency(Math.round(Number(formData.toneladas) * Number(formData.valor_tonelada) * 100) / 100)} <span className="text-blue-500">({formData.toneladas} t × {formatCurrency(Number(formData.valor_tonelada))}/t)</span></span>
                      ) : (
                        <span>Informe toneladas e valor por tonelada para ver o valor do frete.</span>
                      )}
                    </div>
                  )}
                </>
              ) : formData.modalidade_calculo === 'tonelada_km' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Toneladas *</label>
                      <input disabled={financeiroReadOnly} type="number" step="0.001" min="0" max={TONELADAS_MAX} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.toneladas} onChange={e => setFormData({...formData, toneladas: e.target.value})} placeholder="Ex.: 30" />
                      <p className="text-[10px] text-gray-400 mt-0.5">Peso da carga, até {TONELADAS_MAX} t.</p>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Valor por Tonelada/km (R$/t·km) *</label>
                      <input disabled={financeiroReadOnly} type="number" step="0.0001" min="0" className={`w-full border rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed ${valorTonKmForaLimiteModal ? 'border-amber-400 bg-amber-50' : 'border-gray-200'}`} value={formData.valor_tonelada_km} onChange={e => setFormData({...formData, valor_tonelada_km: e.target.value})} placeholder="Ex.: 0,20" />
                      <p className="text-[10px] text-gray-400 mt-0.5">Valor por tonelada a cada km. Ex.: 0,20 = R$ 0,20.</p>
                    </div>
                  </div>
                  {(() => {
                    // Prévia do valor: toneladas × (km_final − km_inicial) × valor_tonelada_km.
                    // Só exibe o total quando há KM final > inicial; senão orienta que o valor
                    // será calculado na finalização. Espelha a regra do backend (utils/calculoFrete).
                    const ton = Number(formData.toneladas);
                    const vtk = Number(formData.valor_tonelada_km);
                    const kmIni = Number(formData.km_inicial);
                    const kmFim = Number(formData.km_final);
                    const temInsumos = ton > 0 && vtk > 0;
                    const kmTotal = (Number.isFinite(kmIni) && Number.isFinite(kmFim) && kmFim > kmIni) ? kmFim - kmIni : null;
                    // Erro de sanidade tem prioridade: caixa vermelha explicando o problema
                    // (escala do valor por t·km, toneladas, ordem de KM ou valor total previsto).
                    if (sanidadeFreteErro) {
                      return (
                        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 flex items-start">
                          <AlertTriangle size={14} className="mr-1.5 mt-0.5 shrink-0" />
                          <span>{sanidadeFreteErro}</span>
                        </div>
                      );
                    }
                    return (
                      <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
                        {temInsumos && kmTotal !== null ? (
                          <span><b>Valor previsto:</b> {formatCurrency(Math.round(ton * kmTotal * vtk * 100) / 100)} <span className="text-blue-500">({ton} t × {kmTotal.toLocaleString()} km × {formatCurrency(vtk)})</span></span>
                        ) : (
                          <span>O valor será calculado na finalização, quando o KM final for informado (valor = toneladas × km rodado × valor por tonelada/km).</span>
                        )}
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Valor do Frete *</label>
                    <CampoValorReais disabled={financeiroReadOnly} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" valor={formData.valor_frete} aoMudar={(v) => setFormData({...formData, valor_frete: v})} placeholder="0,00" />
                    {sanidadeFreteErro && (
                      <p className="text-[11px] text-red-600 mt-1 flex items-start"><AlertTriangle size={12} className="mr-1 mt-0.5 shrink-0" />{sanidadeFreteErro}</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Peso total (toneladas, opcional)</label>
                    <input type="number" step="0.001" min="0" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500" value={formData.toneladas} onChange={e => setFormData({...formData, toneladas: e.target.value})} placeholder="Ex.: 50" />
                    <p className="text-[10px] text-gray-400 mt-0.5">Usado para calcular caminhões na chamada final.</p>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">KM Inicial {editingFrete && editingFrete.status === 'pendente' && !editingFrete.foto_odometro_inicial_path ? '*' : '(opcional)'}</label><input disabled={financeiroReadOnly} type="number" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.km_inicial} onChange={e => setFormData({...formData, km_inicial: e.target.value})} placeholder="0" /></div>
                <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">KM Final</label><input disabled={financeiroReadOnly} type="number" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={formData.km_final} onChange={e => setFormData({...formData, km_final: e.target.value})} placeholder="0" /></div>
              </div>
              {correcaoFinanceiraNecessaria && STATUS_CORRECAO_FINANCEIRA.has(editingFrete?.status) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <label className="block text-xs font-bold text-amber-900 uppercase mb-1">Motivo da correção financeira *</label>
                  <textarea
                    value={correcaoFinanceiraReason}
                    onChange={e => setCorrecaoFinanceiraReason(e.target.value)}
                    className="w-full min-h-[80px] resize-y rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500"
                    placeholder="Descreva a fonte e o motivo da correção."
                  />
                  <p className="mt-1 text-[11px] text-amber-800">A correção será gravada com auditoria e sem sugestão automática de conversão.</p>
                </div>
              )}
              <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3 space-y-2">
                <label className="text-xs font-bold text-blue-800 uppercase flex items-center">
                  <Camera size={15} className="mr-1.5" />Foto do odômetro inicial {editingFrete?.foto_odometro_inicial_path ? '(substituir)' : (editingFrete && editingFrete.status === 'pendente' ? '*' : '(opcional)')}
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={e => selecionarFotoInicial(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-3 file:py-2 file:font-bold file:text-white hover:file:bg-blue-700"
                />
                {fotoInicialPreview ? (
                  <img src={fotoInicialPreview} alt="Prévia do odômetro inicial" className="h-32 w-full rounded-lg object-cover border border-blue-100" />
                ) : editingFrete?.foto_odometro_inicial_path ? (
                  <p className="text-xs font-medium text-green-700">Foto inicial já enviada.</p>
                ) : (
                  <p className="text-xs text-blue-700">{editingFrete && editingFrete.status === 'pendente'
                    ? 'Obrigatória para ativar este frete pendente. JPEG, PNG ou WebP, até 10 MB.'
                    : 'Opcional. O frete nasce ativo; o motorista registra o odômetro no app quando necessário. JPEG, PNG ou WebP, até 10 MB.'}</p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">Quem Recebeu</label>
                  <select className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500 disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed" value={isAutonomoNoModal ? 'motorista' : formData.quem_recebeu} disabled={isAutonomoNoModal} onChange={e => setFormData({...formData, quem_recebeu: e.target.value})}>
                    <option value="proprietario">Proprietário</option><option value="motorista">Motorista</option>
                  </select>
                </div>
                {editingFrete && (
                  <div><label className="block text-xs font-bold text-gray-600 uppercase mb-1">Status</label>
                    <select className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-blue-500" value={formData.status} onChange={e => setFormData({...formData, status: e.target.value})}>
                      <option value="pendente">Pendente — aguardando foto inicial</option><option value="ativo">Ativo</option><option value="finalizado">Finalizado</option><option value="cancelado">Cancelado</option>
                    </select>
                  </div>
                )}
              </div>
              </>)}
              {ehNovoFrete && etapaAtualId === 'revisao' && (
                <div className="space-y-3">
                  <p className="text-sm text-gray-600">{formData.motorista_id ? <>Confira tudo antes de salvar. Ao salvar, o frete é criado e só então você pode chamar os motoristas{podeFiscalNovoFrete ? ' e gerar os documentos fiscais' : ''}.</> : <>Confira tudo. Sem motorista definido, ao continuar você chama quem estiver disponível — um aceita no frete simples ou vários no lote — e o frete nasce no aceite.</>}</p>
                  {[
                    { etapa: 0, titulo: 'Motorista e rota', linhas: [
                      ['Motorista', motoristaSelecionadoLabel || 'A definir na chamada final'],
                      ['Cliente/embarcador', formData.cliente_contratante?.trim() || 'Não informado'],
                      ['Carga', formData.carga_descricao?.trim() || 'Não informada'],
                      ['Equipamento', formData.equipamento || 'Qualquer'],
                      ['Observação para o gestor', formData.observacao_lancamento?.trim() || 'Nenhuma'],
                      ['Origem', formData.origem || '—'],
                      ['Destino', formData.destino || '—'],
                      ...(rotaEstimativa ? [['Estimativa', `${rotaEstimativa.distance_km ?? '—'} km${rotaEstimativa.cost?.estimated_route_cost != null ? ` · ${Number(rotaEstimativa.cost.estimated_route_cost).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}`]] : []),
                    ] },
                    { etapa: 1, titulo: 'Valores e detalhes', linhas: [
                      ['Modalidade', formData.modalidade_calculo === 'por_tonelada' ? 'Valor por tonelada' : formData.modalidade_calculo === 'tonelada_km' ? 'Tonelada / km' : 'Valor fixo'],
                      ...(formData.modalidade_calculo === 'valor_fixo'
                        ? [['Valor do frete', formatCurrency(Number(formData.valor_frete) || 0)], ['Peso total', formData.toneladas ? `${formData.toneladas} t` : 'Não informado']]
                        : [['Toneladas', `${formData.toneladas || '—'} t`], [formData.modalidade_calculo === 'por_tonelada' ? 'Valor por tonelada' : 'Valor por tonelada/km', formatCurrency(Number(formData.modalidade_calculo === 'por_tonelada' ? formData.valor_tonelada : formData.valor_tonelada_km) || 0)]]),
                      ['Data', formData.data || '—'],
                      ['KM inicial', formData.km_inicial || '—'],
                      ['Quem recebe', isAutonomoNoModal || formData.quem_recebeu === 'motorista' ? 'Motorista' : 'Proprietário'],
                      ['Foto do odômetro', fotoInicial ? fotoInicial.name : 'Não anexada'],
                    ] },
                    ...(podeFiscalNovoFrete ? [{ etapa: 2, titulo: 'Documentos fiscais', linhas: [
                      ['Documentos anexados', documentosNovoFrete.length ? documentosNovoFrete.map((d) => `${rotuloTipoDoc(d.tipo)}: ${d.file.name}`).join('; ') : 'Nenhum (pode gerar depois de salvar)'],
                    ] }] : []),
                  ].map((bloco) => (
                    <div key={bloco.titulo} className="rounded-xl border border-gray-200 bg-gray-50/70 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <h4 className="text-sm font-bold text-gray-800">{bloco.titulo}</h4>
                        <button type="button" onClick={() => setEtapaNovoFrete(bloco.etapa)} className="text-xs font-bold text-green-700 hover:underline">Editar</button>
                      </div>
                      <dl className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
                        {bloco.linhas.map(([rotulo, valor]) => (
                          <div key={rotulo} className="flex gap-2"><dt className="font-semibold text-gray-500">{rotulo}:</dt><dd className="text-gray-800">{valor}</dd></div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="p-5 pt-0 flex justify-end gap-3">
              {(freteCriadoId || chamadaSemMotorista) && etapaAtualId === 'pos' ? (
                <>
                  <button onClick={() => setEtapaNovoFrete(Math.max(0, etapaNovoFrete - 1))} className="px-4 py-2 text-sm font-bold text-gray-700 border border-gray-200 rounded-lg hover:bg-gray-100 transition-colors">Voltar e revisar</button>
                  <button
                    onClick={() => {
                      if (chamadaSemMotorista && !freteCriadoId && !chamadaFinalFeita) {
                        setErroNovoFrete('Sem motorista definido, a chamada final é obrigatória: chame os motoristas (um no simples, vários no lote) ou volte e escolha um motorista.');
                        return;
                      }
                      setShowModal(false);
                    }}
                    disabled={chamadaSemMotorista && !freteCriadoId && !chamadaFinalFeita}
                    title={chamadaSemMotorista && !freteCriadoId && !chamadaFinalFeita ? 'Chame os motoristas para concluir' : undefined}
                    className="px-4 py-2 text-sm font-bold bg-green-700 text-white rounded-lg hover:bg-green-800 transition-colors flex items-center disabled:opacity-50 disabled:cursor-not-allowed">
                    <Check size={18} className="mr-2" />{chamadaSemMotorista && !freteCriadoId && !chamadaFinalFeita ? 'Chame para concluir' : 'Concluir'}
                  </button>
                </>
              ) : ehNovoFrete ? (
                <>
                  <button onClick={() => setShowModal(false)} className="px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">Cancelar</button>
                  {etapaNovoFrete > 0 && (
                    <button onClick={() => setEtapaNovoFrete((e) => Math.max(0, e - 1))} className="px-4 py-2 text-sm font-bold text-gray-700 border border-gray-200 rounded-lg hover:bg-gray-100 transition-colors">Voltar</button>
                  )}
                  {etapaAtualId === 'revisao' ? (
                    <button onClick={handleSave} disabled={salvarDesabilitado} title={sanidadeFreteErro || undefined} className="px-4 py-2 text-sm font-bold bg-green-700 text-white rounded-lg hover:bg-green-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center">
                      <Check size={18} className="mr-2" />{isSubmitting ? 'Salvando...' : freteCriadoId ? 'Salvar alterações e voltar a chamar' : formData.motorista_id ? 'Salvar e criar frete' : 'Continuar para chamar motoristas'}
                    </button>
                  ) : (
                    <button onClick={avancarEtapaNovoFrete} className="px-4 py-2 text-sm font-bold bg-green-700 text-white rounded-lg hover:bg-green-800 transition-colors flex items-center">
                      Continuar<ChevronRight size={18} className="ml-1" />
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button onClick={() => setShowModal(false)} className="px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">Cancelar</button>
                  <button onClick={handleSave} disabled={salvarDesabilitado} title={sanidadeFreteErro || (motivoCorrecaoInvalido ? 'Informe o motivo da correção financeira.' : undefined)} className="px-4 py-2 text-sm font-bold bg-green-700 text-white rounded-lg hover:bg-green-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center">
                    <Check size={18} className="mr-2" />{textoBotaoSalvar}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showAddModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-5 border-b flex justify-between items-center bg-gray-50">
              <h3 className="font-bold text-gray-800 uppercase text-xs tracking-widest">Lançar Novo Registro</h3>
              <button onClick={() => setShowAddModal(null)} className="text-gray-400 hover:text-gray-600 p-1 hover:bg-gray-100 rounded-lg"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-5 text-gray-700">
              <div>
                <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">Categoria</label>
                <select className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none bg-white font-semibold focus:border-blue-500 transition-colors" value={showAddModal} onChange={e => setShowAddModal(e.target.value as any)}>
                  <option value="despesa">Despesa (Almoço, Pedágio...)</option>
                  <option value="manutencao">Manutenção (Peças, Oficina...)</option>
                  <option value="abastecimento">Abastecimento</option>
                  <option value="vale">Vale / Adiantamento</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">Descrição / Posto</label>
                <input type="text" className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none focus:border-blue-500 transition-colors" placeholder={showAddModal === 'abastecimento' ? 'Nome do Posto' : 'Ex: Peças Motor'} onChange={e => setNewItemData({...newItemData, [showAddModal === 'abastecimento' ? 'posto' : 'descricao']: e.target.value})} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">{showAddModal === 'abastecimento' ? 'Litros' : 'Valor (R$)'}</label>
                  <input type="number" className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none focus:border-blue-500 transition-colors" placeholder="0.00" onChange={e => setNewItemData({...newItemData, [showAddModal === 'abastecimento' ? 'litros' : 'valor']: e.target.value})} />
                </div>
                {showAddModal === 'abastecimento' && (
                  <div>
                    <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">Valor Total</label>
                    <input type="number" className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none focus:border-blue-500 transition-colors" placeholder="0.00" onChange={e => setNewItemData({...newItemData, valorTotal: e.target.value})} />
                  </div>
                )}
              </div>
              {showAddModal === 'abastecimento' && (
                <div>
                  <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">Observação *</label>
                  <input type="text" className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none focus:border-blue-500 transition-colors" placeholder="Ex.: tanque cheio, diesel S10" value={newItemData.observacao || ''} onChange={e => setNewItemData({...newItemData, observacao: e.target.value})} />
                </div>
              )}
              <div>
                <label className="text-[10px] font-bold text-gray-400 uppercase ml-1 block mb-1.5">Quem Pagou?</label>
                <select className="w-full border-2 border-gray-100 rounded-xl p-3 outline-none bg-white focus:border-blue-500 transition-colors" onChange={e => setNewItemData({...newItemData, quemPagou: e.target.value})}>
                  <option value="proprietario">Proprietário (Empresa)</option>
                  <option value="motorista">Motorista (Para Reembolso)</option>
                </select>
              </div>
            </div>
            <div className="p-5 bg-gray-50 flex justify-end space-x-3 border-t">
              <button onClick={() => setShowAddModal(null)} className="px-5 py-2.5 font-bold text-gray-600 hover:text-gray-700 transition-colors">Cancelar</button>
              <button onClick={handleAddItem} disabled={savingItem} className="px-8 py-2.5 bg-green-700 text-white rounded-xl font-bold shadow-lg shadow-green-200 hover:bg-green-800 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed">{savingItem ? 'Lançando...' : 'Lançar Registro'}</button>
            </div>
          </div>
        </div>
      )}

      {showFinalizarModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden max-h-[90vh] flex flex-col">
            <div className="shrink-0 px-6 pt-5 pb-3 flex flex-col items-center text-center space-y-2 border-b border-gray-100">
              <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center">
                <Check size={24} className="text-green-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-800">Confirmar Finalização do Frete</h3>
              <p className="text-xs text-gray-500">Confira o resumo antes de finalizar.</p>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
              <div className="bg-gray-50 rounded-xl p-3 space-y-2">
                {isAutonomo ? (
                  // PR-G1: autônomo não usa comissão — resumo do modal = Faturamento − Gastos.
                  // Espelha o card "Balanço Atual"; reusa opTotalFretes/autGastos/autResultado.
                  <>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Em andamento (previsto):</span>
                      <span className="font-bold text-gray-800">{formatCurrency(opTotalFretes)}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Gastos (desp. + abast. + vales):</span>
                      <span className="font-bold text-red-600">{formatCurrency(autGastos)}</span>
                    </div>
                    <div className="border-t border-gray-200 pt-3 flex justify-between text-base font-extrabold">
                      <span className="text-gray-700">Resultado:</span>
                      <span className={autResultado >= 0 ? 'text-green-600' : 'text-red-600'}>{formatCurrency(Math.abs(autResultado))}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Em andamento (previsto):</span>
                      <span className="font-bold text-gray-800">{formatCurrency(opTotalFretes)}</span>
                    </div>
                    {!isAutonomo && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">Comissão ({selectedMotorista?.comissao != null && !Number.isNaN(Number(selectedMotorista.comissao)) ? `${selectedMotorista.comissao}%` : 'Não informada'}):</span>
                        <span className="font-bold text-blue-600">{formatCurrency(opComissao)}</span>
                      </div>
                    )}
                    <div className="border-t border-gray-200 pt-2">
                      <p className="text-xs text-gray-400 font-medium mb-2">Despesas</p>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">Desp./Abast.:</span>
                        <span className="font-bold text-orange-600">{formatCurrency(opDespMot + opAbastMot)}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">Vales:</span>
                        <span className="font-bold text-red-600">{formatCurrency(opValesOwner)}</span>
                      </div>
                    </div>
                    <div className="border-t border-gray-200 pt-3 flex justify-between text-base font-extrabold">
                      <span className="text-gray-700">Saldo Líquido:</span>
                      <span className={opSaldoLiquido >= 0 ? 'text-green-600' : 'text-red-600'}>{formatCurrency(Math.abs(opSaldoLiquido))}</span>
                    </div>
                  </>
                )}
              </div>
              <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3 space-y-2 text-left">
                <div>
                  <p className="text-xs font-bold text-blue-800 uppercase">Frete</p>
                  <p className="text-sm font-semibold text-gray-800">{freteFinalizacao?.origem || '-'} → {freteFinalizacao?.destino || '-'}</p>
                  <p className="text-xs text-gray-500">KM inicial: {freteFinalizacao?.km_inicial ?? freteFinalizacao?.kmInicial ?? 'não informado'}</p>
                </div>
                {freteFinalizacao && !freteFinalizacao.foto_odometro_inicial_path && freteFinalizacao.modalidade_calculo !== 'tonelada_km' && (
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1 leading-snug">
                    <span className="font-bold">Legado:</span> frete criado antes do fluxo de odômetro. KM final e foto são opcionais.
                  </p>
                )}
                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase mb-1">KM Final {freteFinalizacao?.foto_odometro_inicial_path || freteFinalizacao?.modalidade_calculo === 'tonelada_km' ? '*' : '(opcional — legado)'}</label>
                  <input
                    type="number"
                    value={kmFinalizacao}
                    onChange={e => setKmFinalizacao(e.target.value)}
                    className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
                    placeholder="Informe o KM final"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-700 uppercase flex items-center">
                    <Camera size={15} className="mr-1.5" />Foto do odômetro final {freteFinalizacao?.foto_odometro_inicial_path ? '*' : '(legado)'}
                  </label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={e => selecionarFotoFinal(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-600 file:px-3 file:py-2 file:font-bold file:text-white hover:file:bg-blue-700"
                  />
                  {fotoFinalizacaoPreview ? (
                    <img src={fotoFinalizacaoPreview} alt="Prévia do odômetro final" className="h-32 w-full rounded-lg object-cover border border-blue-100" />
                  ) : freteFinalizacao?.foto_odometro_final_path ? (
                    <p className="text-xs font-medium text-green-700">Foto final já enviada.</p>
                  ) : (
                    <p className="text-xs text-blue-700">JPEG, PNG ou WebP, até 10 MB.</p>
                  )}
                </div>
              </div>
            </div>
            <div className="shrink-0 p-4 bg-gray-50 border-t flex justify-end space-x-3">
              <button onClick={() => { setShowFinalizarModal(false); setFreteFinalizacao(null); selecionarFotoFinal(null); }} disabled={finalizandoFrete} className="px-5 py-2.5 font-bold text-gray-600 hover:bg-gray-200 rounded-xl transition-all disabled:opacity-50">Cancelar</button>
              <button onClick={confirmFinalizarViagem} disabled={finalizandoFrete} className="px-6 py-2.5 bg-green-600 text-white font-bold rounded-xl shadow hover:bg-green-700 transition-all active:scale-95 flex items-center disabled:opacity-50">
                {finalizandoFrete ? <Upload size={18} className="mr-2 animate-pulse" /> : <Check size={18} className="mr-2" />}{finalizandoFrete ? 'Enviando...' : 'Confirmar Finalização'}
              </button>
            </div>
          </div>
        </div>
      )}

      {freteFotoPendente && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden max-h-[90vh] flex flex-col">
            <div className="shrink-0 px-6 pt-5 pb-3 flex flex-col items-center text-center space-y-2 border-b border-gray-100">
              <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center">
                <Camera size={24} className="text-amber-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-800">Foto do odômetro inicial pendente</h3>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3 text-sm text-gray-700">
              <p>
                {freteFotoPendente.frete?.status === 'pendente'
                  ? 'O frete foi salvo como pendente porque a foto do odômetro inicial não foi enviada.'
                  : 'O frete foi salvo, mas a foto do odômetro inicial não foi enviada.'}
              </p>
              <p className="text-xs text-gray-500">{freteFotoPendente.frete?.origem || '-'} → {freteFotoPendente.frete?.destino || '-'}</p>
              {freteFotoPendente.motivo && (
                <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1 leading-snug">Motivo: {freteFotoPendente.motivo}</p>
              )}
              <p className="text-xs text-gray-500">Reenvie a foto agora ou abra o frete pendente para enviá-la depois.</p>
            </div>
            <div className="shrink-0 p-4 bg-gray-50 border-t flex flex-col sm:flex-row justify-end gap-2">
              <button onClick={() => { const f = freteFotoPendente.frete; setFreteFotoPendente(null); openEditModal(f); }} disabled={reenviandoFotoInicial} className="px-4 py-2.5 font-bold text-gray-600 hover:bg-gray-200 rounded-xl transition-all disabled:opacity-50">Abrir frete pendente</button>
              <button onClick={reenviarFotoInicialPendente} disabled={reenviandoFotoInicial || !freteFotoPendente.foto} className="px-5 py-2.5 bg-green-600 text-white font-bold rounded-xl shadow hover:bg-green-700 transition-all active:scale-95 flex items-center justify-center disabled:opacity-50">
                {reenviandoFotoInicial ? <Upload size={18} className="mr-2 animate-pulse" /> : <Camera size={18} className="mr-2" />}{reenviandoFotoInicial ? 'Enviando...' : 'Reenviar foto agora'}
              </button>
            </div>
          </div>
        </div>
      )}

      {fretesParaFinalizar.length > 0 && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-5 border-b border-gray-100">
              <h3 className="text-lg font-bold text-gray-800"><Check size={20} className="inline mr-2 text-green-600" />Escolha o frete para finalizar</h3>
              <p className="text-xs text-gray-600 mt-1">Este motorista tem mais de um frete ativo. Selecione qual deseja finalizar.</p>
            </div>
            <div className="p-4 space-y-3 overflow-y-auto">
              {fretesParaFinalizar.map((f: any) => {
                const pend = fretePossuiPendencia(f.id);
                return (
                  <div key={f.id} className="border border-gray-200 rounded-xl p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-gray-800 truncate">{f.origem || '-'} → {f.destino || '-'}</p>
                      <div className="flex items-center gap-2 mt-1 flex-wrap">
                        <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${getStatusBadge(f.status)}`}>{f.status}</span>
                        <span className="text-sm font-bold text-blue-600">{formatCurrency(f.valorFrete ?? f.valor_frete)}</span>
                        {pend && <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-yellow-100 text-yellow-700">TEM PENDÊNCIA</span>}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        // Trava em camadas: aviso visual (label), guarda aqui, guarda em
                        // handleFinalizarFreteEspecifico e a trava final do backend (409).
                        if (pend) { alert('Este frete possui lançamentos pendentes. Aprove ou rejeite todos antes de finalizar.'); return; }
                        setFretesParaFinalizar([]);
                        handleFinalizarFreteEspecifico(f);
                      }}
                      className="shrink-0 px-3 py-2 bg-green-600 text-white font-bold rounded-lg text-sm shadow hover:bg-green-700 transition-all active:scale-95 flex items-center">
                      <Check size={16} className="mr-1" />Finalizar
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end">
              <button onClick={() => setFretesParaFinalizar([])} className="px-5 py-2.5 font-bold text-gray-600 hover:bg-gray-200 rounded-xl transition-all">Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-6 flex flex-col items-center text-center space-y-4">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center"><AlertTriangle size={32} className="text-red-600" /></div>
              <h3 className="text-xl font-bold text-gray-800">Cancelar Frete</h3>
              <p className="text-gray-600">Tem certeza que deseja cancelar o frete de <strong>{deleteTarget.origem} → {deleteTarget.destino}</strong>?</p>
              <p className="text-xs text-red-500 bg-red-50 p-3 rounded-xl w-full">⚠️ O frete será marcado como cancelado e ficará fora de todos os cálculos.</p>
            </div>
            <div className="p-4 bg-gray-50 border-t flex justify-end space-x-3">
              <button onClick={() => setDeleteTarget(null)} disabled={isDeleting} className="px-5 py-2.5 font-bold text-gray-600 hover:bg-gray-200 rounded-xl transition-all">Voltar</button>
              <button onClick={handleDelete} disabled={isDeleting} className="px-6 py-2.5 bg-red-600 text-white font-bold rounded-xl shadow hover:bg-red-700 transition-all active:scale-95 flex items-center disabled:opacity-50">
                <Trash2 size={18} className="mr-2" />{isDeleting ? 'Cancelando...' : 'Sim, Cancelar'}
              </button>
            </div>
          </div>
        </div>
      )}
      {modalAvisoEnvelope && (
        <div id="modal-aviso-envelope" role="dialog" aria-modal="true" aria-labelledby="titulo-aviso-envelope" className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-6 flex flex-col items-center text-center space-y-3">
              <div className={`w-14 h-14 rounded-full flex items-center justify-center ${
                modalAvisoEnvelope.status === 'LEGACY_NO_FORMAL_ENVELOPE'
                  ? 'bg-amber-100 text-amber-600'
                  : 'bg-blue-100 text-blue-600'
              }`}>
                {modalAvisoEnvelope.status === 'LEGACY_NO_FORMAL_ENVELOPE' ? (
                  <AlertTriangle size={28} />
                ) : (
                  <ShieldCheck size={28} />
                )}
              </div>
              <h3 id="titulo-aviso-envelope" className="text-lg font-bold text-gray-800">
                {modalAvisoEnvelope.status === 'LEGACY_NO_FORMAL_ENVELOPE'
                  ? 'Envelope Digital Indisponível (Frete Legado)'
                  : 'Envelope Digital Formal Pendente'}
              </h3>
              {modalAvisoEnvelope.origem && modalAvisoEnvelope.destino && (
                <p className="text-xs font-semibold text-gray-500 bg-gray-100 px-3 py-1 rounded-full">
                  {modalAvisoEnvelope.origem} → {modalAvisoEnvelope.destino}
                </p>
              )}
              <p className="text-sm text-gray-600 leading-relaxed">
                {modalAvisoEnvelope.status === 'LEGACY_NO_FORMAL_ENVELOPE'
                  ? 'Este frete foi encerrado anteriormente à vigência da chancela digital E3.8. Em conformidade com a política de governança, envelopes formais não são fabricados retroativamente.'
                  : 'O Envelope Digital Formal e seu selo criptográfico são gerados de forma imutável no encerramento da viagem. Para viagens em andamento, você pode gerar o Relatório de Fechamento Operacional.'}
              </p>
              <div className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-left">
                <p className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-600" />
                  Alternativa autorizada:
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  O <strong>Relatório de Fechamento de Frete</strong> consolida todos os dados operacionais, lançamentos e documentos disponíveis para este frete.
                </p>
              </div>
            </div>
            <div className="p-4 bg-gray-50 border-t flex flex-col sm:flex-row items-center justify-end gap-2">
              <button
                type="button"
                id="btn-fechar-aviso-envelope"
                onClick={() => setModalAvisoEnvelope(null)}
                className="w-full sm:w-auto px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-200 rounded-xl transition-all"
              >
                Fechar
              </button>
              <button
                type="button"
                id="btn-alternativa-fechamento"
                onClick={() => {
                  const id = modalAvisoEnvelope.freteId;
                  setModalAvisoEnvelope(null);
                  baixarPdfFechamento(id);
                }}
                className="w-full sm:w-auto px-4 py-2 bg-blue-600 text-white text-sm font-bold rounded-xl shadow-xs hover:bg-blue-700 transition-all flex items-center justify-center gap-1.5"
              >
                <Download size={15} />
                Baixar Relatório de Fechamento
              </button>
            </div>
          </div>
        </div>
      )}
      {modalErroReporting && (
        <div id="modal-erro-reporting" role="dialog" aria-modal="true" aria-labelledby="titulo-erro-reporting" className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-6 flex flex-col items-center text-center space-y-3">
              <div className="w-14 h-14 rounded-full flex items-center justify-center bg-rose-100 text-rose-600">
                <AlertTriangle size={28} />
              </div>
              <h3 id="titulo-erro-reporting" className="text-lg font-bold text-gray-800">
                {modalErroReporting.titulo}
              </h3>
              <p className="text-sm text-gray-600 leading-relaxed">
                {modalErroReporting.mensagem}
              </p>
            </div>
            <div className="p-4 bg-gray-50 border-t flex items-center justify-end">
              <button
                type="button"
                id="btn-fechar-erro-reporting"
                onClick={() => setModalErroReporting(null)}
                className="w-full sm:w-auto px-5 py-2.5 bg-gray-800 hover:bg-gray-900 text-white text-sm font-bold rounded-xl shadow-xs transition-all"
              >
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}
      <ArquivoPreviewModal arquivo={arquivoPreview} onClose={() => setArquivoPreview(null)} />
    </div>
  );
};
