import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, Check, Clock, Download, FileSignature, Loader2, Plus, RefreshCw, Search, Send, ShieldCheck, X } from 'lucide-react';
import api from '../api';
import { useAuth } from '../contexts/AuthContext';
import { garantirVersaoAtual } from '../utils/versionCheck';

type Signatario = {
  id: string; nome: string; email: string; telefone?: string; papel: string; ordem: number;
  status: string; atual?: boolean; assinado_em?: string; recusado_em?: string; motivo_recusa?: string;
  nome_assinatura?: string; ultimo_lembrete_em?: string; lembretes_enviados?: number; provider_signing_url?: string;
};
type Envelope = {
  id: string; empresa_id: string; modelo_id?: string; titulo: string; tipo: string; descricao?: string;
  documento_texto: string; documento_hash: string; nivel: string; metodo: string; ambiente: string;
  status: string; provider?: string; provider_status?: string; provider_erro?: string;
  expira_em: string; criado_em: string; concluido_em?: string;
};
type Evento = { id: string; tipo_evento: string; mensagem?: string; criado_em: string; hash_evento?: string };
type Item = { envelope: Envelope; signatarios: Signatario[]; eventos: Evento[] };
type Modelo = { id: string; nome: string; tipo: string; conteudo: string; versao: number; nivel: string; metodo: string; provider_template_id?: string; expiracao_dias: number; lembrete_horas: number; ativo: boolean };
type LinkCriado = { signatario_id: string; nome: string; email: string; ordem: number; link: string };

const statusLabel: Record<string, string> = {
  aguardando_assinaturas: 'Aguardando assinaturas', concluido: 'Concluído', recusado: 'Recusado',
  expirado: 'Expirado', cancelado: 'Cancelado', bloqueado_provedor: 'Bloqueado no provedor', rascunho: 'Rascunho',
};
const statusClasse: Record<string, string> = {
  aguardando_assinaturas: 'bg-amber-50 text-amber-800', concluido: 'bg-emerald-50 text-emerald-700',
  recusado: 'bg-red-50 text-red-700', expirado: 'bg-gray-100 text-gray-700', cancelado: 'bg-gray-100 text-gray-700',
  bloqueado_provedor: 'bg-red-50 text-red-700',
};
const dataHora = (v?: string) => v ? new Date(v).toLocaleString('pt-BR') : '—';
const erroApi = (e: any, padrao: string) => e?.response?.data?.message || padrao;

async function baixar(url: string, nome: string) {
  const resp = await api.get(url, { responseType: 'blob' });
  const href = URL.createObjectURL(resp.data);
  const a = document.createElement('a'); a.href = href; a.download = nome; a.click();
  URL.revokeObjectURL(href);
}

