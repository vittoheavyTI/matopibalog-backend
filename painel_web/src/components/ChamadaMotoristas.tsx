import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, MapPin, Megaphone, Plus, RefreshCw, Trash2, Truck, XCircle } from 'lucide-react';
import api, { newClientRequestId } from '../api';
import { usePermissions } from '../hooks/usePermissions';
import { empresaMesaExisteNaLista, empresaMesaInicial, persistirEmpresaMesa } from '../utils/empresaDeepLink';
import { ehLinkCurtoMaps, extrairCoordenadas, formatarCoordenadas } from '../utils/localizacaoColada';
import { MAPA_MESA_PADRAO, normalizarMapaMesa } from '../utils/mapaMesa';
import type { MapaMesaConfig } from '../utils/mapaMesa';
import { agruparCadeiasChamadas } from '../utils/cadeiaChamadas';
import type { TentativaHistorico } from '../utils/cadeiaChamadas';
import { CampoValorReais } from './CampoValorReais';
import { CampoLocalAutocomplete } from './CampoLocalAutocomplete';
import { MapaVivoEstradas } from './MapaVivoEstradas';

// Chamada de frete estilo Uber na Mesa de Frete: o operador informa a carga,
// o sistema calcula quantos caminhões são necessários a partir da capacidade
// das carretas vinculadas aos motoristas aprovados e ativos (todos já nascem
// ativados, sem seletor de disponibilidade no app) e, ao chamar, dispara
// ofertas para eles aceitarem no app (primeiros a confirmar ocupam as vagas).
// Capacidade e tipo de carreta vêm do cadastro da carreta/ativo da frota.
// Contrato: /freight-calls*.
type Candidato = {
  motorista_id: string;
  nome: string | null;
  placa: string | null;
  capacidade_kg: number | null;
  disponivel?: boolean;
  em_viagem: boolean;
  selecionado_no_calculo: boolean;
  equipamento?: string | null;
  tipo_carreta?: string | null;
  vinculo_tipo?: string;
  distancia_origem_km?: number | null;
  remuneracao?: { mostrar_valor: boolean; valor_motorista_estimado: number | null; comissao_percentual: number | null };
};

type FracaoPreview = {
  ponto_nome: string;
  peso_kg: number;
  sequencia: number;
};

type DistribuicaoSugerida = {
  motorista_id: string;
  nome: string | null;
  capacidade_kg: number | null;
  peso_atribuido_kg: number;
  fracoes: FracaoPreview[];
};

/** Equipamentos/tipos de carreta oferecidos (texto livre no contrato). */
export const EQUIPAMENTOS_CARRETA = [
  'graneleiro', 'basculante', 'tanque', 'sider', 'baú', 'plataforma',
] as const;

type PontoColetaForm = {
  chave: number;
  nome: string;
  endereco: string;
  pesoToneladas: string;
  localizacaoColada: string;
  latitude: number | null;
  longitude: number | null;
};

type PontoColetaPayload = {
  nome: string; endereco?: string; peso_kg: number;
  latitude?: number; longitude?: number;
};

type Preview = {
  peso_total_kg: number;
  // null quando nenhum candidato tem capacidade conhecida: não há base para
  // estimar quantos caminhões são necessários (estimativa_sem_capacidade).
  caminhoes_necessarios: number | null;
  capacidade_disponivel_kg: number;
  capacidade_selecionada_kg: number;
  suficiente: boolean;
  estimativa_sem_capacidade?: boolean;
  peso_nao_distribuido_kg?: number;
  candidatos: Candidato[];
  excluidos_em_viagem?: { motorista_id: string; nome: string | null; placa: string | null; capacidade_kg: number | null }[];
  distribuicao_sugerida?: DistribuicaoSugerida[];
};

type OfertaChamada = {
  id: string;
  motorista_id: string;
  motorista_nome?: string | null;
  status: string | null;
  decline_reason?: string | null;
};

type Chamada = {
  id: string;
  origem: string | null;
  destino: string | null;
  caminhoes_necessarios: number | null;
  confirmados: number | null;
  pendentes?: number | null;
  recusadas?: number | null;
  status: string | null;
  // Estado honesto derivado pelo backend: 'sem_motoristas' quando a recusa
  // esgotou as ofertas (distinto de 'cancelada' pelo operador).
  status_efetivo?: string | null;
  ofertas?: OfertaChamada[] | null;
  expires_at: string | null;
  pontos_coleta?: Array<{ nome?: string | null }> | number | null;
  equipamento?: string | null;
  exigir_equipamento?: boolean | null;
  tentativa_numero?: number | null;
  chamada_anterior_id?: string | null;
  observacao_lancamento?: string | null;
  created_at?: string | null;
  // Um card por cadeia: id/estado/ações são os da tentativa vigente;
  // anteriores vivem no histórico e na contagem do mesmo card.
  cadeia_id?: string | null;
  vigente_id?: string | null;
  total_tentativas?: number | null;
  tentativas_expiradas_sem_resposta?: number | null;
  pode_rechamar?: boolean | null;
  pode_inserir_manual?: boolean | null;
  historico_tentativas?: TentativaHistorico[] | null;
};

const STATUS_ENCERRADOS = new Set([
  'cancelada', 'cancelled', 'canceled', 'expirada', 'expired', 'sem_motoristas',
  'preenchida', 'filled', 'concluida', 'concluída', 'completed',
  'encerrada', 'closed', 'finalizada',
]);

function rotuloStatus(status: string | null): string {
  const s = String(status || '').toLowerCase();
  if (['aberta', 'open', 'ativa', 'active', 'pending', 'aguardando'].includes(s)) return 'Aberta';
  if (['preenchida', 'filled', 'completed', 'concluida', 'concluída'].includes(s)) return 'Preenchida';
  if (['cancelada', 'cancelled', 'canceled'].includes(s)) return 'Cancelada';
  if (['expirada', 'expired'].includes(s)) return 'Expirada';
  if (s === 'sem_motoristas') return 'Sem motoristas';
  if (['encerrada', 'closed', 'finalizada'].includes(s)) return 'Encerrada';
  return status || '—';
}

function chamadaAberta(status: string | null): boolean {
  return !STATUS_ENCERRADOS.has(String(status || '').toLowerCase());
}

/** Aceita número em pt-BR ("1.500,50", "30,5") ou com ponto decimal ("30.5"). */
export function parseNumeroPtBr(texto: string): number | null {
  const limpo = texto.replace(/[R$\s]/g, '');
  if (!limpo) return null;
  const normalizado = limpo.includes(',')
    ? limpo.replace(/\./g, '').replace(',', '.')
    : limpo;
  const valor = Number(normalizado);
  return Number.isFinite(valor) ? valor : null;
}

function fmtToneladas(kg: number | null | undefined): string {
  if (kg == null || !Number.isFinite(Number(kg))) return '—';
  const t = Number(kg) / 1000;
  return `${t.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} t`;
}

