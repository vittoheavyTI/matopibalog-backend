import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, HelpCircle, KeyRound, MailWarning, RefreshCw, Siren } from 'lucide-react';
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

function iconeServico(status: string) {
  if (status === 'ok') return <CheckCircle2 className="h-5 w-5 text-green-700" aria-hidden />;
  if (status === 'erro') return <Siren className="h-5 w-5 text-red-700" aria-hidden />;
  if (status === 'atencao') return <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden />;
  return <HelpCircle className="h-5 w-5 text-gray-500" aria-hidden />;
}

export const SaudeOperacao: React.FC = () => {
  const { user } = useAuth() as any;
  const [resumo, setResumo] = useState<any>(null);
  const [incidentes, setIncidentes] = useState<Incidente[]>([]);
  const [carregando, setCarregando] = useState(true);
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

  const carregar = useCallback(async () => {
    try {
      const [r, i, a] = await Promise.all([
        api.get('/observabilidade/resumo'),
        api.get('/observabilidade/incidentes', { params: filtro === 'todos' ? {} : { status: filtro } }),
        api.get('/observabilidade/auth-monitoramento', { params: { status: authFiltro } }).catch(() => ({ data: null })),
      ]);
      setResumo(r.data);
      setIncidentes(i.data?.incidentes || []);
      setAuthEventos(a.data?.eventos || []);
      setAuthResumo(a.data?.resumo || null);
      setAuthAviso(a.data && a.data.disponivel === false ? (a.data.aviso || null) : null);
      setErro(null);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar a saúde da operação.');
    } finally {
      setCarregando(false);
    }
  }, [filtro, authFiltro]);

  useEffect(() => {
    carregar();
    const t = setInterval(carregar, 30000);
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
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={carregar} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-green-600/60">
            <RefreshCw className="h-4 w-4" aria-hidden /> Atualizar
          </button>
          {user?.is_super_admin === true && (
            <button type="button" onClick={gerarTeste} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-800 px-4 py-2 text-sm font-semibold text-white hover:bg-green-900 focus-visible:ring-2 focus-visible:ring-green-600/60">
              <Siren className="h-4 w-4" aria-hidden /> Gerar incidente de teste
            </button>
          )}
        </div>
      </header>

      {erro && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{erro}</div>}
      {feedback && <div role="status" className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900">{feedback}</div>}
      {resumo && resumo.disponivel === false && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {resumo.aviso || 'Incidentes indisponíveis no momento.'}
        </div>
      )}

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
          ['Abertos', ultimas.abertos],
          ['Críticos/alta abertos', (ultimas.porSeveridade?.critica || 0) + (ultimas.porSeveridade?.alta || 0)],
          ['Alertas enviados (24 h)', ultimas.alertasEnviados],
        ].map(([rotulo, valor]) => (
          <article key={String(rotulo)} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{rotulo}</p>
            <p className="mt-1 text-3xl font-bold tabular-nums text-gray-900">{valor as number}</p>
          </article>
        ))}
      </section>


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
    </div>
  );
};
