import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageSquare, QrCode, Search, Send, ShieldAlert, Users } from 'lucide-react';
import api from '../api';
import { acaoTeclaMensagem, inserirQuebraLinha } from './mensagemTeclado';

type Conversa = { id: string; contato_nome?: string; telefone_mascarado?: string; status: string; canal_preferido?: string; ticket_id?: string; nao_lidas?: number; atualizado_em?: string };
type Mensagem = { id: string; direcao: string; corpo?: string; status: string; erro?: string; criado_em: string; atualizado_em?: string };
// Mesmo limite do backend: aguardando sem ack de entrega alem disso pode
// reenviar; antes, nao, para nao duplicar entrega a caminho.
const LIMITE_REENVIO_MS = 5 * 60 * 1000;
const aguardandoAlemDoLimite = (m: Mensagem) => ['enfileirada', 'enviando', 'enviada'].includes(m.status)
  && Date.now() - Date.parse(m.atualizado_em || m.criado_em) >= LIMITE_REENVIO_MS;
const podeReenviar = (m: Mensagem) => m.direcao === 'saida'
  && (m.status === 'falhou' || m.status === 'bloqueada' || aguardandoAlemDoLimite(m));
const rotuloStatus = (m: Mensagem) => (aguardandoAlemDoLimite(m)
  ? (m.status === 'enviada' ? 'Enviada ao WhatsApp — sem confirmação de entrega' : 'Aguardando há muito tempo — sem confirmação')
  : ROTULO_STATUS[m.status] || m.status);
