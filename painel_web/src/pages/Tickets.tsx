import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, CheckCircle2, Clock, ExternalLink, LifeBuoy,
  MessageSquare, Paperclip, Plus, ShieldAlert, Ticket as TicketIcon,
} from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { ResumoCard } from '../components/ResumoCard';
import { CampoParametro, classeCampoParametro } from '../components/CardParametros';

// Tickets/SLA (Lote 7, prévia aprovada 2026-12-14): cliente abre e acompanha
// chamados no próprio escopo; analista trabalha a fila com contexto;
// super-admin define SLA e assume qualquer ticket. Página de trabalho:
// link real ↗ abre em outra aba sem sidebar (?modo=trabalho), mesma sessão
// e permissões; clique normal entra com sidebar.

const classeBotao = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 outline-none transition hover:bg-green-100 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeBotaoPrimario = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white outline-none transition hover:bg-green-800 focus-visible:ring-2 focus-visible:ring-green-600 disabled:opacity-50';
const classeCartao = 'rounded-2xl border border-gray-100 bg-white p-4 shadow-sm';

const statusRotulo: Record<string, string> = {
  novo: 'Novo', em_atendimento: 'Em atendimento', aguardando_cliente: 'Aguardando você',
  aguardando_gestor: 'Aguardando gestor', escalado: 'Escalado', resolvido: 'Resolvido',
  fechado: 'Fechado', reaberto: 'Reaberto',
};
// Categorias por parte do sistema: a categoria acompanha onde o problema
// está, sem oferecer combinação sem sentido (ex.: pagamento na Mesa).
const categoriasPorParte: Record<string, { valor: string; rotulo: string }[]> = {
  'Mesa de Frete': [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'documento', rotulo: 'Documento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'App do motorista': [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'acesso', rotulo: 'Acesso' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  Financeiro: [
    { valor: 'pagamento', rotulo: 'Pagamento' }, { valor: 'documento', rotulo: 'Documento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'Documentos fiscais (NF-e/MDF-e)': [
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'frete', rotulo: 'Frete' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
  'Usuários e permissões': [
    { valor: 'acesso', rotulo: 'Acesso' }, { valor: 'duvida', rotulo: 'Dúvida' },
    { valor: 'outro', rotulo: 'Outro' },
  ],
  Relatórios: [
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'duvida', rotulo: 'Dúvida' },
    { valor: 'outro', rotulo: 'Outro' },
  ],
  Outro: [
    { valor: 'frete', rotulo: 'Frete' }, { valor: 'acesso', rotulo: 'Acesso' },
    { valor: 'documento', rotulo: 'Documento' }, { valor: 'pagamento', rotulo: 'Pagamento' },
    { valor: 'duvida', rotulo: 'Dúvida' }, { valor: 'outro', rotulo: 'Outro' },
  ],
};
const sevClasse: Record<string, string> = {
  S1: 'border-red-200 bg-red-50 text-red-700', S2: 'border-amber-200 bg-amber-50 text-amber-800',
  S3: 'border-gray-200 bg-gray-50 text-gray-700', S4: 'border-gray-200 bg-white text-gray-500',
};

function relogioTexto(sla: any): string {
  if (!sla) return '—';
  if (sla.encerrado) return 'Encerrado';
  if (sla.pausado) return 'Pausado (aguardando cliente)';
  if (sla.estourado) return 'SLA estourado';
  const min = sla.restante_min ?? 0;
  if (min >= 1440) return `${Math.floor(min / 1440)}d restantes`;
  if (min >= 60) return `${Math.floor(min / 60)}h restantes`;
  return `${min} min restantes`;
}

export const Tickets: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isSuperAdmin = user?.is_super_admin === true;
  const ehFila = isSuperAdmin || user?.effective_permissions?.['tickets.view_all'] === true;
  const emTrabalho = searchParams.get('modo') === 'trabalho';

  const [tickets, setTickets] = useState<any[]>([]);
  const [indicadores, setIndicadores] = useState<any>(null);
  const [detalhe, setDetalhe] = useState<any>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [filtro, setFiltro] = useState('');
  const [busca, setBusca] = useState('');
  const [abrindo, setAbrindo] = useState(searchParams.get('abrir') === '1');
  const [enviando, setEnviando] = useState(false);
  const [mensagem, setMensagem] = useState('');
  const [interna, setInterna] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [resolucao, setResolucao] = useState('');
  const [slaDefs, setSlaDefs] = useState<any>(null);
  const [slaAberto, setSlaAberto] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [form, setForm] = useState({
    parte_sistema: 'Mesa de Frete', tipo: 'problema', categoria: 'frete',
    urgencia: 'normal', assunto: '', descricao: '',
    permissao_solicitada: '', gestor_id: '', justificativa: '',
  });
  const [gestores, setGestores] = useState<any[]>([]);
  const [responsaveis, setResponsaveis] = useState<any[]>([]);
  const [novoResponsavel, setNovoResponsavel] = useState('');
  const [decidindoAutorizacao, setDecidindoAutorizacao] = useState(false);
  const tokenAutorizacao = searchParams.get('autorizar') === '1' ? searchParams.get('token') : null;
  const decisaoAutorizacao = searchParams.get('decisao');

  const carregarLista = useCallback(async () => {
    setCarregando(true); setErro('');
    try {
      const params: Record<string, string> = {};
      if (ehFila) params.fila = '1';
      if (filtro === 'sem_responsavel') params.sem_responsavel = '1';
      if (filtro === 'vencendo') params.vencendo = '1';
      if (filtro === 'meus') params.meus = '1';
      const { data } = await api.get('/tickets', { params });
      if (data?.disponivel === false) setAviso(data.aviso || '');
      setTickets(data?.tickets || []);
      setIndicadores(data?.indicadores || null);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar os chamados.');
    } finally { setCarregando(false); }
  }, [ehFila, filtro]);

  const carregarDetalhe = useCallback(async () => {
    if (!id) { setDetalhe(null); return; }
    setCarregando(true); setErro('');
    try {
      const { data } = await api.get(`/tickets/${id}`);
      setDetalhe(data);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar o chamado.');
    } finally { setCarregando(false); }
  }, [id]);

  useEffect(() => {
    const abrir = () => setAbrindo(true);
    window.addEventListener('matopiba:abrir-chamado', abrir);
    return () => window.removeEventListener('matopiba:abrir-chamado', abrir);
  }, []);

  useEffect(() => {
    const avisoNav = (location.state as any)?.aviso;
    if (avisoNav) setAviso(avisoNav);
  }, [location.state]);

  useEffect(() => { queueMicrotask(() => { void (id ? carregarDetalhe() : carregarLista()); }); },
    [id, carregarDetalhe, carregarLista]);

  useEffect(() => {
    if (form.tipo !== 'acesso' || gestores.length > 0) return;
    api.get('/tickets/gestores').then((r) => {
      setGestores(r.data?.gestores || []);
    }).catch(() => setGestores([]));
  }, [form.tipo, gestores.length]);

  useEffect(() => {
    if (!id || !ehFila || responsaveis.length > 0) return;
    api.get('/tickets/fila/responsaveis').then((r) => {
      setResponsaveis(r.data?.responsaveis || []);
    }).catch(() => setResponsaveis([]));
  }, [id, ehFila, responsaveis.length]);

  async function confirmarAutorizacao() {
    if (!id || !tokenAutorizacao || decidindoAutorizacao) return;
    setDecidindoAutorizacao(true); setErro('');
    try {
      const { data } = await api.post(`/tickets/${id}/autorizar`, {
        token: tokenAutorizacao, decisao: decisaoAutorizacao,
      });
      setAviso(data.autorizacao_status === 'autorizada'
        ? 'Autorização registrada. A equipe de suporte aplica a permissão e confirma no chamado.'
        : 'Recusa registrada. Nenhuma permissão foi alterada.');
      navigate(`/tickets/${id}`, { replace: true });
      await carregarDetalhe();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível registrar a decisão.');
    } finally { setDecidindoAutorizacao(false); }
  }

  async function baixarAnexo(anexo: any) {
    if (!detalhe) return;
    try {
      const { data } = await api.get(`/tickets/${detalhe.id}/anexos/${anexo.id}/url`);
      window.open(data.url, '_blank', 'noreferrer');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível abrir o anexo.');
    }
  }

  async function enviarChamado(event: React.FormEvent) {
    event.preventDefault();
    if (enviando) return;
    setEnviando(true); setErro('');
    try {
      const dados = new FormData();
      Object.entries(form).forEach(([k, v]) => { if (v) dados.append(k, v); });
      dados.append('tela', window.location.pathname);
      const input = formRef.current?.querySelector<HTMLInputElement>('input[type="file"]');
      Array.from(input?.files || []).slice(0, 5).forEach((f) => dados.append('anexos', f));
      const { data } = await api.post('/tickets', dados, { headers: { 'Content-Type': 'multipart/form-data' } });
      setAbrindo(false);
      navigate(`/tickets/${data.id}${emTrabalho ? '?modo=trabalho' : ''}`, {
        state: data.anexos_falharam > 0
          ? { aviso: `Chamado aberto, mas ${data.anexos_falharam} anexo(s) não subiram. Envie de novo pela resposta ou abra outro chamado só com o anexo.` }
          : undefined,
      });
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível abrir o chamado.');
    } finally { setEnviando(false); }
  }

  async function acao(nome: string, extra: Record<string, unknown> = {}) {
    if (!detalhe || enviando) return;
    setEnviando(true); setErro('');
    try {
      const { data } = await api.post(`/tickets/${detalhe.id}/acoes`, { acao: nome, motivo, resolucao, ...extra });
      setDetalhe({ ...detalhe, ...data });
      setMotivo(''); setResolucao('');
      await carregarDetalhe();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível executar a ação.');
    } finally { setEnviando(false); }
  }

  async function assumirSuper() {
    if (!detalhe || enviando) return;
    setEnviando(true); setErro('');
    try {
      await api.post(`/tickets/${detalhe.id}/assumir-super`, { motivo });
      setMotivo('');
      await carregarDetalhe();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível assumir o chamado.');
    } finally { setEnviando(false); }
  }

  async function enviarMensagem() {
    if (!detalhe || !mensagem.trim() || enviando) return;
    setEnviando(true); setErro('');
    try {
      await api.post(`/tickets/${detalhe.id}/mensagens`, {
        corpo: mensagem.trim(), visibilidade: interna ? 'interna' : 'cliente',
      });
      setMensagem(''); setInterna(false);
      await carregarDetalhe();
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível enviar a mensagem.');
    } finally { setEnviando(false); }
  }

  async function abrirSla() {
    setSlaAberto((v) => !v);
    if (slaDefs) return;
    try {
      const { data } = await api.get('/tickets/sla/definicoes');
      setSlaDefs(data?.definicoes || null);
    } catch { setErro('Não foi possível carregar as definições de SLA.'); }
  }

  async function salvarSla() {
    setEnviando(true);
    try {
      const { data } = await api.put('/tickets/sla/definicoes', { definicoes: slaDefs });
      setAviso(data.aviso || 'Definições salvas para tickets novos.');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível salvar o SLA.');
    } finally { setEnviando(false); }
  }

  const visiveis = tickets.filter((t) => !busca
    || `${t.codigo} ${t.assunto}`.toLowerCase().includes(busca.toLowerCase()));

  return (
    <div className="mx-auto max-w-6xl p-4">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <LifeBuoy className="text-green-700" size={21} aria-hidden="true" />
        <h1 className="text-xl font-bold text-gray-800">{ehFila ? 'Fila de tickets' : 'Meus chamados'}</h1>
        <span className="ml-auto flex flex-wrap gap-2">
          <a href="/tickets?modo=trabalho" target="_blank" rel="noreferrer"
            title="Abre só esta página em outra aba, sem sidebar. Ctrl/Shift+clique e clique do meio no item da sidebar fazem o mesmo."
            className={classeBotao}>
            Abrir em outra aba <ExternalLink size={14} aria-hidden="true" /> sem sidebar
          </a>
          <button type="button" className={classeBotaoPrimario} onClick={() => setAbrindo((v) => !v)}>
            <Plus size={16} aria-hidden="true" /> Abrir chamado
          </button>
          {isSuperAdmin && (
            <button type="button" className={classeBotao} onClick={abrirSla} aria-expanded={slaAberto}>
              Definições SLA (super-admin)
            </button>
          )}
        </span>
      </div>
      <p className="mb-3 text-xs text-gray-500">
        {ehFila
          ? 'Quem espera, há quanto tempo, quem resolve e quando estoura — numa tela só.'
          : 'Você abre, acompanha e responde sem sair do sistema. Só aparecem chamados do seu escopo.'}
      </p>

      {aviso && <p className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800" role="status">{aviso}</p>}
      {erro && <p className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">{erro}</p>}

      {id && tokenAutorizacao && ['autorizada', 'recusada'].includes(decisaoAutorizacao || '') && (
        <section className="mb-3 rounded-2xl border border-amber-300 bg-amber-50 p-4" aria-label="Autorização do gestor">
          <h2 className="text-sm font-bold uppercase tracking-wide text-amber-900">Decisão do gestor</h2>
          <p className="mt-1 text-sm text-amber-900">
            Você abriu o link para <strong>{decisaoAutorizacao === 'autorizada' ? 'autorizar' : 'recusar'}</strong> a
            elevação de permissão deste chamado. Nada muda até confirmar aqui.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={classeBotaoPrimario} disabled={decidindoAutorizacao} onClick={confirmarAutorizacao}>
              {decidindoAutorizacao ? 'Registrando…' : decisaoAutorizacao === 'autorizada' ? 'Confirmar autorização' : 'Confirmar recusa'}
            </button>
            <button type="button" className={classeBotao} onClick={() => navigate(`/tickets/${id}`, { replace: true })}>
              Agora não
            </button>
          </div>
        </section>
      )}

      {isSuperAdmin && slaAberto && slaDefs && (
        <section className={`${classeCartao} mb-3`} aria-label="Definições de SLA">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-gray-700">Definições administrativas — só super-admin</h2>
          <p className="mb-3 text-xs text-gray-500">Valem para tickets novos; aberto mantém a regra com que nasceu. Toda mudança entra na auditoria.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {['S1', 'S2', 'S3', 'S4'].map((sev) => (
              <div key={sev} className="space-y-2 rounded-xl border border-gray-100 p-3">
                <strong className="text-sm">{sev}</strong>
                <CampoParametro label="Primeira resposta (min)">
                  <input type="number" min="1" className={classeCampoParametro} value={slaDefs[sev]?.primeira_resposta_min ?? ''}
                    onChange={(e) => setSlaDefs({ ...slaDefs, [sev]: { ...slaDefs[sev], primeira_resposta_min: Number(e.target.value) } })} />
                </CampoParametro>
                <CampoParametro label="Resolução (min)">
                  <input type="number" min="1" className={classeCampoParametro} value={slaDefs[sev]?.resolucao_min ?? ''}
                    onChange={(e) => setSlaDefs({ ...slaDefs, [sev]: { ...slaDefs[sev], resolucao_min: Number(e.target.value) } })} />
                </CampoParametro>
              </div>
            ))}
          </div>
          <button type="button" className={`${classeBotaoPrimario} mt-3`} onClick={salvarSla} disabled={enviando}>Salvar definições</button>
        </section>
      )}

      {abrindo && (
        <form ref={formRef} onSubmit={enviarChamado} className={`${classeCartao} mb-3 space-y-3`} aria-label="Abrir chamado">
          <h2 className="text-sm font-bold uppercase tracking-wide text-gray-700">Abrir chamado</h2>
          <div className="grid gap-3 md:grid-cols-3">
            <CampoParametro label="Parte do sistema">
              <select className={classeCampoParametro} value={form.parte_sistema} onChange={(e) => {
                const parte = e.target.value;
                const cats = categoriasPorParte[parte] || categoriasPorParte.Outro;
                setForm({ ...form, parte_sistema: parte, categoria: cats.some((c) => c.valor === form.categoria) ? form.categoria : cats[0].valor });
              }}>
                {['Mesa de Frete', 'App do motorista', 'Financeiro', 'Documentos fiscais (NF-e/MDF-e)', 'Usuários e permissões', 'Relatórios', 'Outro'].map((p) => <option key={p}>{p}</option>)}
              </select>
            </CampoParametro>
            <CampoParametro label="Tipo de chamado">
              <select className={classeCampoParametro} value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}>
                <option value="problema">Problema / erro</option>
                <option value="duvida">Dúvida</option>
                <option value="acesso">Solicitação de acesso / permissão</option>
                <option value="melhoria">Melhoria / sugestão</option>
              </select>
            </CampoParametro>
            <CampoParametro label="Categoria">
              <select className={classeCampoParametro} value={form.categoria} onChange={(e) => setForm({ ...form, categoria: e.target.value })}>
                {(categoriasPorParte[form.parte_sistema] || categoriasPorParte.Outro).map((c) => (
                  <option key={c.valor} value={c.valor}>{c.rotulo}</option>
                ))}
              </select>
            </CampoParametro>
            <CampoParametro label="Urgência percebida">
              <select className={classeCampoParametro} value={form.urgencia} onChange={(e) => setForm({ ...form, urgencia: e.target.value })}>
                <option value="normal">Normal</option>
                <option value="alta">Alta — está travando a operação</option>
                <option value="baixa">Baixa — pode esperar</option>
              </select>
            </CampoParametro>
            <div className="md:col-span-2">
              <CampoParametro label="Assunto">
                <input className={classeCampoParametro} value={form.assunto} onChange={(e) => setForm({ ...form, assunto: e.target.value })} required />
              </CampoParametro>
            </div>
          </div>
          <CampoParametro label="Descreva o que aconteceu">
            <textarea className={classeCampoParametro} rows={4} value={form.descricao}
              onChange={(e) => setForm({ ...form, descricao: e.target.value })} required />
          </CampoParametro>
          {form.tipo === 'acesso' && (
            <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-sm text-amber-900">
                <strong>Solicitação de acesso exige autorização do gestor.</strong> Ao enviar, o gestor recebe
                e-mail para autorizar ou recusar. Sem a autorização dele, a permissão não é elevada.
              </p>
              <div className="grid gap-3 md:grid-cols-3">
                <CampoParametro label="Permissão solicitada">
                  <input className={classeCampoParametro} value={form.permissao_solicitada}
                    onChange={(e) => setForm({ ...form, permissao_solicitada: e.target.value })}
                    placeholder="Ex.: Financeiro — ver valores" required />
                </CampoParametro>
                <CampoParametro label="Gestor que autoriza">
                  <select className={classeCampoParametro} value={form.gestor_id}
                    onChange={(e) => setForm({ ...form, gestor_id: e.target.value })} required>
                    <option value="">Selecione o gestor</option>
                    {gestores.map((g) => <option key={g.id} value={g.id}>{g.nome || g.email}</option>)}
                  </select>
                </CampoParametro>
                <CampoParametro label="Justificativa">
                  <input className={classeCampoParametro} value={form.justificativa}
                    onChange={(e) => setForm({ ...form, justificativa: e.target.value })} required />
                </CampoParametro>
              </div>
            </div>
          )}
          <CampoParametro label="Imagens e documentos (opcional)">
            <input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.pdf,.doc,.docx,.xls,.xlsx,.txt"
              className={classeCampoParametro} aria-describedby="anexos-ajuda" />
          </CampoParametro>
          <p id="anexos-ajuda" className="text-xs text-gray-500">
            Aceitos: imagem (PNG/JPG/WebP), PDF, Word, Excel e TXT · até 10 MB por arquivo · máximo 5 arquivos.
            <strong> Nunca envie senha, chave ou código de acesso</strong> no chamado ou em anexo.
          </p>
          <div className="flex gap-2">
            <button type="submit" className={classeBotaoPrimario} disabled={enviando}>
              {enviando ? 'Enviando…' : 'Enviar chamado'}
            </button>
            <button type="button" className={classeBotao} onClick={() => setAbrindo(false)}>Cancelar</button>
          </div>
        </form>
      )}

      {carregando ? (
        <p className="py-8 text-center text-sm text-gray-400">Carregando chamados…</p>
      ) : id && detalhe ? (
        <div className="space-y-3">
          <Link to={`/tickets${emTrabalho ? '?modo=trabalho' : ''}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-green-800 hover:underline">
            <ArrowLeft size={16} aria-hidden="true" /> Voltar à {ehFila ? 'fila' : 'lista'}
          </Link>
          <section className={classeCartao} aria-label="Detalhe do chamado">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${sevClasse[detalhe.severidade]}`}>{detalhe.severidade}</span>
              <strong className="text-gray-800">{detalhe.codigo} · {detalhe.assunto}</strong>
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700">{statusRotulo[detalhe.status] || detalhe.status}</span>
              <span className={`inline-flex items-center gap-1 text-xs font-semibold ${detalhe.sla?.estourado ? 'text-red-700' : detalhe.sla?.em_risco ? 'text-amber-700' : 'text-gray-600'}`}>
                <Clock size={13} aria-hidden="true" /> {relogioTexto(detalhe.sla)}
              </span>
              <a href={`/tickets/${detalhe.id}?modo=trabalho`} target="_blank" rel="noreferrer"
                className="ml-auto inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-green-800 hover:underline">
                Abrir em outra aba <ExternalLink size={12} aria-hidden="true" /> sem sidebar
              </a>
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm text-gray-700">{detalhe.descricao}</p>
            {(detalhe.solicitante || detalhe.empresa) && (
              <p className="mt-2 text-xs text-gray-500">
                Solicitante: <strong>{detalhe.solicitante?.nome || '—'}</strong>
                {detalhe.solicitante?.email ? ` · ${detalhe.solicitante.email}` : ''}
                {detalhe.solicitante?.telefone ? ` · ${detalhe.solicitante.telefone}` : ''}
                {detalhe.empresa ? ` · Empresa: ${detalhe.empresa.nome}` : ''}
                {(detalhe.empresa?.planos?.nome || detalhe.empresa?.planos?.[0]?.nome)
                  ? ` · Plano: ${detalhe.empresa.planos.nome || detalhe.empresa.planos[0].nome}` : ''}
                {detalhe.parte_sistema ? ` · Parte do sistema: ${detalhe.parte_sistema}` : ''}
                {detalhe.contexto?.tela ? ` · Tela: ${detalhe.contexto.tela}` : ''}
                {detalhe.responsavel ? ` · Responsável: ${detalhe.responsavel.nome || detalhe.responsavel.email}` : ' · Sem responsável'}
                {detalhe.primeira_resposta_ate ? ` · Primeira resposta até ${new Date(detalhe.primeira_resposta_ate).toLocaleString('pt-BR')}` : ''}
                {detalhe.resolucao_ate ? ` · Resolução até ${new Date(detalhe.resolucao_ate).toLocaleString('pt-BR')}` : ''}
                {detalhe.autorizacao_status ? ` · Autorização do gestor: ${detalhe.autorizacao_status}` : ''}
                {detalhe.permissao_solicitada ? ` · Permissão solicitada: ${detalhe.permissao_solicitada}` : ''}
              </p>
            )}
            {(detalhe.contato?.whatsapp || detalhe.contato?.teams) && (
              <div className="mt-2 flex flex-wrap gap-2">
                {detalhe.contato.whatsapp && (
                  <a href={detalhe.contato.whatsapp} target="_blank" rel="noreferrer" className={classeBotao}>WhatsApp do solicitante</a>
                )}
                {detalhe.contato.teams && (
                  <a href={detalhe.contato.teams} target="_blank" rel="noreferrer" className={classeBotao}>Teams do solicitante</a>
                )}
              </div>
            )}
            {(detalhe.anexos || []).length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-gray-600">
                {detalhe.anexos.map((a: any) => (
                  <li key={a.id} className="flex items-center gap-1">
                    <Paperclip size={12} aria-hidden="true" /> {a.nome} ({Math.round(a.tamanho / 1024)} KB)
                    <button type="button" className="ml-1 font-semibold text-green-800 hover:underline" onClick={() => baixarAnexo(a)}>
                      Abrir anexo
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {ehFila && (
            <section className={classeCartao} aria-label="Ações do analista">
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">Trabalhar este ticket</h2>
              <div className="grid gap-3 md:grid-cols-2">
                <CampoParametro label="Motivo (escalar, pausar, transferir, assumir como super-admin)">
                  <input className={classeCampoParametro} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
                </CampoParametro>
                <CampoParametro label="Resolução registrada">
                  <input className={classeCampoParametro} value={resolucao} onChange={(e) => setResolucao(e.target.value)} />
                </CampoParametro>
              </div>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <CampoParametro label="Transferir para (analista ou super-admin)">
                  <select className={classeCampoParametro} value={novoResponsavel}
                    onChange={(e) => setNovoResponsavel(e.target.value)}>
                    <option value="">Selecione o novo responsável</option>
                    {responsaveis.filter((r) => r.id !== detalhe.responsavel_id).map((r) => (
                      <option key={r.id} value={r.id}>{r.nome || r.email}{r.is_super_admin ? ' (super-admin)' : ''}</option>
                    ))}
                  </select>
                </CampoParametro>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={classeBotao} disabled={enviando} onClick={() => acao('assumir')}>Assumir</button>
                <button type="button" className={classeBotao} disabled={enviando || !novoResponsavel}
                  onClick={() => acao('transferir', { responsavel_id: novoResponsavel })}>Transferir</button>
                <button type="button" className={classeBotao} disabled={enviando} onClick={() => acao('escalar')}>Escalar</button>
                <button type="button" className={classeBotao} disabled={enviando} onClick={() => acao('pausar')}>Pausar (aguardando cliente)</button>
                <button type="button" className={classeBotao} disabled={enviando} onClick={() => acao('retomar')}>Retomar</button>
                <button type="button" className={classeBotaoPrimario} disabled={enviando} onClick={() => acao('resolver')}>
                  <CheckCircle2 size={16} aria-hidden="true" /> Resolver
                </button>
                {isSuperAdmin && (
                  <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:opacity-50"
                    disabled={enviando} onClick={assumirSuper}>
                    <ShieldAlert size={16} aria-hidden="true" /> Assumir como super-admin
                  </button>
                )}
              </div>
              {!isSuperAdmin && (
                <p className="mt-2 text-xs text-gray-500">Travou? Escale — assumir ticket de outro analista por cima é prerrogativa do super-admin.</p>
              )}
            </section>
          )}

          <section className={classeCartao} aria-label="Linha do tempo">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-gray-700">
              <MessageSquare size={15} aria-hidden="true" /> Linha do tempo
            </h2>
            <ol className="space-y-2">
              {[
                ...(detalhe.mensagens || []).map((m: any) => ({ ...m, _tipo: 'mensagem' })),
                ...(detalhe.eventos || []).map((e: any) => ({ ...e, _tipo: 'evento' })),
              ].sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em))).map((item: any) => (
                item._tipo === 'mensagem' ? (
                  <li key={`m-${item.id}`} className={`rounded-xl border p-3 text-sm ${item.visibilidade === 'interna' ? 'border-amber-200 bg-amber-50' : item.visibilidade === 'sistema' ? 'border-gray-200 bg-gray-50' : 'border-green-100 bg-green-50/50'}`}>
                    <span className="text-[11px] font-bold uppercase text-gray-500">
                      {item.visibilidade === 'interna' ? 'Nota interna' : item.visibilidade === 'sistema' ? 'Sistema' : 'Mensagem'}
                      {' · '}{new Date(item.criado_em).toLocaleString('pt-BR')}
                    </span>
                    <p className="mt-1 whitespace-pre-wrap text-gray-800">{item.corpo}</p>
                  </li>
                ) : (
                  <li key={`e-${item.id}`} className="text-xs text-gray-500">
                    {new Date(item.criado_em).toLocaleString('pt-BR')} · {item.tipo}
                    {item.detalhe?.motivo ? ` — ${item.detalhe.motivo}` : ''}
                  </li>
                )
              ))}
            </ol>
            {(detalhe.emails || []).length > 0 && (
              <p className="mt-3 text-xs text-gray-500">
                E-mails registrados: {(detalhe.emails || []).map((e: any) => `${e.evento} → ${e.para} (${e.enviado ? 'enviado' : e.motivo || 'não enviado'})`).join(' · ')}
              </p>
            )}
            <div className="mt-3 space-y-2">
              <CampoParametro label={interna ? 'Nota interna (cliente não vê)' : 'Responder'}>
                <textarea className={classeCampoParametro} rows={3} value={mensagem}
                  onChange={(e) => setMensagem(e.target.value)} />
              </CampoParametro>
              <div className="flex flex-wrap items-center gap-3">
                {ehFila && (
                  <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-gray-700">
                    <input type="checkbox" checked={interna} onChange={(e) => setInterna(e.target.checked)} className="h-5 w-5" />
                    Nota interna
                  </label>
                )}
                <button type="button" className={classeBotaoPrimario} disabled={enviando || !mensagem.trim()} onClick={enviarMensagem}>
                  Enviar
                </button>
                {['resolvido', 'fechado'].includes(detalhe.status) && (
                  <button type="button" className={classeBotao} disabled={enviando} onClick={() => acao('reabrir')}>Reabrir chamado</button>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : (
        <>
          {indicadores && (
            <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-5">
              <ResumoCard label="Abertos" valor={String(indicadores.abertos)} acao="Ver todos" ativo={!filtro} onClick={() => setFiltro('')} />
              <ResumoCard label="Sem responsável" valor={String(indicadores.sem_responsavel)} acao="Ver sem responsável" ativo={filtro === 'sem_responsavel'} onClick={() => setFiltro(filtro === 'sem_responsavel' ? '' : 'sem_responsavel')} />
              <ResumoCard label="SLA em risco" valor={String(indicadores.em_risco)} cor={indicadores.em_risco ? 'text-amber-700' : undefined} acao="Ver em risco" ativo={filtro === 'vencendo'} onClick={() => setFiltro(filtro === 'vencendo' ? '' : 'vencendo')} />
              <ResumoCard label="SLA estourado" valor={String(indicadores.estourados)} cor={indicadores.estourados ? 'text-red-700' : undefined} acao="Ver estourados" ativo={filtro === 'vencendo'} onClick={() => setFiltro('vencendo')} />
              <ResumoCard label="Comigo" valor={String(indicadores.comigo)} acao="Minha fila" ativo={filtro === 'meus'} onClick={() => setFiltro(filtro === 'meus' ? '' : 'meus')} />
            </div>
          )}
          <div className="mb-3">
            <CampoParametro label="Buscar por número ou assunto">
              <input className={classeCampoParametro} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Ex.: ML-1041" />
            </CampoParametro>
          </div>
          <div className="rounded-2xl border border-gray-100 bg-white">
            {visiveis.length === 0 ? (
              <div className="p-8 text-center">
                <TicketIcon className="mx-auto mb-2 text-green-600" size={22} aria-hidden="true" />
                <p className="text-sm text-gray-400">Nenhum chamado aqui. {ehFila ? 'A fila está limpa.' : 'Abra um chamado pelo botão acima.'}</p>
              </div>
            ) : visiveis.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3 last:border-0">
                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${sevClasse[t.severidade]}`}>{t.severidade}</span>
                <div className="min-w-0 flex-1">
                  <Link to={`/tickets/${t.id}${emTrabalho ? '?modo=trabalho' : ''}`}
                    className="font-semibold text-gray-800 hover:underline">
                    {t.codigo} · {t.assunto}
                  </Link>
                  <p className="text-xs text-gray-500">
                    {statusRotulo[t.status] || t.status} · {t.categoria}
                    {t.responsavel_id ? ' · com responsável' : ' · sem responsável'}
                  </p>
                </div>
                <span className={`inline-flex items-center gap-1 text-xs font-semibold ${t.sla?.estourado ? 'text-red-700' : t.sla?.em_risco ? 'text-amber-700' : 'text-gray-600'}`}>
                  {t.sla?.estourado ? <AlertTriangle size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />}
                  {relogioTexto(t.sla)}
                </span>
                <a href={`/tickets/${t.id}?modo=trabalho`} target="_blank" rel="noreferrer"
                  title="Abrir este ticket em outra aba, sem sidebar"
                  className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-green-800 hover:underline">
                  Outra aba <ExternalLink size={12} aria-hidden="true" />
                </a>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
