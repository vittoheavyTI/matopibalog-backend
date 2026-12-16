import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageSquare, QrCode, Search, Send, ShieldAlert, Users } from 'lucide-react';
import api from '../api';

type Conversa = { id: string; contato_nome?: string; telefone_mascarado?: string; status: string; canal_preferido?: string; ticket_id?: string; nao_lidas?: number; atualizado_em?: string };
type Mensagem = { id: string; direcao: string; corpo?: string; status: string; criado_em: string };
const btn = 'inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d8cfb8] bg-[#fffcf4] px-3 py-2 text-sm font-semibold text-[#24352a] disabled:opacity-50';
const primary = 'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#175c3a] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
export const Conversas: React.FC = () => {
  const [params] = useSearchParams(); const ticketId = params.get('ticket');
  const [cap, setCap] = useState<any>(null); const [lista, setLista] = useState<Conversa[]>([]);
  const [sel, setSel] = useState<Conversa | null>(null); const [msgs, setMsgs] = useState<Mensagem[]>([]);
  const [busca, setBusca] = useState(''); const [texto, setTexto] = useState(''); const [interna, setInterna] = useState(false);
  const [aba, setAba] = useState<'conversas' | 'campanhas' | 'conexao' | 'ativacao'>('conversas');
  const [erro, setErro] = useState(''); const [aviso, setAviso] = useState('');
  const carregar = useCallback(async () => {
    try {
      const { data } = await api.get('/conversas/capabilities'); setCap(data);
      if (!data.disponivel) return;
      if (ticketId && data.suporte) {
        const r = await api.post(`/conversas/abrir-ticket/${ticketId}`); setSel(r.data.conversa);
      }
      const r = await api.get('/conversas'); setLista(r.data.conversas || []);
      if (!sel && r.data.conversas?.[0]) setSel(r.data.conversas[0]);
    } catch { setErro('Não foi possível carregar Conversas.'); }
  }, [ticketId]);
  useEffect(() => { void carregar(); }, [carregar]);
  useEffect(() => { if (sel) api.get(`/conversas/${sel.id}`).then(({ data }) => setMsgs(data.mensagens || [])).catch(() => setMsgs([])); }, [sel?.id]);
  const filtrada = useMemo(() => lista.filter((c) => `${c.contato_nome || ''} ${c.telefone_mascarado || ''}`.toLowerCase().includes(busca.toLowerCase())), [lista, busca]);
  const enviar = async () => {
    if (!sel || !texto.trim()) return;
    try { const { data } = await api.post(`/conversas/${sel.id}/mensagens`, { corpo: texto, interna, idempotency_key: crypto.randomUUID() }); setMsgs((m) => [...m, data.mensagem]); setTexto(''); }
    catch (e: any) { setAviso(e?.response?.data?.message || 'Mensagem não enviada.'); }
  };
  if (!cap) return <div className="p-6 text-sm">Carregando Conversas…</div>;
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
      <div className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><QrCode aria-hidden /><h2 className="mt-2 font-bold">WhatsApp por QR Code</h2>
      <p className="text-sm">Suporte, empresa e campanhas usam números separados. A sessão fica no conector isolado, nunca nesta tela.</p>
      <p className="mt-3 text-sm"><b>Status:</b> {cap.conector?.conectado ? 'Conectado' : 'Desconectado'}</p>
      <button className={btn} disabled={!cap.conector?.configurado}>Conectar por QR</button>
      {!cap.conector?.configurado && <p className="mt-2 text-xs">Conector ainda não configurado neste ambiente.</p>}</div>
      <div className="rounded-xl border border-[#d8cfb8] bg-[#fffcf4] p-4"><ShieldAlert aria-hidden /><h2 className="mt-2 font-bold">Proteções</h2><ul className="list-disc pl-5 text-sm"><li>Só contatos cadastrados; desconhecido vai para quarentena.</li><li>Sem disparo em massa pelo número de suporte.</li><li>Desconectar não apaga histórico auditável.</li></ul></div>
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
        <div className="flex-1 space-y-2 overflow-auto bg-[#f7f1df] p-3">{msgs.map((m) => <article key={m.id} className={`max-w-[78%] rounded-xl p-3 text-sm ${m.direcao === 'saida' ? 'ml-auto bg-[#dce8dc]' : m.direcao === 'interna' ? 'bg-amber-100' : 'bg-white'}`}><p>{m.corpo}</p><small>{m.direcao === 'interna' ? 'Nota interna · ' : ''}{m.status}</small></article>)}
        {!msgs.length && <p className="text-sm">Sem mensagens registradas.</p>}</div>
        {aviso && <p role="alert" className="m-3 rounded-lg bg-amber-50 p-2 text-sm">{aviso}</p>}
        <div className="border-t border-[#e3dac4] p-3"><label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={interna} onChange={(e) => setInterna(e.target.checked)} /> Nota interna</label>
        <div className="flex gap-2"><textarea aria-label="Mensagem" className="min-h-11 flex-1 rounded-lg border border-[#d8cfb8] p-2 text-sm" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={interna ? 'Nota só da equipe' : cap.conector?.conectado ? 'Escreva a mensagem' : 'Canal desconectado — envio bloqueado'} />
        <button className={primary} disabled={!sel || !texto.trim() || (!interna && !cap.conector?.conectado)} onClick={enviar}><Send size={16} /> Enviar</button></div></div></section>
      <aside className="border-l border-[#e3dac4] p-3"><h2 className="font-bold">Quem chamou</h2>{sel ? <dl className="mt-3 space-y-2 text-sm">
        <div><dt className="text-xs">Contato</dt><dd>{sel.contato_nome || '—'}</dd></div><div><dt className="text-xs">Telefone</dt><dd>{sel.telefone_mascarado || '—'}</dd></div>
        <div><dt className="text-xs">Canal preferido</dt><dd>{sel.canal_preferido || 'whatsapp'}</dd></div></dl> : <p className="text-sm">Selecione uma conversa.</p>}
        {sel?.ticket_id && <Link className={`${btn} mt-4`} to={`/tickets/${sel.ticket_id}`}><MessageSquare size={16} /> Voltar ao ticket</Link>}
        <p className="mt-4 flex gap-2 text-xs"><Users size={16} /> Teams abre no aplicativo oficial quando esse for o canal preferido.</p></aside>
    </main>}
  </div>;
};
export default Conversas;