const ROTULO_STATUS: Record<string, string> = {
  enfileirada: 'Na fila — aguardando envio',
  enviando: 'Enviando…',
  enviada: 'Enviada ao WhatsApp — aguardando entrega',
  entregue: 'Entregue',
  lida: 'Lida',
  falhou: 'Não entregue',
  bloqueada: 'Bloqueada',
  registrada: 'Registrada',
};
const ROTULO_ERRO: Record<string, string> = {
  sem_whatsapp: 'número sem WhatsApp',
  telefone_invalido: 'telefone inválido no cadastro',
  optout: 'contato pediu para sair',
  ack_erro: 'WhatsApp recusou a entrega',
  timeout_envio: 'tempo esgotado no envio',
  sem_confirmacao: 'sem confirmação do WhatsApp',
  verificacao_destino: 'não foi possível verificar o número',
  autoenvio_bloqueado: 'destino é o próprio número de suporte — confira o celular do contato',
};
const btn = 'inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d8cfb8] bg-[#fffcf4] px-3 py-2 text-sm font-semibold text-[#24352a] disabled:opacity-50';
const primary = 'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#175c3a] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
export const Conversas: React.FC = () => {
  const [params] = useSearchParams(); const ticketId = params.get('ticket');
  const [cap, setCap] = useState<any>(null); const [lista, setLista] = useState<Conversa[]>([]);
  const [sel, setSel] = useState<Conversa | null>(null); const [msgs, setMsgs] = useState<Mensagem[]>([]);
  const [busca, setBusca] = useState(''); const [texto, setTexto] = useState(''); const [interna, setInterna] = useState(false);
  const [aba, setAba] = useState<'conversas' | 'campanhas' | 'conexao' | 'ativacao'>('conversas');
  const [erro, setErro] = useState(''); const [aviso, setAviso] = useState(''); const [qr, setQr] = useState<any>(null); const [qrOcupado, setQrOcupado] = useState(false); const [quarentena, setQuarentena] = useState<any[]>([]); const [enviando, setEnviando] = useState(false); const [reenviandoId, setReenviandoId] = useState('');
  // Uma unica fonte de estado do conector: status do QR (polling) vence o
  // capabilities inicial, e polling sem QR nao apaga um QR ainda valido.
  const aplicarQr = useCallback((novo: any) => {
    if (!novo) return;
    setQr((anterior: any) => {
      if (!novo.qr_data_url && anterior?.qr_data_url && novo.status === 'conectando'
        && anterior.qr_expira_em && new Date(anterior.qr_expira_em).getTime() > Date.now()) {
        return { ...novo, qr_data_url: anterior.qr_data_url, qr_expira_em: anterior.qr_expira_em };
      }
      return novo;
    });
  }, []);
  const carregar = useCallback(async () => {
    try {
      const { data } = await api.get('/conversas/capabilities'); setCap(data);
      if (!data.disponivel) return;
      if (ticketId && data.suporte) {
        try {
          const r = await api.post(`/conversas/abrir-ticket/${ticketId}`); setSel(r.data.conversa);
        } catch (e: any) {
          setErro(e?.response?.data?.message || 'Não foi possível abrir a conversa deste chamado.');
        }
      }
      const r = await api.get('/conversas'); setLista(r.data.conversas || []);
      if (!sel && r.data.conversas?.[0]) setSel(r.data.conversas[0]);
    } catch { setErro('Não foi possível carregar Conversas.'); }
  }, [ticketId]);
  useEffect(() => { void carregar(); }, [carregar]);
  useEffect(() => {
    if (!sel) return;
    let ativo = true;
    const buscar = () => api.get(`/conversas/${sel.id}`)
      .then(({ data }) => { if (ativo) setMsgs(data.mensagens || []); })
      .catch(() => { if (ativo) setMsgs((m) => m); });
    void buscar();
    // Status real da fila/ack sem recarregar a pagina: enfileirada ->
    // enviada -> entregue/lida/falhou aparece sozinho.
    const timer = window.setInterval(() => { void buscar(); }, 3000);
    return () => { ativo = false; window.clearInterval(timer); };
  }, [sel?.id]);
  const filtrada = useMemo(() => lista.filter((c) => `${c.contato_nome || ''} ${c.telefone_mascarado || ''}`.toLowerCase().includes(busca.toLowerCase())), [lista, busca]);
  const enviar = async () => {
    if (!sel || !texto.trim() || enviando) return;
    if (!interna && !(qr?.conectado ?? cap?.conector?.conectado)) return;
    setEnviando(true);
    try { const { data } = await api.post(`/conversas/${sel.id}/mensagens`, { corpo: texto, interna, idempotency_key: crypto.randomUUID() }); setMsgs((m) => m.some((x) => x.id === data.mensagem.id) ? m : [...m, data.mensagem]); setTexto(''); setAviso(interna ? (sel.ticket_id ? 'Nota interna registrada na conversa e no ticket.' : 'Nota interna registrada na conversa.') : 'Mensagem na fila. O status abaixo mostra quando o WhatsApp confirmar a entrega.'); }
    catch (e: any) { setAviso(e?.response?.data?.message || 'Mensagem não enviada.'); }
    finally { setEnviando(false); }
  };
  // Enter envia; Ctrl+Enter/Shift+Enter quebra a linha sem enviar.
  const aoTeclarMensagem = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const acao = acaoTeclaMensagem(e);
    if (acao === 'enviar') {
      e.preventDefault();
      void enviar();
    } else if (acao === 'quebra' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const campo = e.currentTarget;
      const { texto: novo, cursor } = inserirQuebraLinha(texto, campo.selectionStart, campo.selectionEnd);
      setTexto(novo);
      requestAnimationFrame(() => campo.setSelectionRange(cursor, cursor));
    }
  };
  const reenviar = async (mensagem: Mensagem) => {
    if (!sel || reenviandoId) return;
    setReenviandoId(mensagem.id);
    try {
      const { data } = await api.post(`/conversas/${sel.id}/mensagens/${mensagem.id}/reenfileirar`);
      setMsgs((m) => m.map((x) => x.id === data.mensagem.id ? data.mensagem : x));
      setAviso('Mensagem reenfileirada para o contato do ticket. Se a confirmação da tentativa anterior chegar, ela não será duplicada.');
    } catch (e: any) {
      if (e?.response?.data?.mensagem) setMsgs((m) => m.map((x) => x.id === e.response.data.mensagem.id ? e.response.data.mensagem : x));
      setAviso(e?.response?.data?.message || 'Não foi possível reenviar.');
    } finally { setReenviandoId(''); }
  };
  const carregarQr = useCallback(async () => {
    try {
      const { data } = await api.get('/conversas/qr/status'); aplicarQr(data.conector);
      if (cap?.super_admin && aba === 'conexao') {
        const q = await api.get('/conversas/qr/quarentena').catch(() => ({ data: { quarentena: [] } }));
        setQuarentena(q.data.quarentena || []);
      }
    } catch { /* status principal ja mostra indisponibilidade */ }
  }, [cap?.super_admin, aplicarQr, aba]);
  useEffect(() => {
    if (aba !== 'conexao' && aba !== 'conversas') return;
    void carregarQr();
    const timer = window.setInterval(() => { void carregarQr(); }, 3000);
    return () => window.clearInterval(timer);
  }, [aba, carregarQr]);
  const acaoQr = async (acao: 'conectar' | 'pausar' | 'desconectar' | 'habilitar' | 'desabilitar') => {
    setQrOcupado(true); setAviso('');
    try {
      const { data } = acao === 'conectar'
        ? await api.post('/conversas/qr/conectar')
        : acao === 'pausar'
          ? await api.post('/conversas/qr/desconectar', { apagar_sessao: false })
          : acao === 'desconectar'
            ? await api.post('/conversas/qr/desconectar', { apagar_sessao: true })
            : await api.put('/conversas/qr/habilitado', { habilitado: acao === 'habilitar' });
      aplicarQr(data.conector);
      await carregar();
      if (acao === 'conectar') window.setTimeout(() => { void carregarQr(); }, 1200);
    } catch (e: any) {
      setAviso(e?.response?.data?.message || 'Ação QR não concluída.');
      if (e?.response?.data?.conector) aplicarQr(e.response.data.conector);
    } finally { setQrOcupado(false); }
  };
  if (!cap) return <div className="p-6 text-sm">Carregando Conversas…</div>;
  const conector = qr || cap.conector;
  return <div className="min-h-full bg-[#e9e1cf] p-3 text-[#24352a]">
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div><h1 className="text-xl font-bold">Conversas</h1><p className="text-sm text-[#5b6b5f]">O analista inicia pelo ticket. A conversa fica vinculada, sem virar chamado.</p></div>
      <nav className="flex flex-wrap gap-1.5" aria-label="Áreas de Conversas">
        {(['conversas', 'campanhas', 'conexao', 'ativacao'] as const).filter((a) => a === 'conversas' || a === 'conexao' || cap.super_admin).map((a) =>
          <button key={a} className={aba === a ? primary : btn} onClick={() => setAba(a)}>{a === 'conversas' ? 'Conversas' : a === 'campanhas' ? 'Campanhas internas' : a === 'conexao' ? 'Conexão QR' : 'Ativação por empresa'}</button>)}
      </nav>
    </header>
    {erro && <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm">{erro}</p>}
    {!cap.disponivel && <section className="rounded-xl border border-amber-200 bg-amber-50 p-4"><h2 className="font-bold">Estrutura em preparação</h2><p className="text-sm">A migration 116 ainda não foi aplicada. Nenhum número está conectado e nenhuma mensagem pode ser enviada.</p></section>}
    {cap.disponivel && aba === 'conexao' && <section className="grid gap-3 lg:grid-cols-2">
      <div className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><QrCode aria-hidden /><h2 className="mt-2 font-bold">WhatsApp de suporte por QR Code</h2>
      <p className="text-sm">Piloto dentro do backend atual, somente para suporte. Empresa e campanhas continuam bloqueadas até a VPS.</p>
      <p className="mt-3 text-sm"><b>Status:</b> {conector?.conectado ? 'Conectado' : conector?.status === 'conectando' ? 'Conectando' : 'Desconectado'}{conector?.numero_mascarado ? ` · ${conector.numero_mascarado}` : ''}</p>
      {conector?.migration_pendente && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm">Migration 117 ainda não aplicada.</p>}
      {!conector?.habilitado && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm">Kill-switch desligado.</p>}
      {qr?.qr_data_url && <div className="mt-3"><img src={qr.qr_data_url} alt="QR Code para conectar o WhatsApp de suporte" className="h-64 w-64 rounded-lg border border-[#d8cfb8] bg-white p-2" />
        <p className="mt-2 text-xs">No celular do número de suporte: WhatsApp → Aparelhos conectados → Conectar um aparelho. O código renova sozinho.</p></div>}
      {cap.super_admin ? <div className="mt-3 flex flex-wrap gap-2">
        <button className={primary} disabled={qrOcupado || conector?.conectado || !conector?.habilitado || conector?.migration_pendente} onClick={() => acaoQr('conectar')}>Conectar por QR</button>
        {conector?.conectado && <button className={btn} disabled={qrOcupado} onClick={() => acaoQr('pausar')}>Pausar conexão</button>}
        <button className={btn} disabled={qrOcupado} onClick={() => acaoQr('desconectar')}>Desconectar e apagar sessão</button>
        <button className={btn} disabled={qrOcupado} onClick={() => acaoQr(conector?.habilitado ? 'desabilitar' : 'habilitar')}>{conector?.habilitado ? 'Desligar kill-switch' : 'Ligar kill-switch'}</button>
      </div> : <p className="mt-2 text-xs">Somente o super-admin conecta ou desconecta o número de suporte.</p>}
      {aviso && aba === 'conexao' && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-2 text-sm">{aviso}</p>}</div>
      <div className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><ShieldAlert aria-hidden /><h2 className="mt-2 font-bold">Proteções e quarentena</h2><ul className="list-disc pl-5 text-sm"><li>Analista inicia pelo ticket; desconhecido não cria chamado.</li><li>Sem disparo em massa pelo número de suporte; fila lenta e limite diário.</li><li>QR não oficial pode sofrer restrição da Meta. Use número dedicado de suporte.</li><li>Desconectar apaga a sessão, mas preserva histórico auditável.</li></ul>
      {cap.super_admin && <div className="mt-4"><h3 className="text-sm font-bold">Quarentena ({quarentena.length})</h3>
        {quarentena.slice(0, 5).map((q) => <p key={q.id} className="mt-2 rounded-lg bg-[#f2ead8] p-2 text-xs">{q.telefone_mascarado || 'Número oculto'} · {q.motivo}<br />{q.corpo || `[${q.tipo}]`}</p>)}
        {!quarentena.length && <p className="mt-2 text-xs">Nenhuma mensagem em quarentena.</p>}</div>}</div>
    </section>}
    {cap.disponivel && aba === 'campanhas' && <section className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><h2 className="font-bold">Campanhas internas</h2>
      <p className="text-sm">Card + texto, segmento de empresas, agendamento, aprovação, opt-in/opt-out, fila lenta e métricas. Promoção por QR não oficial pode restringir o número; volume recorrente pede API oficial.</p>
      <p className="mt-3 text-sm">Nenhum disparo real é feito a partir desta fundação sem conector conectado e aprovação.</p></section>}
    {cap.disponivel && aba === 'ativacao' && <section className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><h2 className="font-bold">Serviço extra por empresa</h2>
      <p className="text-sm">Nasce não contratado. Ativação, teste, suspensão e limites são auditáveis e isolados por empresa.</p>
      <p className="mt-3 text-sm"><b>Empresa atual:</b> {cap.servico_empresa?.status || 'nao_contratado'}</p></section>}
    {cap.disponivel && aba === 'conversas' && <main className="grid min-h-[620px] overflow-hidden rounded-xl border border-[#d8cfb8] bg-[#fffcf4] lg:grid-cols-[280px_1fr_300px]">
      <aside className="border-r border-[#e3dac4] p-3"><label className="flex items-center gap-2 rounded-lg border border-[#d8cfb8] px-2"><Search size={16} /><input aria-label="Buscar conversa" className="min-h-10 w-full bg-transparent text-sm outline-none" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nome ou telefone" /></label>
        <div className="mt-3 space-y-1.5">{filtrada.map((c) => <button key={c.id} onClick={() => setSel(c)} className={`w-full rounded-lg p-3 text-left ${sel?.id === c.id ? 'bg-[#dce8dc]' : 'hover:bg-[#f2ead8]'}`}>
          <b className="block text-sm">{c.contato_nome || 'Contato'}</b><span className="text-xs">{c.telefone_mascarado || 'Telefone não informado'} · {c.canal_preferido || 'whatsapp'}</span>
          {!!c.nao_lidas && <span className="ml-2 rounded-full bg-[#175c3a] px-2 text-xs text-white">{c.nao_lidas}</span>}</button>)}
          {!filtrada.length && <p className="p-3 text-sm">Nenhuma conversa ainda. Abra pelo botão WhatsApp dentro de um ticket.</p>}</div></aside>
      <section className="flex min-w-0 flex-col"><div className="border-b border-[#e3dac4] p-3"><b>{sel?.contato_nome || 'Selecione uma conversa'}</b><p className="text-xs">{sel ? `${sel.status} · canal ${sel.canal_preferido || 'whatsapp'}` : ''}</p></div>
        <div className="flex-1 space-y-2 overflow-auto bg-[#f7f1df] p-3">{msgs.map((m) => <article key={m.id} className={`max-w-[78%] rounded-xl p-3 text-sm ${m.direcao === 'saida' ? 'ml-auto bg-[#dce8dc]' : m.direcao === 'interna' ? 'bg-amber-100' : 'bg-white'}`}><p>{m.corpo}</p><small>{m.direcao === 'interna' ? 'Nota interna · ' : ''}{rotuloStatus(m)}{m.status === 'falhou' && m.erro ? ` · ${ROTULO_ERRO[m.erro] || m.erro}` : ''}</small>{podeReenviar(m) && <button className={`${btn} ml-2 min-h-8 px-2 py-1 text-xs`} disabled={!!reenviandoId} onClick={() => reenviar(m)}>{reenviandoId === m.id ? 'Reenviando…' : 'Reenviar'}</button>}</article>)}
        {!msgs.length && <p className="text-sm">Sem mensagens registradas.</p>}</div>
        {aviso && <p role="alert" className="m-3 rounded-lg bg-amber-50 p-2 text-sm">{aviso}</p>}
        <div className="border-t border-[#e3dac4] p-3"><label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={interna} onChange={(e) => setInterna(e.target.checked)} /> Nota interna</label>
        <div className="flex gap-2"><textarea aria-label="Mensagem" className="min-h-11 flex-1 rounded-lg border border-[#d8cfb8] p-2 text-sm" value={texto} onChange={(e) => setTexto(e.target.value)} onKeyDown={aoTeclarMensagem} placeholder={interna ? 'Nota só da equipe' : conector?.conectado ? 'Escreva a mensagem' : 'Canal desconectado — envio bloqueado'} />
        <button className={primary} disabled={!sel || !texto.trim() || enviando || (!interna && !conector?.conectado)} onClick={enviar}><Send size={16} /> Enviar</button></div><span className="text-[12px] text-[#5b6b5f]">Enter envia · Ctrl+Enter quebra a linha</span></div></section>
      <aside className="border-l border-[#e3dac4] p-3"><h2 className="font-bold">Quem chamou</h2>{sel ? <dl className="mt-3 space-y-2 text-sm">
        <div><dt className="text-xs">Contato</dt><dd>{sel.contato_nome || '—'}</dd></div><div><dt className="text-xs">Telefone</dt><dd>{sel.telefone_mascarado || '—'}</dd></div>
        <div><dt className="text-xs">Canal preferido</dt><dd>{sel.canal_preferido || 'whatsapp'}</dd></div></dl> : <p className="text-sm">Selecione uma conversa.</p>}
        {sel?.ticket_id && <Link className={`${btn} mt-4`} to={`/tickets?ticket=${sel.ticket_id}`}><MessageSquare size={16} /> Voltar ao ticket na fila</Link>}
        <p className="mt-4 flex gap-2 text-xs"><Users size={16} /> Teams abre no aplicativo oficial quando esse for o canal preferido.</p></aside>
    </main>}
  </div>;
};
export default Conversas;
