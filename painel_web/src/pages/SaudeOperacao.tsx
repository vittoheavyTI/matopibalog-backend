import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Bot, CheckCircle2, HelpCircle, KeyRound, MailWarning, RefreshCw, Siren } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';

// Saúde da Operação (Observabilidade Fase 1): semáforo por serviço e
// incidentes recentes, para saber do problema antes de o cliente ligar.
// Exclusiva do super-admin (menu, rota e API); gestor/administrador da empresa não acessa.

type Servico = { chave: string; rotulo: string; status: string; detalhe?: string };
type Incidente = {
  id: string;
  severity: string;
  kind: string;
  method?: string | null;
  path?: string | null;
  status_code?: number | null;
  message: string;
  duration_ms?: number | null;
  status: string;
  alert_status: string;
  alert_detail?: string | null;
  created_at: string;
  fingerprint?: string;
  empresa_id?: string | null;
  actor_user_id?: string | null;
  correlation_id?: string | null;
  ocorrencias?: number;
  primeira_em?: string;
  ultima_em?: string;
  duracao_max_ms?: number | null;
  duracao_media_ms?: number | null;
  empresas_afetadas?: string[];
};

const SEVERIDADE: Record<string, { rotulo: string; classe: string }> = {
  critica: { rotulo: 'Crítica', classe: 'bg-red-100 text-red-800' },
  alta: { rotulo: 'Alta', classe: 'bg-orange-100 text-orange-800' },
  media: { rotulo: 'Média', classe: 'bg-amber-100 text-amber-800' },
};

const ALERTA: Record<string, string> = {
  enviado: 'Alerta enviado',
  suprimido: 'Alerta suprimido (anti-ruído)',
  sem_configuracao: 'Alerta não configurado',
  erro: 'Falha ao alertar',
  nao_enviado: 'Sem alerta',
};

type EventoAuth = {
  id: string; tipo: string; severidade: string; email_mascarado?: string | null;
  client_type?: string | null; detalhe?: string | null; status: string;
  created_at: string; ocorrencias?: number; primeira_em?: string; ultima_em?: string;
  contato?: { nome?: string | null; email?: string | null; telefone?: string | null; tipo?: string | null } | null;
  empresa?: { nome?: string | null; tipo?: string | null } | null;
};

const TIPO_AUTH: Record<string, string> = {
  cadastro_pendente_confirmacao: 'Cadastro aguardando confirmação',
  login_email_nao_confirmado: 'Login barrado: e-mail não confirmado',
  login_falha: 'Falha de login',
  login_conta_inativa: 'Conta inativa tentou entrar',
  login_perfil_incompleto: 'Perfil incompleto no login',
  login_motorista_painel: 'Motorista tentou o painel web',
  reenvio_confirmacao: 'Pediu reenvio da confirmação',
  esqueceu_senha: 'Pediu recuperação de senha',
  codigo_empresa_falha: 'Código da empresa recusado',
  confirmacao_liberada_manual: 'Confirmação liberada manualmente',
};

// Métricas reais mínimas (Frente C): agregados da janela vindos de
// GET /observabilidade/metricas. Fontes rotuladas pelo que são: chamada de
// frete, rotas de ESCRITA auditadas (não é latência de leitura) e
// incidentes 5xx/lentidão (rabo da distribuição).
type JanelaMetricas = '24h' | '7d' | '30d';
const JANELAS_METRICAS: { valor: JanelaMetricas; rotulo: string }[] = [
  { valor: '24h', rotulo: '24 h' },
  { valor: '7d', rotulo: '7 dias' },
  { valor: '30d', rotulo: '30 dias' },
];

function formatarMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  return `${(ms / 60000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} min`;
}