function fmtValidade(iso: string | null): string {
  if (!iso) return '—';
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return '—';
  return data.toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function mensagemErro(e: any, fallback: string): string {
  const status = e?.response?.status;
  const msg = e?.response?.data?.message || e?.response?.data?.error;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  if (status === 503) {
    return 'Serviço de chamada de motoristas indisponível no momento (migration pendente). Tente novamente mais tarde.';
  }
  if (status === 409) return 'Esta chamada já foi encerrada ou preenchida.';
  return fallback;
}

const inputCls =
  'min-h-11 w-full rounded-xl border border-[#ddd6c6] bg-white px-3 py-2.5 text-sm text-gray-800 outline-none focus:border-green-700 focus:ring-2 focus:ring-green-700/20';
const labelCls = 'mb-1 block text-sm font-semibold text-gray-700';

export const ChamadaMotoristas: React.FC<{
  // Pré-preenchimento opcional (ex.: tela final do Novo Frete, já com o frete
  // criado). Sem ele, comportamento idêntico ao da Mesa.
  iniciais?: { origem?: string; destino?: string; pesoToneladas?: string; valorPorCaminhao?: string; modalidadeValor?: string; observacao?: string; clienteContratante?: string; carga?: string; equipamento?: string };
  onChamadaCriada?: (resultado?: any) => void;
}> = ({ iniciais, onChamadaCriada }) => {
  // Empresa da chamada: cliente usa sempre a própria (token). Super-admin
  // pode assumir outra empresa (?empresa= do modo trabalho ou seletor) —
  // sem propagar ?empresa_id=, o backend calculava os motoristas da empresa
  // do super-admin e o motorista da empresa assumida nunca aparecia.
  const { isSuper } = usePermissions();
  const [empresas, setEmpresas] = useState<{ id: string; nome: string }[]>([]);
  const [empresasCarregadas, setEmpresasCarregadas] = useState(false);
  // ?empresa= vence e grava; sem parâmetro, restaura a empresa persistida
  // do super-admin (recarregar a Mesa não volta a "Minha empresa" nem
  // esvazia as chamadas recentes). Cliente: sempre a própria (token).
  const [empresaId, setEmpresaId] = useState(
    () => empresaMesaInicial(window.location.search, isSuper),
  );
  const empresaParams = isSuper && empresaId ? { empresa_id: empresaId } : undefined;
  const [origem, setOrigem] = useState(iniciais?.origem || '');
  const [destino, setDestino] = useState(iniciais?.destino || '');
  const [carga, setCarga] = useState(iniciais?.carga || '');
  const [observacao, setObservacao] = useState(iniciais?.observacao || '');
  const [clienteContratante, setClienteContratante] = useState(iniciais?.clienteContratante || '');
  const [clientesAnteriores, setClientesAnteriores] = useState<string[]>([]);
  const [pesoToneladas, setPesoToneladas] = useState(iniciais?.pesoToneladas || '');
  const [valorPorCaminhao, setValorPorCaminhao] = useState(iniciais?.valorPorCaminhao || '');
  const [modalidadeValor, setModalidadeValor] = useState(iniciais?.modalidadeValor || 'valor_fixo_caminhao');
  const [escopoMotoristas, setEscopoMotoristas] = useState('frota_propria');
  const [origemLatitude, setOrigemLatitude] = useState('');
  const [destinoLatitude, setDestinoLatitude] = useState('');
  const [destinoLongitude, setDestinoLongitude] = useState('');
  const [localizacaoDestino, setLocalizacaoDestino] = useState('');
  const [origemLongitude, setOrigemLongitude] = useState('');
  const [validadeMinutos, setValidadeMinutos] = useState('30');
  const [incluirEmViagem, setIncluirEmViagem] = useState(false);
  // Multi-coleta: a ordem da lista é a sequência da rota (1 → 2 → 3 → destino)
  // e o peso total passa a ser a soma dos pontos.
  const [pontosColeta, setPontosColeta] = useState<PontoColetaForm[]>([]);
  const [equipamento, setEquipamento] = useState(iniciais?.equipamento || '');
  const [exigirEquipamento, setExigirEquipamento] = useState(false);
  // Localização colada (WhatsApp/Google Maps/coordenadas) da origem e
  // filtros de escolha dos caminhões.
  const [localizacaoOrigem, setLocalizacaoOrigem] = useState('');
  const [avisoLocalizacao, setAvisoLocalizacao] = useState('');
  const [capacidadeMinimaT, setCapacidadeMinimaT] = useState('');
  const [distanciaMaximaKm, setDistanciaMaximaKm] = useState('');
  // Mapa embutido: provedor definido pelo super-admin na config da
  // plataforma e replicado a todos os clientes (padrão OSM sem chave).
  const [mapaConfig, setMapaConfig] = useState<MapaMesaConfig>(MAPA_MESA_PADRAO);
  const proximaChavePontoRef = useRef(1);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [calculando, setCalculando] = useState(false);
  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState('');
  const [sucesso, setSucesso] = useState('');

  const [chamadas, setChamadas] = useState<Chamada[]>([]);
  const [carregandoChamadas, setCarregandoChamadas] = useState(true);
  const [erroChamadas, setErroChamadas] = useState('');
  const [cancelandoId, setCancelandoId] = useState<string | null>(null);
  const [rechamandoId, setRechamandoId] = useState<string | null>(null);
  const [sucessoChamadas, setSucessoChamadas] = useState('');
  const [manualAbertaId, setManualAbertaId] = useState<string | null>(null);
  const [manualMotoristaId, setManualMotoristaId] = useState('');
  const [manualMotivo, setManualMotivo] = useState('');
  const [manualEnviando, setManualEnviando] = useState(false);
  const [motoristasManual, setMotoristasManual] = useState<Array<{ id: string; nome: string; placa: string | null }>>([]);

  // Idempotência: o mesmo id é reusado se a criação falhar e o operador
  // tentar de novo; só é trocado após uma chamada criada com sucesso.
  const clientRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isSuper) return;
    api.get('/painel-admin/empresas')
      .then(({ data }) => {
        setEmpresas((Array.isArray(data) ? data : [])
          .map((e: { id: string; nome?: string | null }) => ({ id: e.id, nome: e.nome || 'Conta sem nome' }))
          .sort((a, b) => a.nome.localeCompare(b.nome)));
        setEmpresasCarregadas(true);
      })
      // Falha de rede não apaga a seleção persistida: só lista carregada
      // com sucesso pode declarar o id inexistente.
      .catch(() => setEmpresas([]));
  }, [isSuper]);

  const carregarChamadas = useCallback(async (silencioso = false) => {
    if (!silencioso) setCarregandoChamadas(true);
    try {
      const { data } = await api.get('/freight-calls', { params: empresaParams });
      const itens = Array.isArray(data?.itens) ? data.itens : Array.isArray(data) ? data : [];
      // Backend já devolve um card por cadeia; agrupar aqui também é
      // defesa contra tentativas separadas (ações só na vigente).
      setChamadas(agruparCadeiasChamadas(itens) as Chamada[]);
      setErroChamadas('');
    } catch (e: any) {
      // Polling silencioso não apaga a lista nem pisca erro transitório.
      if (!silencioso) {
        setErroChamadas(mensagemErro(e, 'Não foi possível carregar as chamadas recentes.'));
      }
    } finally {
      if (!silencioso) setCarregandoChamadas(false);
    }
  }, [empresaId, isSuper]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void carregarChamadas(); }, [carregarChamadas]);

  useEffect(() => {
    api.get('/fretes', { params: empresaParams }).then(({ data: fretes }) => {
      const nomes = [...new Set((Array.isArray(fretes) ? fretes : [])
        .map((x: any) => (typeof x?.cliente_contratante === 'string' ? x.cliente_contratante.trim() : ''))
        .filter(Boolean))].slice(0, 50);
      setClientesAnteriores(nomes);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    api.get('/configuracoes/public')
      .then(({ data }) => setMapaConfig(normalizarMapaMesa(data?.mapa_mesa)))
      .catch(() => { /* sem config: padrão OSM */ });
  }, []);

  // A resposta do motorista (aceite/recusa) precisa refletir na Mesa sem
  // reload manual: polling curto enquanto a página está visível + refresh
  // ao voltar o foco/visibilidade para a aba.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void carregarChamadas(true);
    }, 10_000);
    const aoVoltar = () => { if (!document.hidden) void carregarChamadas(true); };
    document.addEventListener('visibilitychange', aoVoltar);
    window.addEventListener('focus', aoVoltar);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      window.removeEventListener('focus', aoVoltar);
    };
  }, [carregarChamadas]);

  // Qualquer mudança que afete o cálculo invalida o preview exibido, para o
  // operador nunca chamar motoristas com base em um cálculo desatualizado.
  const invalidarPreview = () => { setPreview(null); setSucesso(''); };

  // Empresa persistida/deep-link que não existe mais na lista carregada:
  // limpa seleção e persistência, volta a "Minha empresa" — nunca preso
  // numa seleção invisível com chamadas recentes vazias.
  useEffect(() => {
    if (!isSuper || !empresasCarregadas || !empresaId) return;
    if (empresaMesaExisteNaLista(empresaId, empresas)) return;
    persistirEmpresaMesa('', true);
    setEmpresaId('');
    invalidarPreview();
  }, [isSuper, empresasCarregadas, empresas, empresaId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Pontos validados para o contrato; null se algum estiver incompleto. */
  const pontosPayload = (): PontoColetaPayload[] | null => {
    const pontos: PontoColetaPayload[] = [];
    for (const ponto of pontosColeta) {
      const toneladas = parseNumeroPtBr(ponto.pesoToneladas);
      if (!ponto.nome.trim() || toneladas == null || toneladas <= 0) return null;
      pontos.push({
        nome: ponto.nome.trim(),
        ...(ponto.endereco.trim() ? { endereco: ponto.endereco.trim() } : {}),
        peso_kg: Math.round(toneladas * 1000),
        ...(ponto.latitude !== null && ponto.longitude !== null
          ? { latitude: ponto.latitude, longitude: ponto.longitude }
          : {}),
      });
    }
    return pontos;
  };

  const somaPontosKg = (): number | null => {
    const pontos = pontosPayload();
    if (!pontos || pontos.length === 0) return null;
    return pontos.reduce((total, ponto) => total + ponto.peso_kg, 0);
  };

  const pesoKg = (): number | null => {
    // Com pontos de coleta, o peso total é a soma deles (campo vira exibição).
    if (pontosColeta.length > 0) return somaPontosKg();
    const toneladas = parseNumeroPtBr(pesoToneladas);
    if (toneladas == null || toneladas <= 0) return null;
    return Math.round(toneladas * 1000);
  };

  /** Campos opcionais do contrato: omitidos quando não informados. */
  const extrasContrato = () => ({
    escopo_motoristas: escopoMotoristas,
    modalidade_valor: modalidadeValor,
    valor_unitario: parseNumeroPtBr(valorPorCaminhao),
    ...(origemLatitude.trim() ? { origem_latitude: parseNumeroPtBr(origemLatitude) } : {}),
    ...(origemLongitude.trim() ? { origem_longitude: parseNumeroPtBr(origemLongitude) } : {}),
    ...(pontosColeta.length > 0 ? { pontos_coleta: pontosPayload() ?? [] } : {}),
    ...(equipamento ? { equipamento, exigir_equipamento: exigirEquipamento } : {}),
    ...(parseNumeroPtBr(capacidadeMinimaT)
      ? { capacidade_minima_kg: Math.round(parseNumeroPtBr(capacidadeMinimaT)! * 1000) }
      : {}),
    ...(parseNumeroPtBr(distanciaMaximaKm)
      ? { distancia_maxima_km: parseNumeroPtBr(distanciaMaximaKm) }
      : {}),
  });

  const mensagemLocalizacaoInvalida = (texto: string) => (ehLinkCurtoMaps(texto)
    ? 'Esse é um link curto do Google Maps e não traz as coordenadas. Abra o link, copie o endereço completo da barra ou as coordenadas e cole de novo.'
    : 'Não encontrei coordenadas nesse texto. Cole a localização do WhatsApp, o link completo do Google Maps ou as coordenadas (ex.: -12,1234, -45,1234).');

  const aplicarLocalizacaoOrigem = (texto: string) => {
    setLocalizacaoOrigem(texto);
    if (!texto.trim()) { setAvisoLocalizacao(''); return; }
    const coordenadas = extrairCoordenadas(texto);
    if (!coordenadas) { setAvisoLocalizacao(mensagemLocalizacaoInvalida(texto)); return; }
    setOrigemLatitude(String(coordenadas.latitude));
    setOrigemLongitude(String(coordenadas.longitude));
    setAvisoLocalizacao(`Origem localizada: ${formatarCoordenadas(coordenadas)}. Confira no mapa abaixo.`);
    invalidarPreview();
  };

  const aplicarLocalizacaoPonto = (chave: number, texto: string) => {
    const coordenadas = texto.trim() ? extrairCoordenadas(texto) : null;
    setPontosColeta((atuais) => atuais.map((ponto) => (ponto.chave === chave
      ? {
          ...ponto,
          localizacaoColada: texto,
          latitude: coordenadas?.latitude ?? ponto.latitude,
          longitude: coordenadas?.longitude ?? ponto.longitude,
        }
      : ponto)));
    if (texto.trim() && !coordenadas) setAvisoLocalizacao(mensagemLocalizacaoInvalida(texto));
    else if (coordenadas) {
      setAvisoLocalizacao(`Ponto localizado: ${formatarCoordenadas(coordenadas)}. Confira no mapa abaixo.`);
      invalidarPreview();
    }
  };

  const adicionarPonto = () => {
    setPontosColeta((atuais) => [
      ...atuais,
      {
        chave: proximaChavePontoRef.current++, nome: '', endereco: '', pesoToneladas: '',
        localizacaoColada: '', latitude: null, longitude: null,
      },
    ]);
    invalidarPreview();
  };

  const removerPonto = (chave: number) => {
    setPontosColeta((atuais) => atuais.filter((ponto) => ponto.chave !== chave));
    invalidarPreview();
  };

  const atualizarPonto = (
    chave: number,
    campo: keyof Omit<PontoColetaForm, 'chave' | 'latitude' | 'longitude' | 'localizacaoColada'>,
    valor: string,
  ) => {
    setPontosColeta((atuais) =>
      atuais.map((ponto) => (ponto.chave === chave ? { ...ponto, [campo]: valor } : ponto)));
    invalidarPreview();
  };

  const calcular = async () => {
    if (pontosColeta.length > 0 && pontosPayload() == null) {
      setErro('Informe o nome (fazenda/local) e o peso em toneladas (maior que zero) de cada ponto de coleta.');
      return;
    }
    const kg = pesoKg();
    if (kg == null) {
      setErro('Informe o peso total da carga em toneladas (maior que zero).');
      return;
    }
    setCalculando(true);
    setErro('');
    setSucesso('');
    try {
      const { data } = await api.post('/freight-calls/preview', {
        peso_total_kg: kg,
        incluir_em_viagem: incluirEmViagem,
        ...extrasContrato(),
      }, { params: empresaParams });
      setPreview({
        ...data,
        candidatos: Array.isArray(data?.candidatos) ? data.candidatos : [],
        distribuicao_sugerida: Array.isArray(data?.distribuicao_sugerida)
          ? data.distribuicao_sugerida.map((item: any) => ({
              ...item,
              fracoes: Array.isArray(item?.fracoes) ? item.fracoes : [],
            }))
          : [],
      });
    } catch (e: any) {
      setPreview(null);
      setErro(mensagemErro(e, 'Não foi possível calcular os caminhões necessários.'));
    } finally {
      setCalculando(false);
    }
  };

  const chamar = async () => {
    const kg = pesoKg();
    if (!preview || kg == null) return;
    // Com multi-coleta, a origem é o primeiro ponto quando não informada à parte.
    const origemEfetiva = origem.trim() || pontosColeta[0]?.nome.trim() || '';
    if (!origemEfetiva || !destino.trim()) {
      setErro(pontosColeta.length > 0
        ? 'Informe o destino da carga antes de chamar os motoristas.'
        : 'Informe a origem e o destino da carga antes de chamar os motoristas.');
      return;
    }
    const valor = valorPorCaminhao.trim() ? parseNumeroPtBr(valorPorCaminhao) : null;
    if (valor == null || valor <= 0) {
      setErro(modalidadeValor === 'valor_por_tonelada' ? 'Informe o valor por tonelada (maior que zero).' : 'Informe o valor por caminhão (maior que zero).');
      return;
    }
    const validade = Number.parseInt(validadeMinutos, 10);
    setCriando(true);
    setErro('');
    setSucesso('');
    try {
      if (!clientRequestIdRef.current) clientRequestIdRef.current = newClientRequestId();
      const { data } = await api.post('/freight-calls', {
        origem: origemEfetiva,
        destino: destino.trim(),
        ...(carga.trim() ? { carga_descricao: carga.trim() } : {}),
        ...(observacao.trim() ? { observacao_lancamento: observacao.trim() } : {}),
        ...(clienteContratante.trim() ? { cliente_contratante: clienteContratante.trim() } : {}),
        peso_total_kg: kg,
        ...(valor != null ? { valor_por_caminhao: valor } : {}),
        validade_minutos: Number.isFinite(validade) && validade > 0 ? validade : 30,
        incluir_em_viagem: incluirEmViagem,
        ...extrasContrato(),
        client_request_id: clientRequestIdRef.current,
      }, { params: empresaParams });
      clientRequestIdRef.current = null;
      const necessarios = data?.caminhoes_necessarios ?? preview.caminhoes_necessarios;
      const confirmados = data?.confirmados ?? 0;
      setSucesso(data?.aprovacao_status === 'aguardando'
        ? `Lançamento enviado: ${data?.origem || origemEfetiva} → ${data?.destino || destino.trim()}. `
          + 'Aguardando aprovação do gestor — os motoristas só serão chamados depois que ele aprovar.'
        : `Chamada criada: ${data?.origem || origemEfetiva} → ${data?.destino || destino.trim()}. `
          + `Ofertas enviadas aos motoristas — ${confirmados} de ${necessarios} caminhões confirmados.`);
      setPreview(null);
      onChamadaCriada?.(data);
      await carregarChamadas();
    } catch (e: any) {
      setErro(mensagemErro(e, 'Não foi possível criar a chamada de motoristas.'));
    } finally {
      setCriando(false);
    }
  };

  // Vindo do Novo Frete (frete já criado): calcula sozinho uma vez para o
  // operador só conferir disponibilidade e clicar em Chamar. Sem isso, criar
  // o frete não chamava ninguém e parecia falha.
  const autoCalculoRef = useRef(false);
  useEffect(() => {
    if (autoCalculoRef.current) return;
    if (iniciais?.origem && iniciais?.destino && parseNumeroPtBr(iniciais?.pesoToneladas || '')) {
      autoCalculoRef.current = true;
      void calcular();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancelar = async (chamada: Chamada) => {
    setCancelandoId(chamada.id);
    setErroChamadas('');
    try {
      await api.post(`/freight-calls/${chamada.id}/cancel`, {}, { params: empresaParams });
      await carregarChamadas();
    } catch (e: any) {
      setErroChamadas(mensagemErro(e, 'Não foi possível cancelar esta chamada.'));
    } finally {
      setCancelandoId(null);
    }
  };

  // Re-chamada: mesmos dados, candidatos recalculados pelas regras do
  // sistema. Sem alteração, não volta ao gestor; o backend registra
  // tentativa, autor e resultado anterior (anti-fraude).
  const rechamar = async (chamada: Chamada) => {
    setRechamandoId(chamada.id);
    setErroChamadas('');
    setSucessoChamadas('');
    try {
      const { data } = await api.post(`/freight-calls/${chamada.id}/rechamar`, {}, { params: empresaParams });
      setSucessoChamadas(data?.replay
        ? `Esta chamada já tinha sido re-chamada — tentativa ${data?.tentativa_numero ?? ''} é a vigente (${rotuloStatus(data?.status_efetivo || data?.status)}). Nenhuma chamada nova foi disparada agora.`
        : data?.exige_nova_aprovacao || data?.aprovacao_status === 'aguardando'
        ? `Re-chamada (tentativa ${data?.tentativa_numero ?? ''}) enviada para aprovação do gestor — os motoristas só serão chamados depois que ele aprovar.`
        : `Motoristas re-chamados (tentativa ${data?.tentativa_numero ?? ''}): ${data?.origem || chamada.origem} → ${data?.destino || chamada.destino}. Aguardando resposta no app.`);
      await carregarChamadas();
    } catch (e: any) {
      setErroChamadas(mensagemErro(e, 'Não foi possível chamar os motoristas novamente.'));
    } finally {
      setRechamandoId(null);
    }
  };

  const abrirManual = async (chamada: Chamada) => {
    setManualAbertaId(chamada.id);
    setManualMotoristaId('');
    setManualMotivo('');
    setErroChamadas('');
    // Motoristas da empresa para a inserção manual; se a lista falhar,
    // usa quem já recebeu esta chamada (nomes vêm nas ofertas).
    try {
      const { data } = await api.get('/admin/motoristas', { params: empresaParams });
      const lista = (Array.isArray(data) ? data : [])
        .map((m: any) => ({
          id: m.id,
          nome: m.usuarios?.nome || m.nome || 'Motorista',
          placa: m.placa_veiculo || m.placa || null,
        }))
        .filter((m: any) => m.id);
      if (lista.length) { setMotoristasManual(lista); return; }
      throw new Error('lista vazia');
    } catch {
      const dasOfertas = (Array.isArray(chamada.ofertas) ? chamada.ofertas : [])
        .map((o) => ({ id: o.motorista_id, nome: o.motorista_nome || 'Motorista', placa: null }));
      setMotoristasManual([...new Map(dasOfertas.map((m) => [m.id, m])).values()]);
    }
  };

  const enviarManual = async (chamada: Chamada) => {
    if (!manualMotoristaId) { setErroChamadas('Selecione o motorista a inserir manualmente.'); return; }
    if (manualMotivo.trim().length < 5) {
      setErroChamadas('Informe o motivo da inserção manual (obrigatório para auditoria).');
      return;
    }
    setManualEnviando(true);
    setErroChamadas('');
    setSucessoChamadas('');
    try {
      const { data } = await api.post(`/freight-calls/${chamada.id}/insercao-manual`, {
        motorista_id: manualMotoristaId,
        motivo: manualMotivo.trim(),
        client_request_id: newClientRequestId(),
      }, { params: empresaParams });
      setSucessoChamadas(data?.exige_gestor
        ? 'Inserção manual registrada e enviada para aprovação do gestor — o motorista só é notificado depois que ele aprovar.'
        : data?.caminho === 'apos_duas_expiradas'
          ? 'Motorista inserido manualmente após duas chamadas expiradas sem resposta. Registro de auditoria gravado e gestor avisado para ciência.'
          : 'Motorista inserido manualmente e notificado. Registro de auditoria gravado.');
      setManualAbertaId(null);
      await carregarChamadas();
    } catch (e: any) {
      setErroChamadas(mensagemErro(e, 'Não foi possível inserir o motorista manualmente.'));
    } finally {
      setManualEnviando(false);
    }
  };

  return (
    <section
      aria-label="Chamada de motoristas"
      className="mt-4 rounded-2xl border border-[#ddd6c6] bg-[#fffcf4] p-4 shadow-sm"
    >
      <div className="mb-1 flex items-center gap-2">
        <Megaphone className="text-green-700" size={20} aria-hidden="true" />
        <h2 className="text-lg font-bold text-gray-800">Chamar motoristas</h2>
      </div>
      <p className="mb-4 max-w-2xl text-sm text-gray-500">
        Informe a carga e o peso total — ou os pontos de coleta, quando a carga
        sai de várias fazendas: o sistema calcula quantos caminhões são
        necessários, sugere a distribuição por caminhão e oferece a chamada aos
        motoristas aprovados e ativos, que confirmam pelo aplicativo. A
        capacidade e o tipo de carreta vêm do cadastro da carreta/ativo
        vinculado ao motorista.
      </p>

      {isSuper && (
        <div className="mb-4 max-w-md">
          <label htmlFor="chamada-empresa" className={labelCls}>Empresa da chamada</label>
          <select
            id="chamada-empresa"
            value={empresaId}
            onChange={(event) => { setEmpresaId(event.target.value); persistirEmpresaMesa(event.target.value, isSuper); invalidarPreview(); }}
            className={inputCls}
          >
            <option value="">Minha empresa (plataforma)</option>
            {empresas.map((empresa) => (
              <option key={empresa.id} value={empresa.id}>{empresa.nome}</option>
            ))}
          </select>
          <p className="mt-1 text-xs text-gray-500">
            Os candidatos são os motoristas aprovados e ativos da empresa selecionada.
          </p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <CampoLocalAutocomplete
          id="chamada-origem" rotulo="Origem da carga" valor={origem}
          placeholder="Cidade, povoado, sítio ou fazenda"
          inputCls={inputCls} labelCls={labelCls}
          aoDigitar={(texto) => { setOrigem(texto); setOrigemLatitude(''); setOrigemLongitude(''); }}
          aoEscolher={(local) => {
            setOrigem(local.rotulo);
            setOrigemLatitude(String(local.latitude));
            setOrigemLongitude(String(local.longitude));
            setAvisoLocalizacao(`Origem localizada: ${local.rotulo}. Confira no mapa abaixo.`);
            invalidarPreview();
          }}
        />
        <CampoLocalAutocomplete
          id="chamada-destino" rotulo="Destino da carga" valor={destino}
          placeholder="Cidade, povoado, unidade ou fazenda"
          inputCls={inputCls} labelCls={labelCls}
          aoDigitar={(texto) => { setDestino(texto); setDestinoLatitude(''); setDestinoLongitude(''); }}
          aoEscolher={(local) => {
            setDestino(local.rotulo);
            setDestinoLatitude(String(local.latitude));
            setDestinoLongitude(String(local.longitude));
            setAvisoLocalizacao(`Destino localizado: ${local.rotulo}. Confira no mapa abaixo.`);
            invalidarPreview();
          }}
        />
        <div>
          <label htmlFor="chamada-carga" className={labelCls}>Carga (opcional)</label>
          <input
            id="chamada-carga" className={inputCls} value={carga}
            onChange={(e) => setCarga(e.target.value)}
            placeholder="Ex.: soja a granel" autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="chamada-cliente" className={labelCls}>Cliente/embarcador contratante (opcional)</label>
          <input
            id="chamada-cliente" className={inputCls} value={clienteContratante}
            onChange={(e) => setClienteContratante(e.target.value)}
            placeholder="Quem está comprando o serviço — ex.: Fazenda Boa Vista"
            list="chamada-clientes-anteriores" autoComplete="off"
          />
          <datalist id="chamada-clientes-anteriores">
            {clientesAnteriores.map((nome) => <option key={nome} value={nome} />)}
          </datalist>
        </div>
        <div>
          <label htmlFor="chamada-observacao" className={labelCls}>Observação para o gestor (opcional)</label>
          <textarea
            id="chamada-observacao" className={inputCls} value={observacao} rows={2}
            onChange={(e) => setObservacao(e.target.value)}
            placeholder="Ex.: cliente pede coleta só após as 7h"
          />
        </div>
        <div>
          <label htmlFor="chamada-peso" className={labelCls}>Peso total (toneladas)</label>
          <input
            id="chamada-peso" className={inputCls}
            value={pontosColeta.length > 0
              ? (somaPontosKg() == null
                  ? ''
                  : (somaPontosKg()! / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 }))
              : pesoToneladas}
            onChange={(e) => { setPesoToneladas(e.target.value); invalidarPreview(); }}
            placeholder="Ex.: 90" inputMode="decimal" autoComplete="off"
            readOnly={pontosColeta.length > 0}
            aria-describedby={pontosColeta.length > 0 ? 'chamada-peso-soma' : undefined}
          />
          {pontosColeta.length > 0 && (
            <p id="chamada-peso-soma" className="mt-1 text-xs text-gray-500">
              Soma dos pontos de coleta abaixo.
            </p>
          )}
        </div>
        <div>
          <label htmlFor="chamada-equipamento" className={labelCls}>Equipamento / tipo de carreta (opcional)</label>
          <select
            id="chamada-equipamento" className={inputCls} value={equipamento}
            onChange={(e) => {
              setEquipamento(e.target.value);
              if (!e.target.value) setExigirEquipamento(false);
              invalidarPreview();
            }}
          >
            <option value="">Qualquer equipamento</option>
            {EQUIPAMENTOS_CARRETA.map((item) => (
              <option key={item} value={item}>
                {item.charAt(0).toUpperCase() + item.slice(1)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="chamada-escopo" className={labelCls}>Quem chamar</label>
          <select id="chamada-escopo" className={inputCls} value={escopoMotoristas}
            onChange={(e) => { setEscopoMotoristas(e.target.value); invalidarPreview(); }}>
            <option value="frota_propria">Frota própria</option>
            <option value="externo_autonomo">Autônomos externos (mais próximos primeiro)</option>
            <option value="frota_e_externo">Frota própria + autônomos externos</option>
          </select>
        </div>
        <div>
          <label htmlFor="chamada-modalidade-valor" className={labelCls}>Forma de cálculo do valor</label>
          <select id="chamada-modalidade-valor" className={inputCls} value={modalidadeValor}
            onChange={(e) => { setModalidadeValor(e.target.value); invalidarPreview(); }}>
            <option value="valor_fixo_caminhao">Valor fixo por caminhão</option>
            <option value="valor_por_tonelada">Valor por tonelada</option>
          </select>
          <p className="mt-1 text-xs text-gray-500">Vinculado sem comissão não vê valor; com comissão vê só a comissão. Autônomo externo vê o valor integral.</p>
        </div>
        <div>
          <label htmlFor="chamada-valor" className={labelCls}>{modalidadeValor === 'valor_por_tonelada' ? 'Valor por tonelada (R$)' : 'Valor por caminhão (R$)'}</label>
          <CampoValorReais id="chamada-valor" className={inputCls} valor={valorPorCaminhao} aoMudar={setValorPorCaminhao} placeholder="Ex.: 4.500,00" />
        </div>
        <div>
          <label htmlFor="chamada-validade" className={labelCls}>Validade da chamada (minutos)</label>
          <input
            id="chamada-validade" className={inputCls} value={validadeMinutos}
            onChange={(e) => setValidadeMinutos(e.target.value)}
            inputMode="numeric" autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="chamada-origem-lat" className={labelCls}>Latitude da origem (proximidade, opcional)</label>
          <input id="chamada-origem-lat" className={inputCls} value={origemLatitude} onChange={(e)=>{setOrigemLatitude(e.target.value);invalidarPreview();}} placeholder="Ex.: -12,1234" inputMode="decimal" />
        </div>
        <div>
          <label htmlFor="chamada-origem-lng" className={labelCls}>Longitude da origem (proximidade, opcional)</label>
          <input id="chamada-origem-lng" className={inputCls} value={origemLongitude} onChange={(e)=>{setOrigemLongitude(e.target.value);invalidarPreview();}} placeholder="Ex.: -45,1234" inputMode="decimal" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="chamada-localizacao-colada" className={labelCls}>
            Colar localização da origem (WhatsApp, Google Maps ou coordenadas)
          </label>
          <input
            id="chamada-localizacao-colada" className={inputCls} value={localizacaoOrigem}
            onChange={(e) => aplicarLocalizacaoOrigem(e.target.value)}
            placeholder="Cole aqui a localização compartilhada ou -12,1234, -45,1234"
            autoComplete="off"
          />
          <p className="mt-1 text-xs text-gray-500">
            Preenche latitude/longitude sozinho e mostra o mapa para conferir.
            Link curto (maps.app.goo.gl) não traz coordenadas: abra e cole o link completo.
          </p>
          {avisoLocalizacao && (
            <p className="mt-1 text-xs font-medium text-gray-700" role="status">{avisoLocalizacao}</p>
          )}
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="chamada-localizacao-destino" className={labelCls}>
            Colar localização do destino (WhatsApp, Google Maps ou coordenadas)
          </label>
          <input
            id="chamada-localizacao-destino" className={inputCls} value={localizacaoDestino}
            onChange={(e) => {
              const texto = e.target.value;
              setLocalizacaoDestino(texto);
              const coordenadas = texto.trim() ? extrairCoordenadas(texto) : null;
              if (coordenadas) {
                setDestinoLatitude(String(coordenadas.latitude));
                setDestinoLongitude(String(coordenadas.longitude));
                setAvisoLocalizacao(`Destino localizado: ${formatarCoordenadas(coordenadas)}. Confira no mapa abaixo.`);
                invalidarPreview();
              } else if (texto.trim()) setAvisoLocalizacao(mensagemLocalizacaoInvalida(texto));
            }}
            placeholder="Cole aqui a localização compartilhada ou -12,1234, -45,1234"
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="chamada-capacidade-minima" className={labelCls}>Capacidade mínima da carreta (t, opcional)</label>
          <input
            id="chamada-capacidade-minima" className={inputCls} value={capacidadeMinimaT}
            onChange={(e) => { setCapacidadeMinimaT(e.target.value); invalidarPreview(); }}
            placeholder="Ex.: 25" inputMode="decimal" autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="chamada-distancia-maxima" className={labelCls}>Distância máxima até a origem (km, opcional)</label>
          <input
            id="chamada-distancia-maxima" className={inputCls} value={distanciaMaximaKm}
            onChange={(e) => { setDistanciaMaximaKm(e.target.value); invalidarPreview(); }}
            placeholder="Ex.: 120" inputMode="decimal" autoComplete="off"
          />
          <p className="mt-1 text-xs text-gray-500">
            Só entra quem tem localização conhecida dentro do raio. A
            elegibilidade é definida pelas regras do sistema, sem escolha manual de motorista.
          </p>
        </div>
      </div>

      <MapaVivoEstradas
        origem={origem.trim() || pontosColeta[0]?.nome.trim() || ''}
        destino={destino}
        origemLatitude={parseNumeroPtBr(origemLatitude)}
        origemLongitude={parseNumeroPtBr(origemLongitude)}
        destinoLatitude={parseNumeroPtBr(destinoLatitude)}
        destinoLongitude={parseNumeroPtBr(destinoLongitude)}
        pontosExtras={pontosColeta
          .filter((ponto) => ponto.latitude !== null && ponto.longitude !== null)
          .map((ponto, indice) => ({
            rotulo: ponto.nome.trim() || `Ponto de coleta ${indice + 1}`,
            latitude: ponto.latitude!,
            longitude: ponto.longitude!,
          }))}
        mapaDesligado={mapaConfig.provedor === 'desligado'}
        aoMarcarOrigem={(ponto) => {
          setOrigemLatitude(String(ponto.latitude));
          setOrigemLongitude(String(ponto.longitude));
          if (!origem.trim()) setOrigem('Origem marcada no mapa');
          setAvisoLocalizacao(`Origem marcada no mapa: ${formatarCoordenadas(ponto)}.`);
          invalidarPreview();
        }}
        aoMarcarDestino={(ponto) => {
          setDestinoLatitude(String(ponto.latitude));
          setDestinoLongitude(String(ponto.longitude));
          if (!destino.trim()) setDestino('Destino marcado no mapa');
          setAvisoLocalizacao(`Destino marcado no mapa: ${formatarCoordenadas(ponto)}.`);
          invalidarPreview();
        }}
      />

      <div className="mt-2 flex flex-wrap gap-x-6">
        <span className="flex min-h-11 items-center text-sm text-gray-700">
          Motoristas aprovados e ativos já participam das chamadas.
        </span>
        <label htmlFor="chamada-incluir-viagem" className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-gray-700">
          <input
            id="chamada-incluir-viagem" type="checkbox" className="h-5 w-5 accent-green-700"
            checked={incluirEmViagem}
            onChange={(e) => { setIncluirEmViagem(e.target.checked); invalidarPreview(); }}
          />
          Incluir quem está em viagem
        </label>
        <label htmlFor="chamada-exigir-equipamento" className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-gray-700">
          <input
            id="chamada-exigir-equipamento" type="checkbox" className="h-5 w-5 accent-green-700"
            checked={exigirEquipamento} disabled={!equipamento}
            onChange={(e) => { setExigirEquipamento(e.target.checked); invalidarPreview(); }}
          />
          Exigir este equipamento
        </label>
      </div>

      <div className="mt-4 rounded-2xl border border-[#ddd6c6] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-gray-800">
              <MapPin size={18} className="text-green-700" aria-hidden="true" />
              Pontos de coleta (multi-coleta)
            </h3>
            <p className="mt-1 text-sm text-gray-500">
              Opcional: quando a carga sai de várias fazendas, adicione cada ponto
              na ordem da rota. O peso total vira a soma dos pontos e a carga é
              fracionada entre os caminhões.
            </p>
          </div>
          <button
            type="button" onClick={adicionarPonto}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-700 bg-white px-3 py-2 text-sm font-semibold text-green-800 hover:bg-[#eef3ec]"
          >
            <Plus size={16} aria-hidden="true" /> Adicionar ponto de coleta
          </button>
        </div>

        {pontosColeta.length > 0 && (
          <>
            <p className="mt-3 text-sm font-semibold text-gray-700" aria-label="Sequência da rota de coleta">
              Rota: {pontosColeta.map((ponto, indice) =>
                `${indice + 1} ${ponto.nome.trim() || `Ponto ${indice + 1}`}`).join(' → ')}
              {' → '}{destino.trim() || 'destino'}
            </p>
            <ul className="mt-3 grid gap-3">
              {pontosColeta.map((ponto, indice) => (
                <li key={ponto.chave} className="rounded-xl border border-[#f2ead8] bg-[#fffcf4] p-3">
                  <div className="grid gap-3 sm:grid-cols-[auto_1fr_1fr_10rem_auto] sm:items-end">
                    <span
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-green-700 text-sm font-bold text-white"
                      aria-hidden="true"
                    >
                      {indice + 1}
                    </span>
                    <div>
                      <label htmlFor={`chamada-ponto-${ponto.chave}-nome`} className={labelCls}>
                        Ponto {indice + 1} — fazenda/local
                      </label>
                      <input
                        id={`chamada-ponto-${ponto.chave}-nome`} className={inputCls} value={ponto.nome}
                        onChange={(e) => atualizarPonto(ponto.chave, 'nome', e.target.value)}
                        placeholder="Ex.: Fazenda Boa Vista" autoComplete="off"
                      />
                    </div>
                    <div>
                      <label htmlFor={`chamada-ponto-${ponto.chave}-endereco`} className={labelCls}>
                        Ponto {indice + 1} — endereço (opcional)
                      </label>
                      <input
                        id={`chamada-ponto-${ponto.chave}-endereco`} className={inputCls} value={ponto.endereco}
                        onChange={(e) => atualizarPonto(ponto.chave, 'endereco', e.target.value)}
                        placeholder="Estrada, km, referência…" autoComplete="off"
                      />
                    </div>
                    <div>
                      <label htmlFor={`chamada-ponto-${ponto.chave}-peso`} className={labelCls}>
                        Ponto {indice + 1} — peso (toneladas)
                      </label>
                      <input
                        id={`chamada-ponto-${ponto.chave}-peso`} className={inputCls} value={ponto.pesoToneladas}
                        onChange={(e) => atualizarPonto(ponto.chave, 'pesoToneladas', e.target.value)}
                        placeholder="Ex.: 45" inputMode="decimal" autoComplete="off"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor={`chamada-ponto-${ponto.chave}-localizacao`} className={labelCls}>
                        Ponto {indice + 1} — colar localização (WhatsApp/Google Maps/coordenadas)
                      </label>
                      <input
                        id={`chamada-ponto-${ponto.chave}-localizacao`} className={inputCls}
                        value={ponto.localizacaoColada}
                        onChange={(e) => aplicarLocalizacaoPonto(ponto.chave, e.target.value)}
                        placeholder="Cole a localização compartilhada desta fazenda"
                        autoComplete="off"
                      />
                      {ponto.latitude !== null && ponto.longitude !== null && (
                        <p className="mt-1 text-xs font-medium text-gray-700">
                          Localizado: {formatarCoordenadas({ latitude: ponto.latitude, longitude: ponto.longitude })}
                        </p>
                      )}
                    </div>
                    <button
                      type="button" onClick={() => removerPonto(ponto.chave)}
                      aria-label={`Remover ponto ${indice + 1}`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                    >
                      <Trash2 size={15} aria-hidden="true" /> Remover
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {erro && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700" role="alert">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{erro}</span>
        </div>
      )}
      {sucesso && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-green-100 bg-green-50 p-3 text-sm text-green-800" role="status">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{sucesso}</span>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button" onClick={() => void calcular()} disabled={calculando || criando}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-700 bg-white px-4 py-2.5 text-sm font-semibold text-green-800 hover:bg-[#eef3ec] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Truck size={16} aria-hidden="true" />
          {calculando ? 'Calculando…' : 'Calcular caminhões'}
        </button>
        <button
          type="button" onClick={() => void chamar()} disabled={!preview || criando || calculando}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Megaphone size={16} aria-hidden="true" />
          {criando ? 'Chamando…' : 'Chamar motoristas'}
        </button>
      </div>
      {!preview && (
        <p className="mt-2 text-xs text-gray-500">
          Calcule os caminhões necessários para liberar a chamada aos motoristas.
        </p>
      )}

      {preview && (
        <div className="mt-4 rounded-2xl border border-[#ddd6c6] bg-white p-4" aria-label="Resultado do cálculo">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Caminhões necessários</p>
              <p className="text-2xl font-bold text-gray-800">{preview.caminhoes_necessarios ?? '—'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Peso total</p>
              <p className="text-2xl font-bold text-gray-800">{fmtToneladas(preview.peso_total_kg)}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Capacidade selecionada</p>
              <p className="text-2xl font-bold text-gray-800">{fmtToneladas(preview.capacidade_selecionada_kg)}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Capacidade total das carretas</p>
              <p className="text-2xl font-bold text-gray-800">{fmtToneladas(preview.capacidade_disponivel_kg)}</p>
            </div>
          </div>

          {(() => {
            const unitario = parseNumeroPtBr(valorPorCaminhao);
            if (!unitario || unitario <= 0) return null;
            const total = modalidadeValor === 'valor_por_tonelada'
              ? unitario * (preview.peso_total_kg / 1000)
              : (preview.caminhoes_necessarios != null ? unitario * preview.caminhoes_necessarios : null);
            if (total === null) return null;
            return (
              <p className="mt-3 text-sm text-gray-700">
                <span className="font-semibold">Valor total estimado: </span>
                {total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                <span className="text-gray-500">
                  {modalidadeValor === 'valor_por_tonelada'
                    ? ` (${fmtToneladas(preview.peso_total_kg)} × ${unitario.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/t)`
                    : ` (${preview.caminhoes_necessarios} caminhões × ${unitario.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })})`}
                </span>
              </p>
            );
          })()}

          {(preview.peso_nao_distribuido_kg ?? 0) > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800" role="alert">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Restam {fmtToneladas(preview.peso_nao_distribuido_kg)} sem caminhão nesta
                prévia: a capacidade selecionada não cobre todo o peso. Ajuste os
                filtros ou faça uma nova chamada para o restante.
              </span>
            </div>
          )}

          {!preview.suficiente && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800" role="alert">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                {(preview.excluidos_em_viagem?.length ?? 0) > 0 && preview.candidatos.length === 0
                  ? `Motorista(s) fora do cálculo por estar em viagem: ${preview.excluidos_em_viagem!.map((m) => m.nome || 'Motorista').join(', ')}. Finalize o frete ativo ou aguarde o retorno para chamar.`
                  : preview.estimativa_sem_capacidade || preview.caminhoes_necessarios == null
                  ? 'Nenhum candidato tem capacidade conhecida no cadastro da carreta, então não foi possível estimar quantos caminhões são necessários. Isso NÃO trava o lançamento: você pode seguir pelo botão abaixo — a chamada abre com vagas estimadas e, se a empresa exige aprovação do gestor, fica aguardando a aprovação antes de chamar os motoristas. Para o cálculo ficar exato, peça ao Gestor ou ao Gerente de Frota para cadastrar as toneladas na carreta/ativo da frota vinculado ao motorista (Frota); o perfil Comercial só consulta a frota.'
                  : Number(preview.capacidade_disponivel_kg) > 0
                    ? 'A capacidade das carretas cadastradas não é suficiente para todo o peso informado. A chamada pode ser criada, mas nem toda a carga será atendida de imediato.'
                    : 'Nenhum motorista aprovado e ativo com capacidade cadastrada na carreta foi encontrado para este cálculo. Confira a aprovação dos motoristas e o cadastro das carretas, ou ajuste os filtros.'}
              </span>
            </div>
          )}

          {(preview.distribuicao_sugerida?.length ?? 0) > 0 && (
            <div className="mt-4">
              <h3 className="text-base font-bold text-gray-800">Distribuição sugerida por caminhão</h3>
              <p className="mt-1 text-sm text-gray-500">
                {pontosColeta.length > 0
                  ? 'Fracionamento sugerido: quanto cada caminhão carrega em cada fazenda, na sequência da rota.'
                  : `Divisão dos ${fmtToneladas(preview.peso_total_kg)} entre os caminhões selecionados, cada um até a própria capacidade.`}
              </p>
              <ul className="mt-3 grid gap-3 md:grid-cols-2">
                {preview.distribuicao_sugerida!.map((item) => (
                  <li key={item.motorista_id} className="rounded-xl border border-[#f2ead8] bg-[#fffcf4] p-3">
                    <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-gray-800">
                      <Truck size={16} className="text-green-700" aria-hidden="true" />
                      {item.nome || 'Motorista'}
                      <span className="font-normal text-gray-500">
                        carrega {fmtToneladas(item.peso_atribuido_kg)}
                        {item.capacidade_kg != null ? ` de ${fmtToneladas(item.capacidade_kg)}` : ''}
                      </span>
                    </p>
                    {item.fracoes.length > 0 ? (
                      <ul className="mt-2 grid gap-1 text-sm text-gray-700">
                        {[...item.fracoes]
                          .sort((a, b) => (Number(a.sequencia) || 0) - (Number(b.sequencia) || 0))
                          .map((fracao, indice) => (
                            <li key={`${fracao.sequencia}-${fracao.ponto_nome}-${indice}`}>
                              {fracao.sequencia ?? indice + 1}. {fracao.ponto_nome} — {fmtToneladas(fracao.peso_kg)}
                            </li>
                          ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-sm text-gray-500">Coleta única na origem.</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview.candidatos.length > 0 ? (
            <ul className="mt-4 divide-y divide-[#f2ead8]">
              {preview.candidatos.map((c) => (
                <li
                  key={c.motorista_id}
                  className={`flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 text-sm ${
                    c.selecionado_no_calculo ? 'bg-[#eef3ec] font-semibold text-gray-800' : 'text-gray-600'
                  }`}
                >
                  <span className="flex min-h-11 items-center gap-2">
                    <Truck size={16} className={c.selecionado_no_calculo ? 'text-green-700' : 'text-gray-400'} aria-hidden="true" />
                    <span>{c.nome || 'Motorista'}</span>
                  </span>
                  {c.placa && <span className="text-gray-500">{c.placa}</span>}
                  <span className="text-gray-500">
                    {c.capacidade_kg != null
                      ? `Capacidade da carreta ${fmtToneladas(c.capacidade_kg)}`
                      : 'Capacidade da carreta não cadastrada'}
                  </span>
                  {(c.equipamento || c.tipo_carreta) && (
                    <span className="text-gray-500">Carreta {c.equipamento || c.tipo_carreta}</span>
                  )}
                  <span className="text-gray-500">{c.vinculo_tipo === 'externo_autonomo' ? 'Autônomo externo' : 'Vinculado'}</span>
                  {c.distancia_origem_km != null && <span className="text-gray-500">{c.distancia_origem_km.toLocaleString('pt-BR')} km da origem</span>}
                  <span className="text-gray-500">{c.remuneracao?.mostrar_valor && c.remuneracao.valor_motorista_estimado != null
                    ? (c.vinculo_tipo === 'externo_autonomo' ? `Vê R$ ${c.remuneracao.valor_motorista_estimado.toLocaleString('pt-BR',{minimumFractionDigits:2})}` : `Comissão ${c.remuneracao.comissao_percentual}% · R$ ${c.remuneracao.valor_motorista_estimado.toLocaleString('pt-BR',{minimumFractionDigits:2})}`)
                    : 'Não vê valor'}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${c.em_viagem ? 'bg-amber-100 text-amber-800' : c.disponivel === false ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>
                    {c.em_viagem ? 'Em viagem' : c.disponivel === false ? 'Indisponível' : 'Disponível para atender'}
                  </span>
                  {c.selecionado_no_calculo && (
                    <span className="rounded-full bg-green-700 px-2 py-0.5 text-xs font-semibold text-white">
                      Selecionado no cálculo
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-gray-500">Nenhum candidato encontrado para este cálculo.</p>
          )}

          {/* Ação repetida no fim da prévia: após calcular, o operador rola
              até aqui e o botão do topo sai da tela — sem isto, a prévia
              virava beco sem saída (caso Comercial 50 t, 2026-12-21). */}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button" onClick={() => void chamar()} disabled={criando || calculando}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Megaphone size={16} aria-hidden="true" />
              {criando ? 'Enviando…' : 'Confirmar e chamar'}
            </button>
            <p className="text-xs text-gray-500">
              Se a empresa exige aprovação do gestor, confirmar aqui só envia o
              lançamento para aprovação — os motoristas são chamados depois que
              o gestor aprovar.
            </p>
          </div>
        </div>
      )}

      <div className="mt-6">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-base font-bold text-gray-800">Chamadas recentes</h3>
          <button
            type="button" onClick={() => void carregarChamadas()} disabled={carregandoChamadas}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#ddd6c6] bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-[#f5efdd] disabled:opacity-50"
          >
            <RefreshCw size={15} aria-hidden="true" /> Atualizar
          </button>
        </div>

        {sucessoChamadas && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800" role="status">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{sucessoChamadas}</span>
          </div>
        )}
        {erroChamadas && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700" role="alert">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{erroChamadas}</span>
          </div>
        )}

        {carregandoChamadas && chamadas.length === 0 ? (
          <p className="text-sm text-gray-500">Carregando chamadas…</p>
        ) : chamadas.length === 0 ? (
          !erroChamadas && <p className="text-sm text-gray-500">Nenhuma chamada de motoristas ainda.</p>
        ) : (
          <ul className="grid gap-3">
            {chamadas.map((chamada) => {
              const necessarios = Number(chamada.caminhoes_necessarios) || 0;
              const confirmados = Number(chamada.confirmados) || 0;
              const statusEfetivo = chamada.status_efetivo || chamada.status;
              const ofertas = Array.isArray(chamada.ofertas) ? chamada.ofertas : [];
              const recusadasOfertas = ofertas.filter((o) => o.status === 'recusada');
              const recusadas = Number(chamada.recusadas ?? recusadasOfertas.length) || 0;
              const pendentes = Number(chamada.pendentes
                ?? ofertas.filter((o) => o.status === 'pendente').length) || 0;
              const pct = necessarios > 0 ? Math.min(100, Math.round((confirmados / necessarios) * 100)) : 0;
              return (
                <li key={chamada.cadeia_id || chamada.id} className="rounded-2xl border border-[#ddd6c6] bg-white p-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <p className="font-semibold text-gray-800">
                      {chamada.origem || '—'} → {chamada.destino || '—'}
                    </p>
                    <span className="rounded-full bg-[#eef3ec] px-2 py-0.5 text-xs font-semibold text-green-800">
                      {rotuloStatus(statusEfetivo)}
                    </span>
                    <span className="text-xs text-gray-500">Válida até {fmtValidade(chamada.expires_at)}</span>
                    {Number(chamada.total_tentativas) > 1 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                        Tentativa {Number(chamada.tentativa_numero) || chamada.total_tentativas} de {chamada.total_tentativas}
                      </span>
                    )}
                  </div>
                  {((Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta.length : Number(chamada.pontos_coleta) || 0) > 0) || chamada.equipamento ? (
                    <p className="mt-2 text-sm text-gray-600">
                      {[
                        (Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta.length : Number(chamada.pontos_coleta) || 0) > 0
                          ? `${Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta.length : Number(chamada.pontos_coleta)} ${(Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta.length : Number(chamada.pontos_coleta)) === 1 ? 'ponto' : 'pontos'} de coleta`
                          : null,
                        chamada.equipamento
                          ? `Equipamento: ${chamada.equipamento}${chamada.exigir_equipamento ? ' (exigido)' : ''}`
                          : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  ) : null}
                  <p className="mt-2 text-sm text-gray-600">
                    {confirmados} de {necessarios} caminhões confirmados
                    {pendentes > 0 && ` · ${pendentes} aguardando resposta`}
                    {recusadas > 0 && ` · ${recusadas} ${recusadas === 1 ? 'recusou' : 'recusaram'}`}
                  </p>
                  {statusEfetivo === 'sem_motoristas' && (
                    <p className="mt-1 text-sm font-medium text-amber-800">
                      Encerrada sem motoristas — nenhuma oferta pendente restou para preencher as vagas.
                    </p>
                  )}
                  {recusadasOfertas.length > 0 && (
                    <p className="mt-1 text-sm text-gray-600">
                      Recusaram:{' '}
                      {recusadasOfertas.map((o) => (
                        o.motorista_nome
                          ? (o.decline_reason ? `${o.motorista_nome} (${o.decline_reason})` : o.motorista_nome)
                          : 'Motorista (nome não informado)'
                      )).join(', ')}
                    </p>
                  )}
                  <div
                    className="mt-1 h-2 overflow-hidden rounded-full bg-[#f2ead8]"
                    role="progressbar" aria-valuenow={confirmados} aria-valuemin={0} aria-valuemax={necessarios}
                    aria-label={`Progresso da chamada: ${confirmados} de ${necessarios} confirmados`}
                  >
                    <div className="h-full rounded-full bg-green-700" style={{ width: `${pct}%` }} />
                  </div>
                  {Number(chamada.total_tentativas) > 1
                    && Array.isArray(chamada.historico_tentativas)
                    && chamada.historico_tentativas.length > 0 && (
                    <p className="mt-1 text-xs text-gray-500">
                      Histórico das tentativas: {chamada.historico_tentativas.map((t) =>
                        `tentativa ${t.tentativa_numero} ${rotuloStatus(t.status_efetivo).toLowerCase()} (${t.confirmados}/${t.necessarios}${Number(t.recusadas) > 0 ? `, ${t.recusadas} recusaram` : ''})`).join(' · ')}
                      {chamada.historico_tentativas.length < Number(chamada.total_tentativas)
                        ? ' · tentativas anteriores fora da lista recente' : ''}
                    </p>
                  )}
                  {(chamada.pode_rechamar || chamada.pode_inserir_manual) && (
                    <div className="mt-3 space-y-2">
                      <div className="flex flex-wrap gap-2">
                        {chamada.pode_rechamar && (
                          <button
                            type="button" onClick={() => void rechamar(chamada)}
                            disabled={rechamandoId === chamada.id}
                            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                          >
                            <Megaphone size={15} aria-hidden="true" />
                            {rechamandoId === chamada.id ? 'Chamando…' : 'Chamar novamente'}
                          </button>
                        )}
                        {chamada.pode_inserir_manual && manualAbertaId !== chamada.id && (
                          <button
                            type="button" onClick={() => void abrirManual(chamada)}
                            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#ddd6c6] bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-[#f5efdd]"
                          >
                            <Truck size={15} aria-hidden="true" />
                            Inserir motorista manualmente
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-gray-500">
                        Chamar novamente reaproveita os mesmos dados e recalcula os motoristas pelas regras do sistema.
                        Inserção manual exige motivo e fica registrada: de imediato pode exigir aprovação do gestor;
                        após duas chamadas expiradas sem resposta ({Number(chamada.tentativas_expiradas_sem_resposta) || 0} até aqui),
                        insere direto com auditoria e ciência ao gestor.
                      </p>
                      {manualAbertaId === chamada.id && (
                        <div className="grid gap-2 rounded-xl border border-[#ddd6c6] bg-[#fffcf4] p-3">
                          <label className={labelCls} htmlFor={`manual-motorista-${chamada.id}`}>Motorista</label>
                          <select
                            id={`manual-motorista-${chamada.id}`}
                            value={manualMotoristaId}
                            onChange={(e) => setManualMotoristaId(e.target.value)}
                            className={inputCls}
                          >
                            <option value="">Selecione o motorista…</option>
                            {motoristasManual.map((m) => (
                              <option key={m.id} value={m.id}>{m.nome}{m.placa ? ` · ${m.placa}` : ''}</option>
                            ))}
                          </select>
                          <label className={labelCls} htmlFor={`manual-motivo-${chamada.id}`}>Motivo da inserção manual (obrigatório)</label>
                          <textarea
                            id={`manual-motivo-${chamada.id}`}
                            value={manualMotivo}
                            onChange={(e) => setManualMotivo(e.target.value)}
                            rows={2}
                            placeholder="Ex.: motorista já está na fazenda e confirmou por telefone"
                            className={inputCls}
                          />
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button" onClick={() => void enviarManual(chamada)}
                              disabled={manualEnviando}
                              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                            >
                              {manualEnviando ? 'Registrando…' : 'Confirmar inserção manual'}
                            </button>
                            <button
                              type="button" onClick={() => setManualAbertaId(null)}
                              disabled={manualEnviando}
                              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#ddd6c6] bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-[#f5efdd] disabled:opacity-50"
                            >
                              Voltar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {chamadaAberta(statusEfetivo) && (
                    <button
                      type="button" onClick={() => void cancelar(chamada)}
                      disabled={cancelandoId === chamada.id}
                      className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      <XCircle size={15} aria-hidden="true" />
                      {cancelandoId === chamada.id ? 'Cancelando…' : 'Cancelar chamada'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};
