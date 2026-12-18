import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, Plug, X } from 'lucide-react';
import api from '../api';

type Campo = { chave: string; label: string; tipo: 'text' | 'password' | 'select'; obrigatorio?: boolean; options?: { value: string; label: string }[] };
type Item = {
  servico: string; nome: string; categoria: string; escopo: string; descricao: string; campos: Campo[];
  configurado: boolean; status: string; config_publica: Record<string, string>; campos_mascarados: Record<string, string>;
  ultimo_teste_em: string | null; ultimo_teste_status: string | null; ultimo_teste_mensagem: string | null;
};
type DocFiscal = { id: string; tipo: string; modo: string; ambiente: string; status: string; numero?: string; mensagem?: string; pendencias?: { codigo: string; mensagem: string }[]; criado_em: string };
type Auditoria = { id: string; acao: string; resultado: string; criado_em: string; detalhes?: { campos_alterados?: string[] } };

const escopoLabel: Record<string, string> = {
  empresa: 'Conta da empresa', empresa_ou_plataforma: 'Empresa ou plataforma', plataforma: 'Plataforma Matopiba',
};

export const IntegracoesEmpresa: React.FC = () => {
  const [itens, setItens] = useState<Item[]>([]);
  const [erro, setErro] = useState('');
  const [selecionado, setSelecionado] = useState<Item | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [auditoria, setAuditoria] = useState<Auditoria[]>([]);
  const [auditoriaAviso, setAuditoriaAviso] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [empresaId, setEmpresaId] = useState<string | null | undefined>(undefined);
  const [docsFiscais, setDocsFiscais] = useState<DocFiscal[]>([]);
  const [erroFiscal, setErroFiscal] = useState('');

  const carregar = async () => {
    try {
      const resp = await api.get('/integracoes/empresa/catalogo');
      setItens(resp.data?.integracoes || []); setEmpresaId(resp.data?.empresa_id || null); setErro('');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar as integrações da empresa.');
    }
  };
  const carregarDocs = async () => {
    try { const r = await api.get('/fiscal/documentos'); setDocsFiscais(r.data?.documentos || []); setErroFiscal(''); }
    catch (e: any) { setErroFiscal(e?.response?.data?.message || 'Documentos fiscais indisponíveis.'); }
  };
  useEffect(() => { carregar(); carregarDocs(); }, []);
  const criarTesteFiscal = async () => {
    try {
      const r = await api.post('/fiscal/documentos', { tipo: 'cte', ambiente: 'homologacao', origem_tipo: 'teste_homologacao', origem_id: `teste-${Date.now()}`,
        payload: { tomador: { documento: '00000000000191' }, carga: { descricao: 'Carga de teste', peso_kg: 1000 }, origem: { uf: 'BA' }, destino: { uf: 'GO' }, valor: 100 } });
      setMensagem(r.data?.message || 'Documento de homologação criado.'); carregarDocs();
    } catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha ao criar documento de homologação.'); }
  };
  const acaoFiscal = async (doc: DocFiscal, acao: string) => {
    try { await api.post(`/fiscal/documentos/${doc.id}/${acao}`, acao === 'cancelamento' ? { motivo: 'Cancelamento solicitado na tela de integrações.' } : {}); carregarDocs(); }
    catch (e: any) { setMensagem(e?.response?.data?.message || 'Falha na ação fiscal.'); }
  };

  const abrir = async (item: Item) => {
    setSelecionado(item); setForm({ ...item.config_publica }); setMensagem(''); setAuditoria([]); setAuditoriaAviso('');
    try {
      const resp = await api.get(`/integracoes/empresa/${item.servico}/auditoria`);
      setAuditoria(resp.data?.auditoria || []); setAuditoriaAviso(resp.data?.indisponivel ? (resp.data?.message || 'Histórico de auditoria indisponível.') : '');
    } catch { /* auditoria vazia não bloqueia configuração */ }
  };

  const salvar = async () => {
    if (!selecionado) return;
    if (!empresaId) { setMensagem('Selecione uma empresa para configurar as integrações dela. Sem empresa no contexto, nada é salvo.'); return; }
    setSalvando(true); setMensagem('');
    try {
      const resp = await api.put(`/integracoes/empresa/${selecionado.servico}`, { config: form }, { timeout: 12000 });
      setMensagem(resp.data?.message || 'Configuração salva.');
      await carregar(); setSelecionado(resp.data?.integracao || selecionado);
    } catch (e: any) {
      setMensagem(e?.code === 'ECONNABORTED'
        ? 'Salvar demorou demais e foi interrompido. Confira o card antes de tentar de novo — a escrita não foi confirmada.'
        : (e?.response?.data?.message || 'Falha ao salvar.'));
    } finally { setSalvando(false); }
  };

  const testar = async (item: Item) => {
    if (!empresaId) { setMensagem('Selecione uma empresa para testar as integrações dela.'); return; }
    setTestando(item.servico); setMensagem('');
    try {
      const resp = await api.post(`/integracoes/empresa/${item.servico}/testar`, undefined, { timeout: 12000 });
      setMensagem(`${item.nome}: ${resp.data?.message || 'Teste concluído.'}`);
    } catch (e: any) {
      setMensagem(`${item.nome}: ${e?.code === 'ECONNABORTED' ? 'teste demorou demais e foi interrompido.' : (e?.response?.data?.message || 'Falha no teste.')}`);
    } finally { setTestando(''); carregar(); }
  };

  return (
    <section className="space-y-4" aria-labelledby="integracoes-empresa-titulo">
      <div>
        <h3 id="integracoes-empresa-titulo" className="text-xl font-bold text-gray-800">APIs da empresa</h3>
        <p className="text-sm text-gray-600">Fiscal, ERP, cobrança, WhatsApp, mapas, e-mail e demais APIs ficam aqui. Segredos são criptografados, nunca exibidos; campo secreto em branco mantém o atual.</p>
      </div>
      {erro && <div className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"><AlertTriangle size={18} />{erro}</div>}
      {empresaId === null && !erro && <div className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"><AlertTriangle size={18} />Sem empresa no contexto: os cards são só leitura. Selecione uma empresa para salvar ou testar.</div>}
      {mensagem && <div className="flex gap-2 rounded-xl bg-blue-50 p-3 text-sm text-blue-800"><Check size={18} />{mensagem}</div>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {itens.map((item) => (
          <article key={item.servico} className="rounded-2xl border border-gray-100 bg-white p-5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="flex gap-3"><span className="rounded-xl bg-emerald-50 p-2.5 text-emerald-700"><Plug size={22} /></span>
                <div><h4 className="font-bold text-gray-800">{item.nome}</h4><p className="text-xs text-gray-500">{escopoLabel[item.escopo] || item.escopo}</p></div></div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${item.status === 'erro' ? 'bg-red-50 text-red-700' : item.configurado ? 'bg-blue-50 text-blue-700' : 'bg-gray-50 text-gray-600'}`}>
                {item.status === 'erro' ? 'Erro' : item.configurado ? 'Configurado' : 'Não configurado'}
              </span>
            </div>
            <p className="mb-3 text-sm text-gray-500">{item.descricao}</p>
            <p className="mb-4 text-xs text-gray-400">Último teste: {item.ultimo_teste_em ? new Date(item.ultimo_teste_em).toLocaleString('pt-BR') : 'nunca'}{item.ultimo_teste_mensagem ? ` — ${item.ultimo_teste_mensagem}` : ''}</p>
            <div className="flex gap-2">
              <button onClick={() => abrir(item)} className="flex-1 rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200">Configurar</button>
              <button onClick={() => testar(item)} disabled={!empresaId || !item.configurado || testando === item.servico} className="flex flex-1 items-center justify-center rounded-lg bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50">
                {testando === item.servico ? <Loader2 size={16} className="animate-spin" /> : 'Testar conexão'}
              </button>
            </div>
          </article>
        ))}
      </div>

      <section className="rounded-2xl border border-gray-100 bg-white p-5" aria-labelledby="docs-fiscais-titulo">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div><h4 id="docs-fiscais-titulo" className="font-bold text-gray-800">Documentos fiscais — fila e espelho</h4>
          <p className="text-sm text-gray-500">Com ERP, o registro oficial fica no ERP da empresa. Sem ERP, o emissor configurado emite. Produção segue bloqueada até homologação e liberação.</p></div>
          <button onClick={criarTesteFiscal} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white">Criar teste de homologação</button>
        </div>
        {erroFiscal && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{erroFiscal}</p>}
        {!erroFiscal && docsFiscais.length === 0 && <p className="text-sm text-gray-500">Nenhum documento fiscal registrado ainda.</p>}
        <ul className="space-y-2">{docsFiscais.slice(0, 10).map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-gray-50 p-3 text-sm">
            <strong className="uppercase">{d.tipo}</strong><span>{d.modo} · {d.ambiente}</span>
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">{d.status}</span>
            {d.numero && <span>nº {d.numero}</span>}{d.mensagem && <span className="text-gray-500">{d.mensagem}</span>}
            {(d.pendencias || []).map((p) => <span key={p.codigo} className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">{p.mensagem}</span>)}
            <span className="ml-auto flex gap-2">
              {d.status === 'aguardando_responsavel' && <button onClick={() => acaoFiscal(d, 'enfileirar')} className="rounded-lg bg-gray-200 px-3 py-1 font-medium">Enfileirar</button>}
              {d.status === 'na_fila' && <button onClick={() => acaoFiscal(d, 'processar')} className="rounded-lg bg-blue-100 px-3 py-1 font-medium text-blue-800">Processar</button>}
              {d.status === 'autorizado' && <button onClick={() => acaoFiscal(d, 'cancelamento')} className="rounded-lg bg-red-50 px-3 py-1 font-medium text-red-700">Solicitar cancelamento</button>}
            </span>
          </li>))}</ul>
      </section>

      {selecionado && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={`Configurar ${selecionado.nome}`}>
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div><h4 className="text-lg font-bold text-gray-800">{selecionado.nome}</h4><p className="text-sm text-gray-500">{selecionado.descricao}</p></div>
              <button onClick={() => setSelecionado(null)} aria-label="Fechar" className="rounded-lg p-2 hover:bg-gray-100"><X size={20} /></button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {selecionado.campos.map((campo) => (
                <label key={campo.chave} className="text-sm font-medium text-gray-700">
                  {campo.label}{campo.obrigatorio ? ' *' : ''}
                  {campo.tipo === 'select' ? (
                    <select value={form[campo.chave] || ''} onChange={(e) => setForm({ ...form, [campo.chave]: e.target.value })} className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2">
                      <option value="">Selecione</option>
                      {campo.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <input type={campo.tipo} autoComplete="off" value={form[campo.chave] || ''}
                      placeholder={campo.tipo === 'password' && selecionado.campos_mascarados[campo.chave] ? 'Cadastrado — deixe em branco para manter' : ''}
                      onChange={(e) => setForm({ ...form, [campo.chave]: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2" />
                  )}
                </label>
              ))}
            </div>
            <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Não envie arquivo de certificado A1 nem senha do certificado nesta etapa. A emissão fiscal real só será ligada após validação fiscal, homologação e orientação do responsável.</p>
            {auditoriaAviso && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">{auditoriaAviso}</p>}
            {auditoria.length > 0 && (
              <div className="mt-4"><h5 className="mb-2 text-sm font-bold text-gray-700">Auditoria recente</h5>
                <ul className="space-y-1 text-xs text-gray-500">{auditoria.slice(0, 8).map((a) => <li key={a.id}>{new Date(a.criado_em).toLocaleString('pt-BR')} — {a.acao}: {a.resultado}{a.detalhes?.campos_alterados?.length ? ` (${a.detalhes.campos_alterados.join(', ')})` : ''}</li>)}</ul>
              </div>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setSelecionado(null)} className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium">Cancelar</button>
              <button onClick={salvar} disabled={salvando || !empresaId} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{salvando ? 'Salvando…' : 'Salvar'}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
