import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, FileText, Loader2, RefreshCw } from 'lucide-react';
import api from '../api';

type Pendencia = { codigo: string; mensagem: string };
type Doc = { id: string; frete_id?: string; tipo: string; modo: string; ambiente: string; status: string;
  numero?: string; serie?: string; chave_acesso?: string; protocolo?: string; xml_url?: string; pdf_url?: string;
  mensagem?: string; pendencias?: Pendencia[]; responsavel?: string; criado_em: string };
type Frete = { id: string; placa?: string; origem: string; destino: string; valor_frete?: number; status?: string;
  data?: string; motoristas?: { usuarios?: { nome?: string } } };
type Evento = { id: string; tipo_evento: string; status_anterior?: string; status_novo?: string; mensagem?: string; criado_em: string };

const TIPOS = [
  { tipo: 'cte', label: 'CT-e', desc: 'Transporte de cargas' },
  { tipo: 'mdfe', label: 'MDF-e', desc: 'Manifesto da viagem' },
  { tipo: 'nfe', label: 'NF-e', desc: 'Mercadoria' },
  { tipo: 'nfse', label: 'NFS-e', desc: 'Serviço (ISS)' },
];
const STATUS_LABEL: Record<string, string> = {
  rascunho: 'Rascunho', aguardando_responsavel: 'Aguardando responsável', na_fila: 'Na fila',
  enviando: 'Enviando', aguardando_retorno: 'Aguardando retorno', autorizado: 'Autorizado',
  rejeitado: 'Rejeitado', cancelamento_solicitado: 'Cancelamento solicitado', cancelado: 'Cancelado',
  contingencia: 'Contingência', erro_temporario: 'Erro temporário', erro_definitivo: 'Erro definitivo', bloqueado: 'Bloqueado',
};
const campo = 'mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm';
const rotulo = 'text-sm font-medium text-gray-700';