export const Assinaturas: React.FC = () => {
  const { user } = useAuth();
  const podeGerenciar = user?.is_super_admin || user?.effective_permissions?.['documents.manage'] || user?.effective_permissions?.['company.settings.manage'];
  const [itens, setItens] = useState<Item[]>([]);
  const [modelos, setModelos] = useState<Modelo[]>([]);
  const [empresaId, setEmpresaId] = useState<string | null>(null);
  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState('todos');
  const [carregando, setCarregando] = useState(true);
  const [mensagem, setMensagem] = useState('');
  const [erro, setErro] = useState('');
  const [detalhe, setDetalhe] = useState<Item | null>(null);
  const [links, setLinks] = useState<LinkCriado[]>([]);
  const [modal, setModal] = useState<'modelo' | 'envelope' | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [modeloForm, setModeloForm] = useState({ nome: '', tipo: 'contrato', conteudo: '', nivel: 'simples', metodo: 'interno_otp', provider_template_id: '', expiracao_dias: 15, lembrete_horas: 48 });
  const [envelopeForm, setEnvelopeForm] = useState({ titulo: '', tipo: 'contrato', ambiente: 'homologacao', metodo: 'interno_otp', nivel: 'simples', modelo_id: '', documento_texto: '', expiracao_dias: 15, lembrete_horas: 48 });
  const [signatarios, setSignatarios] = useState([
    { nome: '', email: '', telefone: '', papel: 'signatario', ordem: 1 },
    { nome: '', email: '', telefone: '', papel: 'testemunha', ordem: 2 },
  ]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const [e, m] = await Promise.all([api.get('/assinaturas/envelopes'), api.get('/assinaturas/modelos')]);
      setItens(e.data?.envelopes || []); setModelos(m.data?.modelos || []);
      setEmpresaId(e.data?.empresa_id || m.data?.empresa_id || null); setErro('');
    } catch (err: any) { setErro(erroApi(err, 'Não foi possível carregar a central de assinaturas.')); }
    finally { setCarregando(false); }
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  const filtrados = useMemo(() => itens.filter((item) => {
    const texto = `${item.envelope.titulo} ${item.signatarios.map((s) => `${s.nome} ${s.email}`).join(' ')}`.toLowerCase();
    return (filtro === 'todos' || item.envelope.status === filtro) && texto.includes(busca.toLowerCase());
  }), [itens, busca, filtro]);
  const contagem = (status: string) => itens.filter((i) => i.envelope.status === status).length;

  const abrirDetalhe = async (item: Item) => {
    try { const r = await api.get(`/assinaturas/envelopes/${item.envelope.id}`); setDetalhe(r.data); }
    catch (e: any) { setMensagem(erroApi(e, 'Falha ao abrir envelope.')); }
  };
  const criarTeste = async () => {
    setSalvando(true); setMensagem('');
    try {
      const r = await api.post('/assinaturas/envelopes/teste', { nome: user?.nome, email: user?.email });
      setLinks(r.data?.links || []); setDetalhe(r.data);
      setMensagem(r.data?.envio?.enviado
        ? 'Documento de teste criado e convite enviado por e-mail. Abra o link do signatário para ver o fluxo.'
        : 'Documento de teste criado, mas o e-mail não foi enviado. Abra o link do signatário abaixo para ver leitura, consentimento, código e assinatura.');
      await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao criar documento de teste.')); }
    finally { setSalvando(false); }
  };
  const salvarModelo = async () => {
    setSalvando(true);
    try {
      await api.post('/assinaturas/modelos', modeloForm);
      setModal(null); setMensagem('Modelo salvo.'); await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao salvar modelo.')); }
    finally { setSalvando(false); }
  };
  const salvarEnvelope = async () => {
    setSalvando(true);
    try {
      const r = await api.post('/assinaturas/envelopes', {
        ...envelopeForm, modelo_id: envelopeForm.modelo_id || undefined,
        signatarios: signatarios.filter((s) => s.nome || s.email),
        chave_idempotencia: `manual-${Date.now()}`,
      });
      setLinks(r.data?.links || []); setDetalhe(r.data); setModal(null);
      setMensagem(r.data?.message || 'Envelope criado.'); await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao criar envelope.')); }
    finally { setSalvando(false); }
  };
  const acao = async (item: Item, nome: string, corpo: any = {}) => {
    try {
      const r = await api.post(`/assinaturas/envelopes/${item.envelope.id}/${nome}`, corpo);
      if (r.data?.link_signatario) setLinks([r.data.link_signatario]); else if (r.data?.link) setLinks([{ signatario_id: '', nome: 'Signatário atual', email: '', ordem: 1, link: r.data.link }]);
      setDetalhe(r.data?.envelope ? r.data : item);
      setMensagem(r.data?.message || 'Ação concluída.'); await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha na ação.')); }
  };
  const processarPrazos = async () => {
    try {
      const r = await api.post('/assinaturas/processar-prazos', {});
      setMensagem(`${r.data?.message || 'Prazos processados.'} Expirados: ${r.data?.expirados || 0}; lembretes devidos: ${r.data?.lembretes_devidos || 0}.`);
      await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao processar prazos.')); }
  };

  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><FileSignature className="text-emerald-700" /> Central de Assinaturas</h1>
          <p className="mt-1 max-w-3xl text-sm text-gray-600">Modelos, envelopes, signatários em ordem, testemunhas, lembretes, recusa, expiração, PDF com certificado e trilha de auditoria. O provedor fica em Configurações → Integrações de API → Assinatura digital.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={carregar} className="flex items-center gap-2 rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium"><RefreshCw size={16} /> Atualizar</button>
          {podeGerenciar && <button onClick={processarPrazos} className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800"><Clock size={16} /> Processar prazos</button>}
          {podeGerenciar && <button onClick={criarTeste} disabled={salvando || !empresaId} className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">Criar documento de teste</button>}
          {podeGerenciar && <button onClick={() => setModal('modelo')} className="rounded-lg bg-gray-800 px-3 py-2 text-sm font-bold text-white">Novo modelo</button>}
          {podeGerenciar && <button onClick={() => setModal('envelope')} className="flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white"><Plus size={16} /> Novo envelope</button>}
        </div>
      </header>

      {!empresaId && <div className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"><AlertTriangle size={18} />Sem empresa no contexto: super-admin vê envelopes, mas precisa selecionar uma empresa para criar.</div>}
      {erro && <div className="flex gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800"><AlertTriangle size={18} />{erro}</div>}
      {mensagem && <div className="flex gap-2 rounded-xl bg-blue-50 p-3 text-sm text-blue-800"><Check size={18} />{mensagem}</div>}
      {links.length > 0 && (
        <section className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
          <h2 className="font-bold text-blue-900">Links gerados — compartilhe somente com cada pessoa</h2>
          <ul className="mt-2 space-y-2 text-sm">{links.map((l) => (
            <li key={`${l.ordem}-${l.email}`} className="flex flex-wrap items-center gap-2">
              <strong>{l.ordem}. {l.nome}</strong><span>{l.email}</span>
              <a className="break-all font-medium text-blue-700 underline" href={l.link} target="_blank" rel="noreferrer">{l.link}</a>
              <button className="rounded bg-white px-2 py-1 text-xs font-bold" onClick={() => navigator.clipboard?.writeText(l.link)}>Copiar</button>
            </li>))}</ul>
        </section>
      )}

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[['aguardando_assinaturas', 'Aguardando'], ['concluido', 'Concluídos'], ['recusado', 'Recusados'], ['expirado', 'Expirados'], ['bloqueado_provedor', 'Bloqueados']].map(([status, label]) => (
          <button key={status} onClick={() => setFiltro(status)} className="rounded-2xl border border-gray-100 bg-white p-4 text-left shadow-sm">
            <span className="text-2xl font-bold text-gray-900">{contagem(status)}</span><span className="block text-sm text-gray-500">{label}</span>
          </button>
        ))}
      </section>

      <section className="flex flex-col gap-3 rounded-2xl border border-gray-100 bg-white p-4 sm:flex-row">
        <label className="flex flex-1 items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
          <Search size={18} className="text-gray-400" />
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar documento, nome ou e-mail" className="w-full outline-none" />
        </label>
        <select value={filtro} onChange={(e) => setFiltro(e.target.value)} className="rounded-lg border border-gray-200 px-3 py-2">
          <option value="todos">Todos os status</option>
          {Object.entries(statusLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </section>

      {carregando ? <p className="flex items-center gap-2 text-gray-500"><Loader2 className="animate-spin" /> Carregando…</p>
        : filtrados.length === 0 ? <section className="rounded-2xl border border-dashed border-gray-200 bg-white p-8 text-center text-gray-500">Nenhum envelope encontrado. Crie um documento de teste para ver o fluxo completo.</section>
        : <section className="grid gap-4 lg:grid-cols-2">{filtrados.map((item) => {
          const atual = item.signatarios.find((s) => s.atual);
          return (
            <article key={item.envelope.id} className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 className="font-bold text-gray-900">{item.envelope.titulo}</h2>
                  <p className="text-xs text-gray-500">{item.envelope.tipo} · {item.envelope.ambiente} · {item.envelope.metodo} · expira {dataHora(item.envelope.expira_em)}</p></div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusClasse[item.envelope.status] || 'bg-gray-100'}`}>{statusLabel[item.envelope.status] || item.envelope.status}</span>
              </div>
              <ol className="mt-4 space-y-2">{item.signatarios.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-gray-50 p-3 text-sm">
                  <strong>{s.ordem}. {s.nome}</strong><span className="text-gray-500">{s.papel} · {s.email}</span>
                  <span className="ml-auto rounded-full bg-white px-2 py-0.5 text-xs font-bold">{s.atual ? 'Sua vez' : s.status}</span>
                </li>))}</ol>
              {item.envelope.provider_erro && <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{item.envelope.provider_erro}</p>}
              <div className="mt-4 flex flex-wrap gap-2">
                <button onClick={() => abrirDetalhe(item)} className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium">Detalhes e timeline</button>
                {podeGerenciar && atual && item.envelope.status === 'aguardando_assinaturas' && <button onClick={() => acao(item, 'lembrete')} className="flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800"><Send size={15} /> Novo link / lembrete</button>}
                {podeGerenciar && item.envelope.status === 'bloqueado_provedor' && <button onClick={() => acao(item, 'reenviar-provedor')} className="rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-800">Reenviar ao DocuSeal</button>}
                <button onClick={() => baixar(`/assinaturas/envelopes/${item.envelope.id}/pdf`, `assinatura-${item.envelope.id}.pdf`)} className="flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800"><Download size={15} /> PDF</button>
                <button onClick={() => baixar(`/assinaturas/envelopes/${item.envelope.id}/exportacao`, `assinatura-${item.envelope.id}.json`)} className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium">Exportar evidências</button>
                {podeGerenciar && !['concluido', 'recusado', 'cancelado'].includes(item.envelope.status) && <button onClick={() => acao(item, 'cancelar', { motivo: 'Cancelado pela central de assinaturas.' })} className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">Cancelar</button>}
              </div>
            </article>
          );
        })}</section>}

      <section className="rounded-2xl border border-gray-100 bg-white p-5">
        <h2 className="font-bold text-gray-900">Modelos da empresa</h2>
        {modelos.length === 0 ? <p className="mt-2 text-sm text-gray-500">Nenhum modelo ainda.</p>
          : <ul className="mt-3 grid gap-3 md:grid-cols-2">{modelos.map((m) => <li key={m.id} className="rounded-xl bg-gray-50 p-3 text-sm"><strong>{m.nome}</strong> · v{m.versao}<span className="block text-gray-500">{m.tipo} · {m.metodo} · {m.nivel}{m.provider_template_id ? ` · template DocuSeal ${m.provider_template_id}` : ''}</span></li>)}</ul>}
      </section>

      {detalhe && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-3" role="dialog" aria-modal="true">
          <div className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5">
            <div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-bold">{detalhe.envelope.titulo}</h2><p className="break-all text-xs text-gray-500">Hash: {detalhe.envelope.documento_hash}</p></div>
              <button onClick={() => setDetalhe(null)} aria-label="Fechar" className="rounded-lg p-2 hover:bg-gray-100"><X /></button></div>
            <pre className="mt-4 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-sm">{detalhe.envelope.documento_texto}</pre>
            <h3 className="mt-5 font-bold">Signatários</h3>
            <ul className="mt-2 space-y-2">{detalhe.signatarios.map((s) => <li key={s.id} className="rounded-xl bg-gray-50 p-3 text-sm"><strong>{s.ordem}. {s.nome}</strong> — {s.papel} — {s.status}<span className="block text-gray-500">{s.email}{s.assinado_em ? ` · assinado ${dataHora(s.assinado_em)}` : ''}{s.motivo_recusa ? ` · recusa: ${s.motivo_recusa}` : ''}</span></li>)}</ul>
            <h3 className="mt-5 font-bold">Timeline e auditoria</h3>
            <ol className="mt-2 space-y-2">{detalhe.eventos.map((e) => <li key={e.id} className="border-l-2 border-emerald-200 pl-3 text-sm"><strong>{dataHora(e.criado_em)}</strong> · {e.tipo_evento}<span className="block text-gray-600">{e.mensagem}</span><span className="break-all text-xs text-gray-400">{e.hash_evento}</span></li>)}</ol>
          </div>
        </div>
      )}

      {modal && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-3" role="dialog" aria-modal="true">
          <div className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5">
            <div className="flex items-start justify-between"><h2 className="text-lg font-bold">{modal === 'modelo' ? 'Novo modelo' : 'Novo envelope'}</h2>
              <button onClick={() => setModal(null)} aria-label="Fechar" className="rounded-lg p-2 hover:bg-gray-100"><X /></button></div>
            {modal === 'modelo' ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-medium">Nome<input value={modeloForm.nome} onChange={(e) => setModeloForm({ ...modeloForm, nome: e.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
                <label className="text-sm font-medium">Tipo<select value={modeloForm.tipo} onChange={(e) => setModeloForm({ ...modeloForm, tipo: e.target.value })} className="mt-1 w-full rounded-lg border p-2"><option value="contrato">Contrato</option><option value="aditivo">Aditivo</option><option value="termo">Termo</option><option value="ciencia">Ciência</option><option value="comprovante">Comprovante</option></select></label>
                <label className="text-sm font-medium">Método<select value={modeloForm.metodo} onChange={(e) => setModeloForm({ ...modeloForm, metodo: e.target.value })} className="mt-1 w-full rounded-lg border p-2"><option value="interno_otp">Interno por código</option><option value="docuseal_selfhost">DocuSeal self-hosted</option><option value="manual">Manual</option></select></label>
                <label className="text-sm font-medium">Template DocuSeal (ID)<input value={modeloForm.provider_template_id} onChange={(e) => setModeloForm({ ...modeloForm, provider_template_id: e.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
                <label className="text-sm font-medium sm:col-span-2">Conteúdo<textarea rows={10} value={modeloForm.conteudo} onChange={(e) => setModeloForm({ ...modeloForm, conteudo: e.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
                <button onClick={salvarModelo} disabled={salvando} className="rounded-lg bg-emerald-700 px-4 py-2 font-bold text-white disabled:opacity-50">Salvar modelo</button>
              </div>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-medium">Título<input value={envelopeForm.titulo} onChange={(e) => setEnvelopeForm({ ...envelopeForm, titulo: e.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
                <label className="text-sm font-medium">Modelo<select value={envelopeForm.modelo_id} onChange={(e) => { const m = modelos.find((x) => x.id === e.target.value); setEnvelopeForm({ ...envelopeForm, modelo_id: e.target.value, titulo: envelopeForm.titulo || m?.nome || '', documento_texto: envelopeForm.documento_texto || m?.conteudo || '', metodo: m?.metodo || envelopeForm.metodo }); }} className="mt-1 w-full rounded-lg border p-2"><option value="">Sem modelo</option>{modelos.map((m) => <option key={m.id} value={m.id}>{m.nome} v{m.versao}</option>)}</select></label>
                <label className="text-sm font-medium">Ambiente<select value={envelopeForm.ambiente} onChange={(e) => setEnvelopeForm({ ...envelopeForm, ambiente: e.target.value })} className="mt-1 w-full rounded-lg border p-2"><option value="homologacao">Homologação/teste</option><option value="producao">Produção</option></select></label>
                <label className="text-sm font-medium">Método<select value={envelopeForm.metodo} onChange={(e) => setEnvelopeForm({ ...envelopeForm, metodo: e.target.value })} className="mt-1 w-full rounded-lg border p-2"><option value="interno_otp">Interno por código</option><option value="docuseal_selfhost">DocuSeal self-hosted</option><option value="manual">Manual</option></select></label>
                <label className="text-sm font-medium sm:col-span-2">Documento<textarea rows={8} value={envelopeForm.documento_texto} onChange={(e) => setEnvelopeForm({ ...envelopeForm, documento_texto: e.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
                <div className="space-y-3 sm:col-span-2">
                  <h3 className="font-bold">Signatários em ordem</h3>
                  {signatarios.map((s, i) => (
                    <div key={i} className="grid gap-2 rounded-xl bg-gray-50 p-3 sm:grid-cols-4">
                      <input aria-label={`Nome ${i + 1}`} placeholder="Nome" value={s.nome} onChange={(e) => setSignatarios(signatarios.map((x, j) => j === i ? { ...x, nome: e.target.value } : x))} className="rounded-lg border p-2" />
                      <input aria-label={`E-mail ${i + 1}`} placeholder="E-mail" value={s.email} onChange={(e) => setSignatarios(signatarios.map((x, j) => j === i ? { ...x, email: e.target.value } : x))} className="rounded-lg border p-2" />
                      <select aria-label={`Papel ${i + 1}`} value={s.papel} onChange={(e) => setSignatarios(signatarios.map((x, j) => j === i ? { ...x, papel: e.target.value } : x))} className="rounded-lg border p-2"><option value="signatario">Signatário</option><option value="testemunha">Testemunha</option><option value="aprovador">Aprovador</option><option value="ciencia">Ciência</option></select>
                      <span className="flex items-center text-sm text-gray-500">Ordem {i + 1}</span>
                    </div>
                  ))}
                  <button onClick={() => setSignatarios([...signatarios, { nome: '', email: '', telefone: '', papel: 'signatario', ordem: signatarios.length + 1 }])} className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium">Adicionar pessoa</button>
                </div>
                <button onClick={salvarEnvelope} disabled={salvando} className="rounded-lg bg-emerald-700 px-4 py-2 font-bold text-white disabled:opacity-50">Criar e enviar</button>
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
};

export const AssinarDocumento: React.FC = () => {
  const { token = '' } = useParams();
  const [dados, setDados] = useState<any>(null);
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [nome, setNome] = useState('');
  const [codigo, setCodigo] = useState('');
  const [consentimento, setConsentimento] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const carregar = useCallback(async () => {
    try { const r = await api.get(`/assinaturas/publico/${encodeURIComponent(token)}`); setDados(r.data); setNome(r.data?.signatario?.nome || ''); }
    catch (e: any) { setErro(erroApi(e, 'Link inválido ou expirado.')); }
  }, [token]);
  useEffect(() => { carregar(); }, [carregar]);
  const pedirCodigo = async () => {
    setOcupado(true);
    try {
      // Aba aberta antes de um deploy roda bundle antigo, que pode afirmar
      // "código enviado" sem a resposta nova: atualiza antes de pedir.
      if (!(await garantirVersaoAtual())) {
        setMensagem('Nova versão publicada. Atualizando a página antes de enviar o código…');
        return;
      }
      const r = await api.post(`/assinaturas/publico/${encodeURIComponent(token)}/codigo`, {});
      // Nunca afirmar envio sem enviado:true do backend (falso sucesso do OTP).
      if (r.data?.codigo_teste) {
        // Homologação sempre traz código de teste (fallback de entrega).
        setMensagem(r.data?.enviado === true
          ? `Código enviado ao seu e-mail. Em homologação, código de teste: ${r.data.codigo_teste}`
          : `E-mail não enviado nesta configuração. Código de teste: ${r.data.codigo_teste}`);
        setCodigo(r.data.codigo_teste);
      } else if (r.data?.enviado === true) {
        setMensagem('Código enviado ao seu e-mail.');
      } else {
        setMensagem(r.data?.message || 'E-mail não enviado. Tente novamente ou peça ajuda à empresa.');
      }
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao gerar código.')); }
    finally { setOcupado(false); }
  };
  const assinar = async () => {
    setOcupado(true);
    try {
      const r = await api.post(`/assinaturas/publico/${encodeURIComponent(token)}/assinar`, { codigo, nome_assinatura: nome, consentimento });
      setMensagem(r.data?.message || 'Assinatura registrada.'); await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao assinar.')); }
    finally { setOcupado(false); }
  };
  const recusar = async () => {
    setOcupado(true);
    try {
      const r = await api.post(`/assinaturas/publico/${encodeURIComponent(token)}/recusar`, { codigo, motivo });
      setMensagem(r.data?.message || 'Recusa registrada.'); await carregar();
    } catch (e: any) { setMensagem(erroApi(e, 'Falha ao recusar.')); }
    finally { setOcupado(false); }
  };
  if (erro) return <main className="mx-auto max-w-2xl p-6"><div className="rounded-2xl bg-red-50 p-5 text-red-800"><AlertTriangle /> {erro}</div></main>;
  if (!dados) return <main className="mx-auto max-w-2xl p-6 text-gray-500"><Loader2 className="animate-spin" /> Abrindo documento…</main>;
  const concluido = dados.envelope.status === 'concluido';
  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-6">
      <header className="rounded-3xl bg-emerald-800 p-6 text-white">
        <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide"><ShieldCheck size={18} /> Matopiba Log · Assinatura eletrônica</p>
        <h1 className="mt-2 text-2xl font-bold">{dados.envelope.titulo}</h1>
        <p className="mt-2 text-sm text-emerald-50">Olá, {dados.signatario.nome}. {dados.sua_vez ? 'É a sua vez.' : 'Aguarde a ordem dos signatários.'} Prazo: {dataHora(dados.envelope.expira_em)}.</p>
        {dados.envelope.ambiente === 'homologacao' && <p className="mt-3 rounded-xl bg-white/15 p-3 text-sm font-bold">Documento de teste/homologação, sem efeito comercial real.</p>}
      </header>
      {mensagem && <div className="rounded-xl bg-blue-50 p-3 text-sm text-blue-800">{mensagem}</div>}
      <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
        <h2 className="font-bold">1. Leia o documento</h2>
        <pre className="mt-3 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-sm leading-6">{dados.envelope.documento_texto}</pre>
        <p className="mt-3 break-all text-xs text-gray-500">Hash SHA-256: {dados.envelope.documento_hash}</p>
        <button onClick={() => baixar(`/assinaturas/publico/${encodeURIComponent(token)}/pdf`, 'documento-assinatura.pdf')} className="mt-3 flex items-center gap-2 rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium"><Download size={16} /> Baixar PDF com certificado</button>
      </section>
      <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
        <h2 className="font-bold">2. Ordem de assinatura</h2>
        <ol className="mt-3 space-y-2">{dados.signatarios.map((s: Signatario) => <li key={s.id} className="flex flex-wrap gap-2 rounded-xl bg-gray-50 p-3 text-sm"><strong>{s.ordem}. {s.nome}</strong><span>{s.papel}</span><span className="ml-auto font-bold">{s.atual ? 'Sua vez' : s.status}</span></li>)}</ol>
      </section>
      {!concluido && dados.signatario.status === 'pendente' && (
        <section className="space-y-4 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
          <h2 className="font-bold">3. Confirme e assine</h2>
          <label className="flex gap-3 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
            <input type="checkbox" checked={consentimento} onChange={(e) => setConsentimento(e.target.checked)} className="mt-1 h-5 w-5" />
            <span>{dados.consentimento_texto}</span>
          </label>
          <label className="block text-sm font-medium">Nome completo como assinatura
            <input value={nome} onChange={(e) => setNome(e.target.value)} className="mt-1 w-full rounded-lg border p-3 text-lg" /></label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button onClick={pedirCodigo} disabled={ocupado || !dados.sua_vez} className="rounded-lg bg-blue-700 px-4 py-3 font-bold text-white disabled:opacity-50">Enviar código ao meu e-mail</button>
            <input aria-label="Código de assinatura" inputMode="numeric" maxLength={6} value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ''))} placeholder="Código de 6 dígitos" className="rounded-lg border p-3 text-center text-lg tracking-widest" />
          </div>
          <button onClick={assinar} disabled={ocupado || !dados.sua_vez || !consentimento || codigo.length !== 6} className="w-full rounded-xl bg-emerald-700 px-4 py-4 text-lg font-bold text-white disabled:opacity-50">Assinar documento</button>
          <div className="border-t pt-4">
            <label className="block text-sm font-medium">Não concorda? Informe o motivo da recusa
              <textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={3} className="mt-1 w-full rounded-lg border p-3" /></label>
            <button onClick={recusar} disabled={ocupado || !dados.sua_vez || codigo.length !== 6 || motivo.trim().length < 3} className="mt-2 rounded-lg bg-red-50 px-4 py-2 font-bold text-red-700 disabled:opacity-50">Recusar com código</button>
          </div>
        </section>
      )}
      {concluido && <section className="rounded-2xl bg-emerald-50 p-5 font-bold text-emerald-800"><Check className="inline" /> Documento concluído por todos. Baixe o PDF com certificado acima.</section>}
      <p className="text-center text-xs text-gray-500">Assinatura eletrônica simples por código de e-mail. Não é assinatura qualificada ICP-Brasil nem avançada Gov.br.</p>
    </main>
  );
};