function formatarTaxa(taxa: number | null | undefined): string {
  if (taxa == null || !Number.isFinite(taxa)) return '—';
  return `${(taxa * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

function iconeServico(status: string) {
  if (status === 'ok') return <CheckCircle2 className="h-5 w-5 text-green-700" aria-hidden />;
  if (status === 'erro') return <Siren className="h-5 w-5 text-red-700" aria-hidden />;
  if (status === 'atencao') return <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden />;
  return <HelpCircle className="h-5 w-5 text-gray-500" aria-hidden />;
}

// Incidentes vivem dentro da Saúde (é ela que os demonstra); sem botão próprio.
type Subpagina = 'saude' | 'acesso' | 'ia';

export const SaudeOperacao: React.FC = () => {
  const { user } = useAuth() as any;
  // Ao abrir a página, a primeira subpágina é sempre a saúde; as demais
  // ficam nos botões, sem empilhar tudo um abaixo do outro.
  const [subpagina, setSubpagina] = useState<Subpagina>('saude');
  const abrirSubpagina = (aba: Subpagina) => setSubpagina(aba);
  const [resumo, setResumo] = useState<any>(null);
  const [incidentes, setIncidentes] = useState<Incidente[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [atualizando, setAtualizando] = useState(false);
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState<Date | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<'aberto' | 'resolvido' | 'todos'>('aberto');
  const [detalheId, setDetalheId] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<any>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [authEventos, setAuthEventos] = useState<EventoAuth[]>([]);
  const [authResumo, setAuthResumo] = useState<any>(null);
  const [authAviso, setAuthAviso] = useState<string | null>(null);
  const [authFiltro, setAuthFiltro] = useState<'aberto' | 'contatado' | 'resolvido' | 'todos'>('aberto');
  const [ia, setIa] = useState<any>(null);
  const [iaForm, setIaForm] = useState<any>(null);
  const [iaSalvando, setIaSalvando] = useState(false);
  const [reconciliando, setReconciliando] = useState<string | null>(null);
  const [tetosEmpresa, setTetosEmpresa] = useState<Record<string, string>>({});
  const [metricas, setMetricas] = useState<any>(null);
  const [janelaMetricas, setJanelaMetricas] = useState<JanelaMetricas>('7d');
  const [metricasErro, setMetricasErro] = useState<string | null>(null);
  const [carregandoMetricas, setCarregandoMetricas] = useState(true);

  // Métricas têm janela própria: trocar a janela não recarrega a página toda,
  // e falha aqui não derruba o restante da Saúde.
  const carregarMetricas = useCallback(async (janela: JanelaMetricas) => {
    setCarregandoMetricas(true);
    try {
      const { data } = await api.get('/observabilidade/metricas', { params: { janela } });
      setMetricas(data);
      setMetricasErro(null);
    } catch (e: any) {
      setMetricasErro(e?.response?.data?.message || 'Não foi possível carregar as métricas da operação.');
    } finally {
      setCarregandoMetricas(false);
    }
  }, []);

  useEffect(() => { void carregarMetricas(janelaMetricas); }, [carregarMetricas, janelaMetricas]);

  const carregar = useCallback(async (manual = false) => {
    if (manual) setAtualizando(true);
    try {
      const [r, i, a] = await Promise.all([
        api.get('/observabilidade/resumo'),
        api.get('/observabilidade/incidentes', { params: filtro === 'todos' ? {} : { status: filtro } }),
        api.get('/observabilidade/auth-monitoramento', { params: { status: authFiltro } }).catch(() => ({ data: null })),
      ]);
      if (user?.is_super_admin === true) {
        api.get('/ai/admin/controle').then(({ data }) => {
          if (!data?.config) return;
          setIa(data);
          setIaForm((atual: any) => atual || {
            habilitada: data.config.habilitada, teto_mensal_usd: data.config.teto_mensal_usd,
            voz_habilitada: data.config.voz_habilitada, voz_ws_url: data.config.voz_ws_url || '',
            empresas_piloto: (data.config.empresas_piloto || []).join(', '),
            chat_mensagens_dia: data.config.quotas.chat_mensagens_dia,
            voz_minutos_mes: data.config.quotas.voz_minutos_mes,
            voz_sessoes_dia: data.config.quotas.voz_sessoes_dia,
            voz_duracao_max_minutos: data.config.quotas.voz_duracao_max_minutos,
            preco_entrada_usd_1m: data.config.precos.entrada_usd_1m,
            preco_saida_usd_1m: data.config.precos.saida_usd_1m,
            preco_voz_usd_minuto: data.config.precos.voz_usd_minuto,
            teto_mensal_empresa_usd: data.config.teto_mensal_empresa_usd || 0,
            voz_custo_zero_confirmado: data.config.voz_custo_zero_confirmado === true,
            preco_voz_modelo_usd_minuto: data.config.precos.voz_componentes?.modelo || 0,
            preco_voz_stt_usd_minuto: data.config.precos.voz_componentes?.stt || 0,
            preco_voz_tts_usd_minuto: data.config.precos.voz_componentes?.tts || 0,
            preco_voz_telefonia_usd_minuto: data.config.precos.voz_componentes?.telefonia || 0,
            preco_voz_infraestrutura_usd_minuto: data.config.precos.voz_componentes?.infraestrutura || 0,
            max_tokens_saida: data.config.max_tokens_saida,
          });
        }).catch(() => setIa(null));
      }
      setResumo(r.data);
      setIncidentes(i.data?.incidentes || []);
      setAuthEventos(a.data?.eventos || []);
      setAuthResumo(a.data?.resumo || null);
      setAuthAviso(a.data && a.data.disponivel === false ? (a.data.aviso || null) : null);
      setErro(null);
      setUltimaAtualizacao(new Date());
      if (manual) setFeedback('Saúde da Operação atualizada agora.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar a saúde da operação.');
    } finally {
      setCarregando(false);
      if (manual) setAtualizando(false);
    }
  }, [filtro, authFiltro, user?.is_super_admin]);

  useEffect(() => {
    carregar();
    const t = setInterval(() => { void carregar(); }, 30000);
    return () => clearInterval(t);
  }, [carregar]);

  const abrirDetalhe = async (inc: Incidente) => {
    if (detalheId === inc.id) { setDetalheId(null); setDetalhe(null); return; }
    setDetalheId(inc.id); setDetalhe(null); setCarregandoDetalhe(true);
    try {
      const { data } = await api.get(`/observabilidade/incidentes/${inc.id}`);
      setDetalhe(data);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar o detalhe do incidente.');
    } finally { setCarregandoDetalhe(false); }
  };

  const alternarStatus = async (inc: Incidente) => {
    const novo = inc.status === 'aberto' ? 'resolvido' : 'aberto';
    try {
      if ((inc.ocorrencias || 1) > 1 && inc.fingerprint) {
        await api.patch(`/observabilidade/incidentes/grupo/${inc.fingerprint}`, { status: novo });
        setFeedback(novo === 'resolvido' ? `Grupo de ${inc.ocorrencias} ocorrências marcado como resolvido.` : 'Grupo reaberto.');
      } else {
        await api.patch(`/observabilidade/incidentes/${inc.id}`, { status: novo });
        setFeedback(novo === 'resolvido' ? 'Incidente marcado como resolvido.' : 'Incidente reaberto.');
      }
      setDetalheId(null); setDetalhe(null);
      await carregar();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível atualizar o incidente.');
    }
  };

  const gerarTeste = async () => {
    try {
      const { data } = await api.post('/observabilidade/teste');
      setFeedback(`Incidente de teste registrado. ${ALERTA[data.alert_status] || data.alert_status}${data.alert_detail ? `: ${data.alert_detail}` : ''}`);
      setFiltro('aberto');
      abrirSubpagina('saude');
      await carregar();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível gerar o incidente de teste.');
    }
  };

  const agirAuth = async (ev: EventoAuth, acao: 'contatado' | 'resolvido' | 'aberto' | 'reenviar' | 'liberar') => {
    try {
      if (acao === 'reenviar') {
        const { data } = await api.post(`/observabilidade/auth-monitoramento/${ev.id}/reenviar-confirmacao`);
        setFeedback(data.message || 'Link de confirmação reenviado.');
      } else if (acao === 'liberar') {
        const motivo = window.prompt('Motivo da liberação (contato e conferência realizados):');
        if (!motivo) return;
        const { data } = await api.post(`/observabilidade/auth-monitoramento/${ev.id}/liberar`, { motivo });
        setFeedback(data.message || 'Conta liberada.');
      } else {
        await api.patch(`/observabilidade/auth-monitoramento/${ev.id}`, { status: acao });
        setFeedback(acao === 'contatado' ? 'Marcado como contatado.' : acao === 'resolvido' ? 'Evento resolvido.' : 'Evento reaberto.');
      }
      await carregar();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível concluir a ação.');
    }
  };

  const salvarIA = async () => {
    if (!iaForm) return;
    setIaSalvando(true);
    try {
      const { data } = await api.put('/ai/admin/controle', {
        ...iaForm,
        teto_mensal_usd: Number(iaForm.teto_mensal_usd) || 0,
        voz_ws_url: iaForm.voz_ws_url?.trim() || null,
        empresas_piloto: String(iaForm.empresas_piloto || '').split(',').map((x: string) => x.trim()).filter(Boolean),
        chat_mensagens_dia: Number(iaForm.chat_mensagens_dia) || 0,
        voz_minutos_mes: Number(iaForm.voz_minutos_mes) || 0,
        voz_sessoes_dia: Number(iaForm.voz_sessoes_dia) || 0,
        voz_duracao_max_minutos: Number(iaForm.voz_duracao_max_minutos) || 0,
        preco_entrada_usd_1m: Number(iaForm.preco_entrada_usd_1m) || 0,
        preco_saida_usd_1m: Number(iaForm.preco_saida_usd_1m) || 0,
        preco_voz_usd_minuto: Number(iaForm.preco_voz_usd_minuto) || 0,
        teto_mensal_empresa_usd: Number(iaForm.teto_mensal_empresa_usd) || 0,
        voz_custo_zero_confirmado: iaForm.voz_custo_zero_confirmado === true,
        preco_voz_modelo_usd_minuto: Number(iaForm.preco_voz_modelo_usd_minuto) || 0,
        preco_voz_stt_usd_minuto: Number(iaForm.preco_voz_stt_usd_minuto) || 0,
        preco_voz_tts_usd_minuto: Number(iaForm.preco_voz_tts_usd_minuto) || 0,
        preco_voz_telefonia_usd_minuto: Number(iaForm.preco_voz_telefonia_usd_minuto) || 0,
        preco_voz_infraestrutura_usd_minuto: Number(iaForm.preco_voz_infraestrutura_usd_minuto) || 0,
        max_tokens_saida: Number(iaForm.max_tokens_saida) || 1000,
      });
      setIa(data); setIaForm(null);
      setFeedback('Controle de IA atualizado. Vale imediatamente para novas chamadas.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar o controle de IA.');
    } finally { setIaSalvando(false); }
  };

  const reconciliarReserva = async (reserva: any, acao: 'consumida' | 'liberada') => {
    const motivo = window.prompt(acao === 'consumida'
      ? 'Motivo para confirmar o consumo pela estimativa reservada:'
      : 'Motivo e prova de que não houve cobrança do provedor:');
    if (!motivo || motivo.trim().length < 3) return;
    setReconciliando(reserva.id);
    try {
      const { data } = await api.post(`/ai/admin/controle/reservas/${reserva.id}/reconciliar`, { acao, motivo: motivo.trim() });
      setIa(data);
      setFeedback(acao === 'consumida' ? 'Reserva reconciliada como consumida.' : 'Reserva reconciliada como liberada sem cobrança.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível reconciliar a reserva.');
    } finally { setReconciliando(null); }
  };

  const salvarTetoEmpresa = async (empresa: any) => {
    const bruto = tetosEmpresa[empresa.empresa_id];
    const valor = bruto === undefined || bruto.trim() === '' ? null : Number(bruto);
    if (valor !== null && (!Number.isFinite(valor) || valor < 0)) {
      setErro('Teto da empresa inválido: informe um valor maior ou igual a zero, ou deixe vazio para usar o padrão.');
      return;
    }
    try {
      const { data } = await api.put(`/ai/admin/controle/empresas/${empresa.empresa_id}`, { teto_mensal_usd: valor });
      setIa(data);
      setFeedback(valor === null ? 'Empresa voltou ao teto padrão.' : 'Teto mensal da empresa atualizado.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar o teto da empresa.');
    }
  };

  // IA só existe para super-admin com controle carregado; fora disso, volta à saúde.
  const subpaginaEfetiva: Subpagina = subpagina === 'ia' && !(user?.is_super_admin === true && ia) ? 'saude' : subpagina;
  const servicos: Servico[] = resumo?.servicos || [];
  const ultimas = resumo?.ultimas24h || { total: 0, abertos: 0, porSeveridade: {}, alertasEnviados: 0 };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900">
            <Activity className="h-6 w-6 text-green-800" aria-hidden /> Saúde da Operação
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            Erros e lentidão em tempo quase real, para agir antes de o cliente ligar.
            {resumo?.escopo === 'empresa' ? ' Mostrando apenas a sua empresa.' : ' Mostrando a plataforma inteira.'}
            {ultimaAtualizacao && <> Atualizado às {ultimaAtualizacao.toLocaleTimeString('pt-BR')}.</>}
          </p>
        </div>
      </header>

      {erro && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{erro}</div>}
      {feedback && <div role="status" className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900">{feedback}</div>}
      {resumo && resumo.disponivel === false && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {resumo.aviso || 'Incidentes indisponíveis no momento.'}
        </div>
      )}

      <nav aria-label="Subpáginas e ações da Saúde da Operação" className="flex flex-wrap gap-2">
        {([
          ['saude', 'Saúde', ultimas.abertos],
          ['acesso', 'Acesso e validações', authResumo?.pendentesConfirmacao ?? null],
          ...(user?.is_super_admin === true && ia ? [['ia', 'Controle de IA', ia.mes?.incertas || null] as const] : []),
        ] as [Subpagina, string, number | null][]).map(([aba, rotulo, contador]) => (
          <button
            key={aba}
            type="button"
            aria-pressed={subpaginaEfetiva === aba}
            onClick={() => abrirSubpagina(aba)}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-green-600/60 ${subpaginaEfetiva === aba ? 'bg-green-800 text-white' : 'border border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`}
          >
            {rotulo}
            {contador != null && contador > 0 && (
              <span aria-label={`${contador} pendente${contador === 1 ? '' : 's'}`} className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${subpaginaEfetiva === aba ? 'bg-white text-green-900' : 'bg-amber-100 text-amber-900'}`}>{contador}</span>
            )}
          </button>
        ))}
        <span className="ms-auto flex flex-wrap gap-2">
          <button type="button" onClick={() => { void carregar(true); void carregarMetricas(janelaMetricas); }} disabled={atualizando} aria-busy={atualizando} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60 disabled:cursor-wait disabled:opacity-70">
            <RefreshCw className={`h-4 w-4 ${atualizando ? 'animate-spin' : ''}`} aria-hidden /> {atualizando ? 'Atualizando…' : 'Atualizar'}
          </button>
          {user?.is_super_admin === true && (
            <button type="button" onClick={gerarTeste} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-green-800 px-4 py-2 text-sm font-semibold text-white hover:bg-green-900 focus-visible:ring-2 focus-visible:ring-green-600/60">
              <Siren className="h-4 w-4" aria-hidden /> Gerar incidente de teste
            </button>
          )}
        </span>
      </nav>

      {subpaginaEfetiva === 'saude' && (
      <>
      <section aria-label="Serviços" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {servicos.map((s) => (
          <article key={s.chave} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex items-center gap-2">{iconeServico(s.status)}<h2 className="text-sm font-bold text-gray-900">{s.rotulo}</h2></div>
            <p className="mt-2 text-xs leading-5 text-gray-600">{s.detalhe || '—'}</p>
          </article>
        ))}
      </section>

      <section aria-label="Resumo de 24 horas" className="grid gap-3 sm:grid-cols-4">
        {[
          ['Incidentes (24 h)', ultimas.total],
          ['Abertos (desses)', ultimas.abertos],
          ['Críticos/alta abertos', (ultimas.porSeveridade?.critica || 0) + (ultimas.porSeveridade?.alta || 0)],
          ['Alertas enviados (24 h)', ultimas.alertasEnviados],
        ].map(([rotulo, valor]) => (
          <article key={String(rotulo)} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{rotulo}</p>
            <p className="mt-1 text-3xl font-bold tabular-nums text-gray-900">{valor as number}</p>
          </article>
        ))}
      </section>
      </>
      )}

      {subpaginaEfetiva === 'ia' && user?.is_super_admin === true && ia && (
        <section aria-label="Controle de IA" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
          <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
            <Bot className="h-5 w-5 text-green-800" aria-hidden /> Controle de IA — custos e quotas
          </h2>
          <p className="mb-4 mt-1 text-sm text-gray-600">
            Teto mensal garantido por reserva antes de cada chamada: duas chamadas simultâneas não passam do limite.
            {ia.fonte === 'painel' ? ' Configuração do painel (vale sobre o servidor).' : ' Configuração vinda do servidor (salvar aqui passa a valer o painel).'}
          </p>
          {ia.aviso && <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{ia.aviso}</div>}
          {ia.mes && (
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ['Consumido no mês', `US$ ${Number(ia.mes.consumido_usd).toFixed(2)}`],
                ['Reservado agora', `US$ ${Number(ia.mes.reservado_usd).toFixed(2)}`],
                ['Incerto a reconciliar', `US$ ${Number(ia.mes.incerto_usd || 0).toFixed(2)} (${ia.mes.incertas || 0})`],
                ['Restante do teto', `US$ ${Number(ia.mes.restante_usd).toFixed(2)}`],
                ['Chamadas no mês', ia.mes.chamadas],
                ['Mensagens hoje', ia.mes.mensagens_hoje],
                ['Sessões de voz hoje', ia.mes.sessoes_voz_hoje],
                ['Minutos de voz no mês', Number(ia.mes.minutos_voz_mes).toFixed(1)],
                ['Tokens (entrada/saída)', `${ia.mes.tokens_entrada} / ${ia.mes.tokens_saida}`],
              ].map(([rotulo, valor]) => (
                <article key={String(rotulo)} className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{rotulo}</p>
                  <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">{valor as any}</p>
                </article>
              ))}
            </div>
          )}
          {ia.mes?.componentes && (
            <div className="mb-4 rounded-xl border border-gray-100 bg-gray-50 p-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Custo do mês por componente</h3>
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-gray-800">
                {([
                  ['modelo', 'Modelo'], ['stt', 'STT (transcrição)'], ['tts', 'TTS (síntese)'],
                  ['telefonia', 'Telefonia'], ['infraestrutura', 'Infraestrutura/tráfego'],
                  ['nao_discriminado', 'Não discriminado'],
                ] as const).map(([chave, rotulo]) => (
                  <span key={chave}>{rotulo}: <strong className="tabular-nums">US$ {Number(ia.mes.componentes[chave] || 0).toFixed(2)}</strong></span>
                ))}
              </div>
            </div>
          )}
          {ia.por_empresa?.length > 0 && (
            <div className="mb-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="text-xs uppercase tracking-wide text-gray-500">
                  <th className="py-2 pr-3">Empresa</th><th className="py-2 pr-3">Consumido</th>
                  <th className="py-2 pr-3">Reservado</th><th className="py-2 pr-3">Incerto</th><th className="py-2 pr-3">Teto empresa</th><th className="py-2 pr-3">Restante</th><th className="py-2 pr-3">Chamadas</th><th className="py-2 pr-3">Min. voz</th><th className="py-2">Teto individual (US$)</th>
                </tr></thead>
                <tbody>
                  {ia.por_empresa.map((e: any) => (
                    <tr key={e.empresa_id || 'plataforma'} className="border-t border-gray-100">
                      <td className="py-2 pr-3 font-semibold text-gray-800">{e.empresa_nome}</td>
                      <td className="py-2 pr-3 tabular-nums">US$ {Number(e.consumido_usd).toFixed(2)}</td>
                      <td className="py-2 pr-3 tabular-nums">US$ {Number(e.reservado_usd).toFixed(2)}</td>
                      <td className="py-2 pr-3 tabular-nums">US$ {Number(e.incerto_usd || 0).toFixed(2)}</td>
                      <td className="py-2 pr-3 tabular-nums">{e.teto_mensal_usd > 0 ? `US$ ${Number(e.teto_mensal_usd).toFixed(2)}` : 'Sem teto individual'}</td>
                      <td className="py-2 pr-3 tabular-nums">{e.restante_usd === null || e.restante_usd === undefined ? '—' : `US$ ${Number(e.restante_usd).toFixed(2)}`}</td>
                      <td className="py-2 pr-3 tabular-nums">{e.chamadas}</td>
                      <td className="py-2 pr-3 tabular-nums">{Number(e.minutos_voz).toFixed(1)}</td>
                      <td className="py-2">
                        {e.empresa_id ? (
                          <span className="flex items-center gap-2">
                            <input type="number" min="0" step="any" aria-label={`Teto individual de ${e.empresa_nome}`}
                              placeholder={e.teto_override_usd === null || e.teto_override_usd === undefined ? 'Padrão' : String(e.teto_override_usd)}
                              value={tetosEmpresa[e.empresa_id] ?? ''}
                              onChange={(ev) => setTetosEmpresa({ ...tetosEmpresa, [e.empresa_id]: ev.target.value })}
                              className="min-h-11 w-28 rounded-xl border border-gray-300 px-3 py-2 tabular-nums focus-visible:ring-2 focus-visible:ring-green-600/60" />
                            <button type="button" onClick={() => salvarTetoEmpresa(e)}
                              className="min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
                              Salvar teto
                            </button>
                          </span>
                        ) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {ia.reconciliar?.length > 0 && (
            <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="text-sm font-bold text-amber-950">Reservas incertas a reconciliar ({ia.reconciliar.length})</h3>
              <p className="mt-1 text-sm text-amber-900">
                Estas reservas seguem comprometendo o teto e as quotas pela estimativa. Confirme o consumo ou libere somente com prova de que o provedor não cobrou.
              </p>
              <ul className="mt-3 divide-y divide-amber-100">
                {ia.reconciliar.map((r: any) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0 text-sm text-amber-950">
                      <strong>{r.empresa_nome || 'Plataforma (super-admin)'}</strong>
                      {' · '}{r.tipo === 'voz_sessao' ? 'Sessão de voz' : r.tipo === 'chat_mensagem' ? 'Mensagem' : 'Chamada de chat'}
                      {' · estimativa US$ '}{Number(r.custo_estimado_usd || 0).toFixed(4)}
                      <span className="block text-xs text-amber-800">
                        {new Date(r.criada_em).toLocaleString('pt-BR')} · {r.status === 'incerta' ? 'incerta' : 'reservada expirada'}{r.detalhe ? ` · ${r.detalhe}` : ''}
                      </span>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button type="button" disabled={reconciliando === r.id} onClick={() => reconciliarReserva(r, 'consumida')}
                        className="min-h-11 rounded-xl bg-amber-900 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-950 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-amber-700/60">
                        Consumida pela estimativa
                      </button>
                      <button type="button" disabled={reconciliando === r.id} onClick={() => reconciliarReserva(r, 'liberada')}
                        className="min-h-11 rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-amber-700/60">
                        Liberada sem cobrança
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {iaForm && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-800">
                <input type="checkbox" checked={iaForm.habilitada} onChange={(e) => setIaForm({ ...iaForm, habilitada: e.target.checked })} />
                Assistente ligado (kill-switch)
              </label>
              <label className="flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-800">
                <input type="checkbox" checked={iaForm.voz_habilitada} onChange={(e) => setIaForm({ ...iaForm, voz_habilitada: e.target.checked })} />
                Voz ligada
              </label>
              <label className="flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-800">
                <input type="checkbox" checked={iaForm.voz_custo_zero_confirmado === true} onChange={(e) => setIaForm({ ...iaForm, voz_custo_zero_confirmado: e.target.checked })} />
                Custo de voz realmente zero (inclusive infraestrutura)
              </label>
              {([
                ['teto_mensal_usd', 'Teto mensal global (US$)'],
                ['teto_mensal_empresa_usd', 'Teto mensal padrão por empresa (US$; 0 = sem teto individual)'],
                ['chat_mensagens_dia', 'Mensagens/dia por empresa'],
                ['voz_minutos_mes', 'Minutos de voz/mês por empresa'],
                ['voz_sessoes_dia', 'Sessões de voz/dia por empresa'],
                ['voz_duracao_max_minutos', 'Duração máxima da sessão (min)'],
                ['preco_entrada_usd_1m', 'Preço entrada (US$/1M tokens)'],
                ['preco_saida_usd_1m', 'Preço saída (US$/1M tokens)'],
                ['preco_voz_modelo_usd_minuto', 'Voz: modelo (US$/minuto)'],
                ['preco_voz_stt_usd_minuto', 'Voz: STT/transcrição (US$/minuto)'],
                ['preco_voz_tts_usd_minuto', 'Voz: TTS/síntese (US$/minuto)'],
                ['preco_voz_telefonia_usd_minuto', 'Voz: telefonia (US$/minuto)'],
                ['preco_voz_infraestrutura_usd_minuto', 'Voz: infraestrutura/tráfego (US$/minuto)'],
                ['max_tokens_saida', 'Máx. tokens de saída/chamada'],
              ] as const).map(([campo, rotulo]) => (
                <label key={campo} className="text-sm font-semibold text-gray-700">
                  {rotulo}
                  <input type="number" min="0" step="any" value={iaForm[campo]}
                    onChange={(e) => setIaForm({ ...iaForm, [campo]: e.target.value })}
                    className="mt-1 min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 tabular-nums focus-visible:ring-2 focus-visible:ring-green-600/60" />
                </label>
              ))}
              <label className="text-sm font-semibold text-gray-700 sm:col-span-2">
                URL de voz (wss://…)
                <input type="text" value={iaForm.voz_ws_url} placeholder="wss://voz.exemplo.com.br"
                  onChange={(e) => setIaForm({ ...iaForm, voz_ws_url: e.target.value })}
                  className="mt-1 min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 focus-visible:ring-2 focus-visible:ring-green-600/60" />
              </label>
              <label className="text-sm font-semibold text-gray-700 sm:col-span-2 lg:col-span-3">
                Empresas do piloto (IDs separados por vírgula; vazio = todas)
                <input type="text" value={iaForm.empresas_piloto}
                  onChange={(e) => setIaForm({ ...iaForm, empresas_piloto: e.target.value })}
                  className="mt-1 min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 focus-visible:ring-2 focus-visible:ring-green-600/60" />
              </label>
              <div className="sm:col-span-2 lg:col-span-3">
                <button type="button" disabled={iaSalvando} onClick={salvarIA}
                  className="min-h-11 rounded-xl bg-green-800 px-5 py-2 text-sm font-semibold text-white hover:bg-green-900 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-green-600/60">
                  {iaSalvando ? 'Salvando…' : 'Salvar controle de IA'}
                </button>
                <p className="mt-2 text-xs text-gray-500">Sem preços por componente configurados (ou confirmação de custo zero), a voz não é liberada; modelo local ainda tem infraestrutura. Sem preços do modelo, provedor pago de chat não é liberado. Desligar aqui corta novas chamadas na hora; sessões de voz abertas podem encerrar.</p>
              </div>
            </div>
          )}
        </section>
      )}

      {subpaginaEfetiva === 'acesso' && (
      <section aria-label="Acesso e validações" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
            <KeyRound className="h-5 w-5 text-green-800" aria-hidden /> Acesso e validações
          </h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar eventos de acesso">
            {(['aberto', 'contatado', 'resolvido', 'todos'] as const).map((f) => (
              <button key={f} type="button" aria-pressed={authFiltro === f} onClick={() => setAuthFiltro(f)}
                className={`min-h-11 rounded-full px-4 py-2 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-green-600/60 ${authFiltro === f ? 'bg-green-800 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
                {f === 'aberto' ? 'Abertos' : f === 'contatado' ? 'Contatados' : f === 'resolvido' ? 'Resolvidos' : 'Todos'}
              </button>
            ))}
          </div>
        </div>
        <p className="mb-4 text-sm text-gray-600">
          Cadastro sem confirmar o e-mail, login barrado ou falho e reenvios — para contatar e liberar antes de a pessoa desistir.
          {authResumo ? ` Pendências de confirmação: ${authResumo.pendentesConfirmacao} · falhas de login (24 h): ${authResumo.falhasLogin24h}.` : ''}
        </p>
        {authAviso && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{authAviso}</div>
        )}
        {authEventos.length === 0 ? (
          <p className="py-6 text-center text-sm text-gray-500">Nenhum evento de acesso neste filtro.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {authEventos.map((ev) => (
              <li key={`${ev.tipo}-${ev.id}`} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${ev.severidade === 'alta' ? 'bg-amber-100 text-amber-900' : 'bg-gray-100 text-gray-700'}`}>
                        {TIPO_AUTH[ev.tipo] || ev.tipo}
                      </span>
                      <span className="text-xs text-gray-500">
                        {new Date(ev.ultima_em || ev.created_at).toLocaleString('pt-BR')}
                        {(ev.ocorrencias || 1) > 1 ? ` · ${ev.ocorrencias} ocorrências` : ''}
                        {ev.client_type ? ` · ${ev.client_type}` : ''}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-gray-800">
                      {ev.contato?.nome ? <strong>{ev.contato.nome}</strong> : null}
                      {ev.contato?.email ? ` ${ev.contato.email}` : (ev.email_mascarado ? ` ${ev.email_mascarado}` : '')}
                      {ev.contato?.telefone ? ` · ${ev.contato.telefone}` : ''}
                      {ev.empresa?.nome ? ` · ${ev.empresa.nome}` : ''}
                    </p>
                    {ev.detalhe && <p className="mt-0.5 text-xs text-gray-500">{ev.detalhe}</p>}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {ev.contato?.email && ev.status !== 'resolvido' && (
                      <>
                        <button type="button" onClick={() => agirAuth(ev, 'reenviar')}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
                          <MailWarning className="h-4 w-4" aria-hidden /> Reenviar confirmação
                        </button>
                        <button type="button" onClick={() => agirAuth(ev, 'liberar')}
                          className="min-h-11 rounded-xl bg-green-800 px-3 py-2 text-sm font-semibold text-white hover:bg-green-900 focus-visible:ring-2 focus-visible:ring-green-600/60">
                          Liberar conta
                        </button>
                      </>
                    )}
                    {ev.status === 'aberto' && (
                      <button type="button" onClick={() => agirAuth(ev, 'contatado')}
                        className="min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
                        Marcar contatado
                      </button>
                    )}
                    {ev.status !== 'resolvido' ? (
                      <button type="button" onClick={() => agirAuth(ev, 'resolvido')}
                        className="min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
                        Resolver
                      </button>
                    ) : (
                      <button type="button" onClick={() => agirAuth(ev, 'aberto')}
                        className="min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
                        Reabrir
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      {/* Incidentes dentro da Saúde, logo abaixo do resumo que os demonstra. */}
      {subpaginaEfetiva === 'saude' && (
      <section aria-label="Incidentes" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-gray-900">Incidentes</h2>
          <div className="flex gap-2" role="group" aria-label="Filtrar incidentes">
            {(['aberto', 'resolvido', 'todos'] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filtro === f}
                onClick={() => setFiltro(f)}
                className={`min-h-11 rounded-full px-4 py-2 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-green-600/60 ${filtro === f ? 'bg-green-800 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
              >
                {f === 'aberto' ? 'Abertos' : f === 'resolvido' ? 'Resolvidos' : 'Todos'}
              </button>
            ))}
          </div>
        </div>

        {carregando ? (
          <p className="py-8 text-center text-sm text-gray-500">Carregando incidentes…</p>
        ) : incidentes.length === 0 ? (
          <p className="py-8 text-center text-sm text-gray-500">Nenhum incidente neste filtro. Operação tranquila por aqui.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {incidentes.map((inc) => (
              <li key={inc.id} className="py-4">
               <div className="flex flex-wrap items-start justify-between gap-3">
                <button type="button" onClick={() => abrirDetalhe(inc)} aria-expanded={detalheId === inc.id}
                  className="min-w-0 flex-1 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-green-600/60">
                  <span className="sr-only">Ver detalhes do incidente</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${SEVERIDADE[inc.severity]?.classe || 'bg-gray-100 text-gray-700'}`}>
                      {SEVERIDADE[inc.severity]?.rotulo || inc.severity}
                    </span>
                    <span className="font-mono text-sm font-semibold text-gray-900">
                      {inc.method || ''} {inc.path || inc.kind}{inc.status_code ? ` · ${inc.status_code}` : ''}
                    </span>
                    <span className="text-xs text-gray-500">{new Date(inc.created_at).toLocaleString('pt-BR')}</span>
                  </div>
                  <p className="mt-1 break-words text-sm text-gray-700">{inc.message}</p>
                  <p className="mt-1 text-xs text-gray-500">
                    {ALERTA[inc.alert_status] || inc.alert_status}
                    {(inc.ocorrencias || 1) > 1 ? ` · ${inc.ocorrencias} ocorrências agrupadas` : ''}
                    {inc.duracao_max_ms != null ? ` · máx ${inc.duracao_max_ms} ms` : (inc.duration_ms != null ? ` · ${inc.duration_ms} ms` : '')}
                    {inc.status === 'resolvido' ? ' · Resolvido' : ' · Aberto'}
                    {' · Clique para detalhes'}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => alternarStatus(inc)}
                  className="min-h-11 shrink-0 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60"
                >
                  {inc.status === 'aberto' ? ((inc.ocorrencias || 1) > 1 ? `Resolver grupo (${inc.ocorrencias})` : 'Marcar resolvido') : 'Reabrir'}
                </button>
               </div>
               {detalheId === inc.id && (
                 <div className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800">
                   {carregandoDetalhe ? <p>Carregando detalhes…</p> : detalhe ? (
                     <div className="space-y-2">
                       <p><strong>Empresa:</strong> {detalhe.empresa?.nome || detalhe.empresa?.id || 'Plataforma (sem empresa)'} </p>
                       <p><strong>Usuário:</strong> {detalhe.usuario ? `${detalhe.usuario.nome || ''} ${detalhe.usuario.email || ''}`.trim() : 'Não identificado'}</p>
                       <p><strong>Correlação:</strong> <span className="font-mono text-xs">{detalhe.incidente?.correlation_id || '—'}</span></p>
                       <p><strong>Ocorrências:</strong> {detalhe.total_ocorrencias} · primeira {new Date(detalhe.primeira_em).toLocaleString('pt-BR')} · última {new Date(detalhe.ultima_em).toLocaleString('pt-BR')}</p>
                       <p><strong>Alerta:</strong> {ALERTA[detalhe.incidente?.alert_status] || detalhe.incidente?.alert_status}{detalhe.incidente?.alert_detail ? ` — ${detalhe.incidente.alert_detail}` : ''}</p>
                       <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900"><strong>Sugestão:</strong> {detalhe.sugestao}</p>
                       <ul className="max-h-40 space-y-1 overflow-auto text-xs text-gray-600">
                         {(detalhe.ocorrencias || []).slice(0, 20).map((o: any) => (
                           <li key={o.id}>{new Date(o.created_at).toLocaleString('pt-BR')} · {o.status_code || '—'}{o.duration_ms != null ? ` · ${o.duration_ms} ms` : ''} · {o.message}</li>
                         ))}
                       </ul>
                     </div>
                   ) : <p>Detalhe indisponível.</p>}
                 </div>
               )}
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      {/* Métricas reais mínimas, abaixo dos incidentes, na mesma Saúde. */}
      {subpaginaEfetiva === 'saude' && (
      <section aria-label="Métricas da operação" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-gray-900">Métricas</h2>
          <div className="flex gap-2" role="group" aria-label="Janela das métricas">
            {JANELAS_METRICAS.map(({ valor, rotulo }) => (
              <button
                key={valor}
                type="button"
                aria-pressed={janelaMetricas === valor}
                onClick={() => setJanelaMetricas(valor)}
                className={`min-h-11 rounded-full px-4 py-2 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-green-600/60 ${janelaMetricas === valor ? 'bg-green-800 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
              >
                {rotulo}
              </button>
            ))}
          </div>
        </div>
        <p className="mb-4 text-sm text-gray-600">
          Chamadas de frete, rotas de escrita e incidentes criados na janela
          {metricas?.escopo === 'empresa' ? ', só da empresa em exibição' : ', da plataforma inteira'}.
          {metricas?.geradoEm ? ` Gerado às ${new Date(metricas.geradoEm).toLocaleTimeString('pt-BR')}.` : ''}
        </p>

        {metricasErro && (
          <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{metricasErro}</div>
        )}
        {(metricas?.avisos || []).map((aviso: string) => (
          <div key={aviso} role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{aviso}</div>
        ))}

        {carregandoMetricas && !metricas ? (
          <p className="py-8 text-center text-sm text-gray-500">Carregando métricas…</p>
        ) : metricas && (
          <div className="space-y-6">
            <div>
              <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-500">Chamada de frete</h3>
              {metricas.chamada?.disponivel ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {[
                      ['Chamadas na janela', `${metricas.chamada.chamadas.total} (${metricas.chamada.chamadas.por_status.preenchida} preenchidas, ${metricas.chamada.chamadas.por_status.expirada} expiradas, ${metricas.chamada.chamadas.por_status.cancelada} canceladas, ${metricas.chamada.chamadas.por_status.aberta} abertas)`],
                      ['Taxa de preenchimento', `${formatarTaxa(metricas.chamada.chamadas.taxa_preenchimento)} das encerradas (n=${metricas.chamada.chamadas.encerradas})`],
                      ['Tempo mediano até o aceite', `${formatarMs(metricas.chamada.ofertas.por_status.aceita.tempos.p50_ms)} (n=${metricas.chamada.ofertas.por_status.aceita.tempos.n})`],
                      ['Tempo até o aceite (p95)', `${formatarMs(metricas.chamada.ofertas.por_status.aceita.tempos.p95_ms)} (n=${metricas.chamada.ofertas.por_status.aceita.tempos.n})`],
                      ['Taxa de recusa', `${formatarTaxa(metricas.chamada.ofertas.por_status.recusada.taxa_sobre_resolvidas)} das ofertas resolvidas (n=${metricas.chamada.ofertas.resolvidas})`],
                      ['Taxa de expiração/perda', `${formatarTaxa(metricas.chamada.ofertas.resolvidas ? (metricas.chamada.ofertas.por_status.expirada.n + metricas.chamada.ofertas.por_status.perdida.n) / metricas.chamada.ofertas.resolvidas : null)} das ofertas resolvidas (n=${metricas.chamada.ofertas.resolvidas})`],
                    ].map(([rotulo, valor]) => (
                      <article key={rotulo} className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{rotulo}</p>
                        <p className="mt-1 text-base font-bold tabular-nums text-gray-900">{valor}</p>
                      </article>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-gray-500">
                    Ofertas por chamada: {metricas.chamada.chamadas.ofertas_por_chamada ?? '—'} em média
                    ({metricas.chamada.ofertas.total} ofertas, {metricas.chamada.ofertas.por_status.pendente.n} ainda pendentes).
                    Tempo até preencher (aproximado, até o último aceite): mediano {formatarMs(metricas.chamada.chamadas.tempo_ate_preencher_aprox.p50_ms)},
                    p95 {formatarMs(metricas.chamada.chamadas.tempo_ate_preencher_aprox.p95_ms)} (n={metricas.chamada.chamadas.tempo_ate_preencher_aprox.n}).
                  </p>
                </>
              ) : (
                <p className="text-sm text-gray-600">{metricas.chamada?.aviso || 'Métricas da chamada indisponíveis.'}</p>
              )}
            </div>

            <div>
              <h3 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-500">Rotas de escrita mais lentas (auditoria)</h3>
              <p className="mb-2 text-xs text-gray-500">
                Só requisições que alteram estado e foram auditadas (POST/PUT/PATCH/DELETE) — não mede leitura de tela.
                Erro 5xx e lentidão acima de 3 s também aparecem na lista de incidentes acima.
              </p>
              {metricas.rotas?.escritas?.disponivel ? (
                metricas.rotas.escritas.itens.length === 0 ? (
                  <p className="py-4 text-center text-sm text-gray-500">Nenhuma escrita auditada na janela.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead><tr className="text-xs uppercase tracking-wide text-gray-500">
                        <th className="py-2 pr-3">Rota</th><th className="py-2 pr-3">n</th>
                        <th className="py-2 pr-3">Erro</th><th className="py-2 pr-3">Mediano (p50)</th><th className="py-2">p95</th>
                      </tr></thead>
                      <tbody>
                        {metricas.rotas.escritas.itens.map((rota: any) => (
                          <tr key={`${rota.metodo} ${rota.rota}`} className="border-t border-gray-100">
                            <td className="py-2 pr-3 font-mono text-xs font-semibold text-gray-800">{rota.metodo} {rota.rota}</td>
                            <td className="py-2 pr-3 tabular-nums">{rota.n}</td>
                            <td className="py-2 pr-3 tabular-nums">{formatarTaxa(rota.taxa_erro)} ({rota.erros_4xx + rota.erros_5xx})</td>
                            <td className="py-2 pr-3 tabular-nums">{formatarMs(rota.tempos.p50_ms)}</td>
                            <td className="py-2 tabular-nums">{formatarMs(rota.tempos.p95_ms)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : (
                <p className="text-sm text-gray-600">{metricas.rotas?.escritas?.aviso || 'Métricas de rotas de escrita indisponíveis.'}</p>
              )}
            </div>

            <div>
              <h3 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-500">Incidentes por rota</h3>
              <p className="mb-2 text-xs text-gray-500">
                Somente erro 5xx, exceção e lentidão registrados como incidente — é o rabo da distribuição, não a latência normal da rota.
              </p>
              {metricas.rotas?.incidentes?.disponivel ? (
                metricas.rotas.incidentes.itens.length === 0 ? (
                  <p className="py-4 text-center text-sm text-gray-500">Nenhum incidente na janela.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead><tr className="text-xs uppercase tracking-wide text-gray-500">
                        <th className="py-2 pr-3">Rota</th><th className="py-2 pr-3">n</th>
                        <th className="py-2 pr-3">Erro 5xx</th><th className="py-2 pr-3">Lentidão</th><th className="py-2">Duração p95</th>
                      </tr></thead>
                      <tbody>
                        {metricas.rotas.incidentes.itens.map((rota: any) => (
                          <tr key={`${rota.metodo} ${rota.rota}`} className="border-t border-gray-100">
                            <td className="py-2 pr-3 font-mono text-xs font-semibold text-gray-800">{rota.metodo} {rota.rota}</td>
                            <td className="py-2 pr-3 tabular-nums">{rota.n}</td>
                            <td className="py-2 pr-3 tabular-nums">{rota.erro_5xx}</td>
                            <td className="py-2 pr-3 tabular-nums">{rota.lentidao}</td>
                            <td className="py-2 tabular-nums">{formatarMs(rota.tempos.p95_ms)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : (
                <p className="text-sm text-gray-600">{metricas.rotas?.incidentes?.aviso || 'Incidentes por rota indisponíveis.'}</p>
              )}
            </div>
          </div>
        )}
      </section>
      )}
    </div>
  );
};