export const FiscalOperacional: React.FC<{ freteIdInicial?: string }> = ({ freteIdInicial }) => {
  const [fretes, setFretes] = useState<Frete[]>([]);
  const [documentos, setDocumentos] = useState<Doc[]>([]);
  const [resumo, setResumo] = useState<Record<string, number>>({});
  const [busca, setBusca] = useState('');
  const [filtroStatus, setFiltroStatus] = useState('');
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [freteSel, setFreteSel] = useState<Frete | null>(null);
  const [form, setForm] = useState<any>({});
  const [pendencias, setPendencias] = useState<Record<string, Pendencia[]>>({});
  const [docsFrete, setDocsFrete] = useState<Doc[]>([]);
  const [eventos, setEventos] = useState<Evento[]>([]);
  const [docSel, setDocSel] = useState<Doc | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [canais, setCanais] = useState({ app: true, whatsapp: false, email: false });
  const [pacotes, setPacotes] = useState<any[]>([]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const r = await api.get('/fiscal/operacional', { params: busca ? { busca } : {} });
      setFretes(r.data?.fretes || []); setDocumentos(r.data?.documentos || []);
      setResumo(r.data?.resumo || {}); setErro('');
    } catch (e: any) { setErro(e?.response?.data?.message || 'Não foi possível carregar a página fiscal.'); }
    setCarregando(false);
  }, [busca]);
  useEffect(() => { carregar(); }, [carregar]);
  // Aberto pelo passo Fiscal do Novo Frete: já entra nos documentos daquele
  // frete (salvos nele), sem o operador procurar na lista.
  const freteInicialAberto = React.useRef('');
  useEffect(() => {
    if (freteIdInicial && freteInicialAberto.current !== freteIdInicial) {
      freteInicialAberto.current = freteIdInicial;
      void abrirFrete({ id: freteIdInicial, origem: '', destino: '' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freteIdInicial]);

  const abrirFrete = async (f: Frete) => {
    setFreteSel(f); setMensagem('');
    try {
      const r = await api.get(`/fiscal/operacional/fretes/${f.id}`);
      setForm(r.data?.dados || {}); setDocsFrete(r.data?.documentos || []);
      setPendencias(r.data?.pendencias_por_tipo || {});
      const rp = await api.get('/fiscal/operacional/pacotes', { params: { frete_id: f.id } }); setPacotes(rp.data?.pacotes || []);
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao abrir o frete.'); }
  };
  const set = (grupo: string, chave: string, valor: string) =>
    setForm((f: any) => ({ ...f, [grupo]: { ...(f[grupo] || {}), [chave]: valor } }));
  const salvarDados = async () => {
    if (!freteSel) return; setSalvando(true);
    try {
      const r = await api.put(`/fiscal/operacional/fretes/${freteSel.id}/dados`, form);
      setForm(r.data?.dados || form); setPendencias(r.data?.pendencias_por_tipo || {});
      setMensagem('Dados fiscais salvos. Confira as pendências por documento abaixo.');
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao salvar dados fiscais.'); }
    setSalvando(false);
  };
  const criarDoc = async (tipo: string) => {
    if (!freteSel) return;
    try {
      const r = await api.post(`/fiscal/operacional/fretes/${freteSel.id}/documentos/${tipo}`, { ambiente: 'homologacao' });
      setMensagem(r.data?.message || 'Documento criado.'); abrirFrete(freteSel); carregar();
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao criar documento.'); }
  };
  const acao = async (doc: Doc, nome: string) => {
    try {
      const corpo = nome === 'cancelamento' ? { motivo: 'Cancelamento solicitado na página fiscal.' }
        : nome === 'contingencia' ? { motivo: 'Contingência registrada na página fiscal.' } : {};
      const r = await api.post(`/fiscal/documentos/${doc.id}/${nome}`, corpo);
      setMensagem(r.data?.message || 'Ação registrada.');
      if (freteSel) abrirFrete(freteSel); carregar();
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha na ação fiscal.'); }
  };
  const verEventos = async (doc: Doc) => {
    setDocSel(doc);
    try { const r = await api.get(`/fiscal/documentos/${doc.id}`); setEventos(r.data?.eventos || []); }
    catch { setEventos([]); }
  };
  const enviarPacote = async () => {
    if (!freteSel) return;
    try { const r = await api.post(`/fiscal/operacional/fretes/${freteSel.id}/pacote-motorista`, { canais });
      setMensagem(r.data?.message || 'Pacote enviado.'); abrirFrete(freteSel);
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao enviar pacote.'); }
  };
  const reenviarPacote = async (id: string) => {
    try { const r = await api.post(`/fiscal/operacional/pacotes/${id}/reenviar`, { canais });
      setMensagem(r.data?.message || 'Pacote reenviado.'); if (freteSel) abrirFrete(freteSel);
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao reenviar pacote.'); }
  };
  const docsFiltrados = documentos.filter((d) => !filtroStatus || d.status === filtroStatus);
  const itensTexto = (form.itens || []).map((i: any) => [i.descricao, i.ncm, i.quantidade, i.valor_unitario].join(';')).join('\n');

  return (
    <main className="space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-800">Fiscal operacional</h1>
        <p className="text-sm text-gray-600">NF-e, CT-e, MDF-e e NFS-e ligados ao frete. Com ERP, o documento nasce e fica registrado no ERP da empresa e aqui fica o espelho. Sem ERP, emite o emissor configurado em Integrações de API. <strong>Produção bloqueada</strong> até homologação e liberação — o simulador só roda em homologação.</p>
      </header>
      {erro && <div className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"><AlertTriangle size={18} />{erro}</div>}
      {mensagem && <div className="flex gap-2 rounded-xl bg-blue-50 p-3 text-sm text-blue-800"><Check size={18} />{mensagem}</div>}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Resumo fiscal">
        {[['Documentos', resumo.total], ['Com pendências', resumo.com_pendencias], ['Na fila/processando', resumo.na_fila],
          ['Autorizados', resumo.autorizado], ['Rejeitados', resumo.rejeitado], ['Contingência', resumo.contingencia], ['Erros/bloqueados', resumo.erro]]
          .map(([label, valor]) => (
            <div key={String(label)} className="rounded-2xl border border-gray-100 bg-white p-4">
              <p className="text-2xl font-bold text-gray-800">{valor ?? 0}</p><p className="text-xs text-gray-500">{label}</p>
            </div>))}
      </section>

      <section className="rounded-2xl border border-gray-100 bg-white p-5">
        <div className="mb-3 flex flex-wrap gap-2">
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar frete por origem, destino ou placa"
            className="min-w-56 flex-1 rounded-lg border border-gray-200 px-3 py-2 text-sm" aria-label="Buscar frete" />
          <select value={filtroStatus} onChange={(e) => setFiltroStatus(e.target.value)} className="rounded-lg border border-gray-200 px-3 py-2 text-sm" aria-label="Filtrar por estado">
            <option value="">Todos os estados</option>
            {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button onClick={carregar} className="flex items-center gap-1 rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium"><RefreshCw size={16} />Atualizar</button>
        </div>
        {carregando && <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" />Carregando…</p>}
        <h2 className="mb-2 font-bold text-gray-800">Fretes recentes</h2>
        <ul className="divide-y divide-gray-100">
          {fretes.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <strong>{f.origem} → {f.destino}</strong>
              <span className="text-gray-500">{f.placa || 'sem placa'} · {f.motoristas?.usuarios?.nome || 'sem motorista'} · {f.status}</span>
              <button onClick={() => abrirFrete(f)} className="ml-auto rounded-lg bg-emerald-700 px-3 py-1.5 font-bold text-white">Dados e documentos</button>
            </li>))}
          {!carregando && fretes.length === 0 && <li className="py-2 text-sm text-gray-500">Nenhum frete encontrado.</li>}
        </ul>
      </section>

      {freteSel && (
        <section className="rounded-2xl border border-emerald-100 bg-white p-5" aria-label="Dados fiscais do frete">
          <h2 className="font-bold text-gray-800">{freteSel.origem} → {freteSel.destino}</h2>
          <p className="mb-4 text-sm text-gray-500">Complete tomador, carga, origem/destino, itens e impostos. As pendências de cada documento aparecem abaixo.</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className={rotulo}>Tomador (nome/razão social)<input className={campo} value={form.tomador?.nome || ''} onChange={(e) => set('tomador', 'nome', e.target.value)} /></label>
            <label className={rotulo}>Tomador (CPF/CNPJ)<input className={campo} value={form.tomador?.documento || ''} onChange={(e) => set('tomador', 'documento', e.target.value)} /></label>
            <label className={rotulo}>Responsável fiscal (funcionário/setor)<input className={campo} value={form.responsavel || ''} onChange={(e) => setForm({ ...form, responsavel: e.target.value })} /></label>
            <label className={rotulo}>Destinatário NF-e (nome)<input className={campo} value={form.destinatario?.nome || ''} onChange={(e) => set('destinatario', 'nome', e.target.value)} /></label>
            <label className={rotulo}>Destinatário NF-e (CPF/CNPJ)<input className={campo} value={form.destinatario?.documento || ''} onChange={(e) => set('destinatario', 'documento', e.target.value)} /></label>
            <label className={rotulo}>Código do serviço NFS-e<input className={campo} value={form.codigo_servico || ''} onChange={(e) => setForm({ ...form, codigo_servico: e.target.value })} /></label>
            <label className={rotulo}>Carga (descrição)<input className={campo} value={form.carga?.descricao || ''} onChange={(e) => set('carga', 'descricao', e.target.value)} /></label>
            <label className={rotulo}>Peso da carga (kg)<input className={campo} type="number" value={form.carga?.peso_kg || ''} onChange={(e) => set('carga', 'peso_kg', e.target.value)} /></label>
            <label className={rotulo}>Valor da mercadoria (R$)<input className={campo} type="number" value={form.carga?.valor_mercadoria || ''} onChange={(e) => set('carga', 'valor_mercadoria', e.target.value)} /></label>
            {(['origem', 'destino'] as const).map((lado) => (
              <React.Fragment key={lado}>
                <label className={rotulo}>{lado === 'origem' ? 'Origem' : 'Destino'} (município)<input className={campo} value={form[lado]?.municipio || ''} onChange={(e) => set(lado, 'municipio', e.target.value)} /></label>
                <label className={rotulo}>{lado === 'origem' ? 'Origem' : 'Destino'} (UF)<input className={campo} maxLength={2} value={form[lado]?.uf || ''} onChange={(e) => set(lado, 'uf', e.target.value.toUpperCase())} /></label>
                <label className={rotulo}>{lado === 'origem' ? 'Origem' : 'Destino'} (código IBGE)<input className={campo} value={form[lado]?.codigo_ibge || ''} onChange={(e) => set(lado, 'codigo_ibge', e.target.value)} /></label>
              </React.Fragment>))}
            <label className={rotulo}>ICMS (%)<input className={campo} type="number" step="0.01" value={form.impostos?.icms_aliquota ?? ''} onChange={(e) => set('impostos', 'icms_aliquota', e.target.value)} /></label>
            <label className={rotulo}>ISS (%)<input className={campo} type="number" step="0.01" value={form.impostos?.iss_aliquota ?? ''} onChange={(e) => set('impostos', 'iss_aliquota', e.target.value)} /></label>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
              <input type="checkbox" checked={form.impostos?.isento === true}
                onChange={(e) => setForm((f: any) => ({ ...f, impostos: { ...(f.impostos || {}), isento: e.target.checked } }))} />
              Isento / não incidência
            </label>
          </div>
          <label className={`${rotulo} mt-4 block`}>Itens da NF-e (um por linha: descrição;NCM;quantidade;valor unitário)
            <textarea className={campo} rows={3} value={itensTexto} onChange={(e) => setForm((f: any) => ({ ...f,
              itens: e.target.value.split('\n').filter(Boolean).map((linha) => { const [descricao, ncm, quantidade, valor_unitario] = linha.split(';');
                return { descricao: descricao?.trim(), ncm: ncm?.trim(), quantidade: Number(quantidade), valor_unitario: Number(valor_unitario) }; }) }))} />
          </label>
          <button onClick={salvarDados} disabled={salvando} className="mt-4 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
            {salvando ? 'Salvando…' : 'Salvar dados fiscais'}
          </button>

          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {TIPOS.map(({ tipo, label, desc }) => (
              <article key={tipo} className="rounded-xl bg-gray-50 p-4">
                <h3 className="flex items-center gap-2 font-bold text-gray-800"><FileText size={18} />{label}</h3>
                <p className="text-xs text-gray-500">{desc}</p>
                {(pendencias[tipo] || []).length === 0
                  ? <p className="mt-2 text-xs font-bold text-emerald-700">Sem pendências</p>
                  : <ul className="mt-2 space-y-1">{(pendencias[tipo] || []).map((p) => <li key={p.codigo} className="text-xs text-amber-800">• {p.mensagem}</li>)}</ul>}
                <button onClick={() => criarDoc(tipo)} className="mt-3 w-full rounded-lg bg-gray-800 px-3 py-2 text-sm font-bold text-white">
                  Criar {label} (homologação)
                </button>
              </article>))}
          </div>
          <div className="mt-5 rounded-xl bg-emerald-50 p-4">
            <h3 className="font-bold text-gray-800">Pacote ao motorista</h3>
            <p className="text-sm text-gray-600">Ao autorizar, o pacote vai automaticamente ao app do motorista. Aqui você envia/reenvia tudo de uma vez, sem baixar um por um.</p>
            <div className="mt-2 flex flex-wrap gap-4 text-sm">
              {(['app', 'whatsapp', 'email'] as const).map((c) => (
                <label key={c} className="flex items-center gap-2">
                  <input type="checkbox" checked={canais[c]} onChange={(e) => setCanais({ ...canais, [c]: e.target.checked })} />
                  {c === 'app' ? 'App + push' : c === 'whatsapp' ? 'WhatsApp (opcional)' : 'E-mail (opcional)'}
                </label>))}
              <button onClick={enviarPacote} className="rounded-lg bg-emerald-700 px-4 py-2 font-bold text-white">Enviar pacote ao motorista</button>
            </div>
            <ul className="mt-3 space-y-1 text-sm text-gray-600">
              {pacotes.map((pac: any) => (<li key={pac.id} className="flex flex-wrap items-center gap-2">
                <span>{new Date(pac.criado_em).toLocaleString('pt-BR')} — {pac.status}
                  {pac.ciencia_em ? ` · ciência ${new Date(pac.ciencia_em).toLocaleString('pt-BR')}` : ''}
                  {' · '}{Object.entries(pac.status_entrega || {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>
                <button onClick={() => reenviarPacote(pac.id)} className="rounded-lg bg-gray-200 px-3 py-1 font-medium">Reenviar</button>
              </li>))}
              {pacotes.length === 0 && <li>Nenhum pacote enviado ainda.</li>}
            </ul>
          </div>
          <ListaDocs docs={docsFrete} acao={acao} verEventos={verEventos} />
        </section>
      )}

      <section className="rounded-2xl border border-gray-100 bg-white p-5">
        <h2 className="mb-2 font-bold text-gray-800">Fila e espelho de documentos</h2>
        <ListaDocs docs={docsFiltrados} acao={acao} verEventos={verEventos} />
      </section>

      {docSel && (
        <section className="rounded-2xl border border-gray-100 bg-white p-5" aria-label="Eventos do documento">
          <h2 className="mb-2 font-bold text-gray-800">Eventos — {docSel.tipo.toUpperCase()} {docSel.numero ? `nº ${docSel.numero}` : ''}</h2>
          <ul className="space-y-1 text-sm text-gray-600">
            {eventos.map((e) => <li key={e.id}>{new Date(e.criado_em).toLocaleString('pt-BR')} — {e.tipo_evento}
              {e.status_anterior ? ` (${STATUS_LABEL[e.status_anterior] || e.status_anterior} → ${STATUS_LABEL[e.status_novo || ''] || e.status_novo})` : ''}
              {e.mensagem ? `: ${e.mensagem}` : ''}</li>)}
            {eventos.length === 0 && <li>Sem eventos registrados.</li>}
          </ul>
        </section>
      )}
    </main>
  );
};

const ListaDocs: React.FC<{ docs: Doc[]; acao: (d: Doc, a: string) => void; verEventos: (d: Doc) => void }> = ({ docs, acao, verEventos }) => (
  <ul className="mt-3 space-y-2">
    {docs.map((d) => (
      <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-gray-50 p-3 text-sm">
        <strong className="uppercase">{d.tipo}</strong>
        <span className="text-gray-500">{d.modo === 'erp_cliente' ? 'ERP da empresa (espelho)' : d.modo} · {d.ambiente}</span>
        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">{STATUS_LABEL[d.status] || d.status}</span>
        {d.numero && <span>nº {d.numero}{d.serie ? `/${d.serie}` : ''}</span>}
        {d.chave_acesso && <span className="break-all text-xs text-gray-500">chave {d.chave_acesso}</span>}
        {d.protocolo && <span className="text-xs text-gray-500">protocolo {d.protocolo}</span>}
        {d.responsavel && <span className="text-xs text-gray-500">resp. {d.responsavel}</span>}
        {(d.pendencias || []).map((p) => <span key={p.codigo} className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">{p.mensagem}</span>)}
        {d.mensagem && <span className="text-gray-500">{d.mensagem}</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          {d.xml_url && <a href={d.xml_url} target="_blank" rel="noreferrer" className="rounded-lg bg-gray-200 px-3 py-1 font-medium">XML</a>}
          {d.pdf_url && <a href={d.pdf_url} target="_blank" rel="noreferrer" className="rounded-lg bg-gray-200 px-3 py-1 font-medium">PDF</a>}
          <button onClick={() => verEventos(d)} className="rounded-lg bg-gray-200 px-3 py-1 font-medium">Eventos</button>
          <button onClick={() => acao(d, 'revalidar')} className="rounded-lg bg-gray-200 px-3 py-1 font-medium">Revalidar</button>
          {d.status === 'aguardando_responsavel' && <button onClick={() => acao(d, 'enfileirar')} className="rounded-lg bg-gray-200 px-3 py-1 font-medium">Enfileirar</button>}
          {d.status === 'na_fila' && <button onClick={() => acao(d, 'processar')} className="rounded-lg bg-blue-100 px-3 py-1 font-medium text-blue-800">Processar</button>}
          {['erro_temporario', 'rejeitado', 'contingencia', 'bloqueado'].includes(d.status) && <button onClick={() => acao(d, 'reenfileirar')} className="rounded-lg bg-blue-100 px-3 py-1 font-medium text-blue-800">Reenfileirar</button>}
          {['na_fila', 'aguardando_retorno', 'erro_temporario'].includes(d.status) && <button onClick={() => acao(d, 'contingencia')} className="rounded-lg bg-amber-100 px-3 py-1 font-medium text-amber-800">Contingência</button>}
          {d.status === 'autorizado' && <button onClick={() => acao(d, 'cancelamento')} className="rounded-lg bg-red-50 px-3 py-1 font-medium text-red-700">Solicitar cancelamento</button>}
        </span>
      </li>))}
    {docs.length === 0 && <li className="text-sm text-gray-500">Nenhum documento neste recorte.</li>}
  </ul>
);
