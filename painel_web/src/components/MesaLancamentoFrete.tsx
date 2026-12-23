import React, { useEffect, useState } from 'react';
import api from '../api';
import { CampoValorReais } from './CampoValorReais';
import { ChamadaMotoristas } from './ChamadaMotoristas';

// Lançamento do frete DENTRO da Mesa (etapa Comercial): antes o botão
// "Lançar frete para aprovação" navegava para Relatórios/Gerenciamento e
// abria o modal lá — o Comercial perdia a estimativa e o contexto da Mesa.
// Aqui o formulário é inline, pré-preenchido pela estimativa de rota, e
// cria pelo mesmo POST /fretes do Gerenciamento (idempotente por
// client_request_id). Aprovação do gestor é configurável por empresa
// (Configurações): ligada, Comercial lança aguardando e motorista só é
// notificado/chamado após o gestor aprovar; desligada, fecha direto.
// Motorista é OPCIONAL (mesma regra do Novo Frete, 2026-12-21): escolhido,
// o frete é criado e ele só é notificado; sem escolha, a chamada final é
// obrigatória — quem estiver disponível aceita (um no simples, vários no
// lote) e o frete nasce no aceite. Valor em reais com a máscara padrão do
// sistema (CampoValorReais): digita números, o campo organiza 14.000,00.
type Motorista = { id: string; nome: string };

const novoRequestId = () =>
  (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID()
    : `mesa-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export const MesaLancamentoFrete: React.FC<{ estimativa: any; onSolicitacao?: (d: any) => void }> = ({ estimativa, onSolicitacao }) => {
  const [aberto, setAberto] = useState(false);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const [motoristaId, setMotoristaId] = useState('');
  const [origem, setOrigem] = useState('');
  const [destino, setDestino] = useState('');
  const [observacao, setObservacao] = useState('');
  const [clienteContratante, setClienteContratante] = useState('');
  const [carga, setCarga] = useState('');
  const [pontosColeta, setPontosColeta] = useState<any[]>([]);
  const [jaLancada, setJaLancada] = useState(false);
  const [referenciaSolicitacao, setReferenciaSolicitacao] = useState('');
  const [clientesAnteriores, setClientesAnteriores] = useState<string[]>([]);
  const [modalidade, setModalidade] = useState<'valor_fixo' | 'por_tonelada'>('valor_fixo');
  const [valorFrete, setValorFrete] = useState('');
  const [toneladas, setToneladas] = useState('');
  const [valorTonelada, setValorTonelada] = useState('');
  const [data, setData] = useState(() => new Date().toISOString().slice(0, 10));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');
  const [ok, setOk] = useState('');
  const [chamadaFinal, setChamadaFinal] = useState(false);
  const [chamadaFeita, setChamadaFeita] = useState(false);
  const [chamadaAguardando, setChamadaAguardando] = useState(false);
  const solicitacaoId = new URLSearchParams(window.location.search).get('solicitacao');
  useEffect(() => {
    if (!solicitacaoId) return;
    api.get(`/shipper-inbox/solicitacoes/${solicitacaoId}/lancamento-mesa`).then(({ data }) => {
      setAberto(true);
      onSolicitacao?.(data);
      if (data.status === 'ACCEPTED') setJaLancada(true);
      if (data.reference_code) setReferenciaSolicitacao(data.reference_code);
      if (data.carga) setCarga(data.carga);
      if (Array.isArray(data.pontos_coleta)) setPontosColeta(data.pontos_coleta);
      if (data.origem) setOrigem(data.origem);
      if (data.destino) setDestino(data.destino);
      if (data.cliente_contratante) setClienteContratante(data.cliente_contratante);
      if (data.observacao_lancamento) setObservacao(data.observacao_lancamento);
      if (data.data) setData(data.data);
      if (data.peso_toneladas) { setToneladas(String(data.peso_toneladas)); setModalidade('por_tonelada'); }
      setOk('Solicitação do embarcador pré-preenchida. Confira valor e lance; a aprovação do gestor segue a regra da empresa.');
    }).catch(() => setErro('Não foi possível pré-preencher a partir da solicitação do embarcador.'));
  }, [solicitacaoId]);

  useEffect(() => {
    if (estimativa?.ok) {
      if (estimativa.origin) setOrigem(estimativa.origin);
      if (estimativa.destination) setDestino(estimativa.destination);
    }
  }, [estimativa]);

  const abrir = async () => {
    setAberto(true);
    setErro(''); setOk(''); setChamadaFinal(false); setChamadaFeita(false); setChamadaAguardando(false);
    if (!clientesAnteriores.length) {
      // Sugestões de clientes/embarcadores de lançamentos anteriores
      // (texto livre; sem cadastro separado para não travar o lançamento).
      api.get('/fretes').then(({ data: fretes }) => {
        const nomes = [...new Set((Array.isArray(fretes) ? fretes : [])
          .map((x: any) => (typeof x?.cliente_contratante === 'string' ? x.cliente_contratante.trim() : ''))
          .filter(Boolean))].slice(0, 50);
        setClientesAnteriores(nomes);
      }).catch(() => {});
    }
    if (!motoristas.length) {
      try {
        const { data: lista } = await api.get('/admin/motoristas');
        setMotoristas((Array.isArray(lista) ? lista : []).map((m: any) => ({
          id: m.id, nome: m.usuarios?.nome || m.nome || 'Motorista',
        })));
      } catch {
        setErro('Não foi possível carregar os motoristas.');
      }
    }
  };

  // Proveniência para o Portal acompanhar lançamento/aprovação: a referência
  // da solicitação vai sempre na observação, mesmo se o Comercial editar o texto.
  const observacaoComReferencia = () => {
    const base = observacao.trim();
    if (!referenciaSolicitacao || base.includes(referenciaSolicitacao)) return base;
    return [base, `Solicitação do embarcador ${referenciaSolicitacao}`].filter(Boolean).join(' — ');
  };

  const marcarLancada = async () => {
    if (!solicitacaoId) return;
    try { await api.post(`/shipper-inbox/solicitacoes/${solicitacaoId}/lancada-mesa`); setJaLancada(true); }
    catch { setErro('Lançamento feito, mas não foi possível tirar a solicitação de Novas. Confira em Solicitações de embarcadores.'); }
  };

  const salvar = async () => {
    setErro(''); setOk('');
    if (!origem.trim() || !destino.trim()) { setErro('Informe origem e destino.'); return; }
    if (modalidade === 'por_tonelada') {
      if (!(Number(toneladas) > 0) || !(Number(valorTonelada) > 0)) {
        setErro('Informe toneladas e valor por tonelada maiores que zero.'); return;
      }
    } else if (!(Number(valorFrete) > 0)) {
      setErro('Informe um valor de frete válido.'); return;
    }
    if (!motoristaId) {
      // Sem motorista escolhido: nada de obrigar seleção — a chamada final
      // (pré-preenchida) é o caminho, e o frete nasce no aceite.
      setChamadaFinal(true);
      return;
    }
    const payload: any = {
      motorista_id: motoristaId,
      origem: origem.trim(),
      destino: destino.trim(),
      modalidade_calculo: modalidade,
      quem_recebeu: 'proprietario',
      data,
      client_request_id: novoRequestId(),
      ...(estimativa?.ok ? { rota_estimativa: estimativa } : {}),
      ...(observacaoComReferencia() ? { observacao_lancamento: observacaoComReferencia() } : {}),
      ...(clienteContratante.trim() ? { cliente_contratante: clienteContratante.trim() } : {}),
      ...(carga.trim() ? { carga_descricao: carga.trim() } : {}),
    };
    if (modalidade === 'por_tonelada') {
      payload.toneladas = Number(toneladas);
      payload.valor_tonelada = Number(valorTonelada);
    } else {
      payload.valor_frete = Number(valorFrete);
    }
    setSalvando(true);
    try {
      const { data } = await api.post('/fretes', payload);
      await marcarLancada();
      setOk(data?.aprovacao_status === 'aguardando'
        ? 'Frete lançado e aguardando aprovação do gestor. O motorista só será notificado depois que o gestor aprovar na Mesa de Frete.'
        : 'Frete lançado a partir da Mesa e o motorista escolhido foi notificado. Ele já aparece no Gerenciamento de Fretes e na Torre.');
      setAberto(false);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível lançar o frete.');
    } finally {
      setSalvando(false);
    }
  };

  const campo = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm';
  return (
    <div>
      <button type="button" onClick={() => void abrir()}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800">
        Lançar frete na Mesa
      </button>
      {ok && <p role="status" className="mt-3 rounded-xl border border-green-100 bg-green-50 p-3 text-sm text-green-800">{ok}</p>}
      {aberto && (
        <section aria-label="Lançar frete" className="mt-4 rounded-2xl border border-gray-100 bg-white p-4">
          <h3 className="text-sm font-bold text-gray-800">Lançar frete sem sair da Mesa</h3>
          <p className="mt-1 text-xs text-gray-500">
            Pré-preenchido pela estimativa. Motorista é opcional: escolhido, ele
            só é notificado; sem escolha, você chama os motoristas no final e
            quem estiver disponível aceita. Se a empresa exige aprovação do
            gestor, o lançamento fica aguardando e o motorista só é notificado
            ou chamado depois que o gestor aprovar.
          </p>
          {jaLancada && <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Esta solicitação já foi lançada na Mesa e saiu de Novas — lançar de novo duplicaria o frete.</p>}
          {erro && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{erro}</p>}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-gray-600">Motorista (opcional)
              <select aria-label="Motorista (opcional)" value={motoristaId} onChange={(e) => setMotoristaId(e.target.value)} className={campo}>
                <option value="">A definir na chamada final</option>
                {motoristas.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-gray-600">Data
              <input aria-label="Data" type="date" value={data} onChange={(e) => setData(e.target.value)} className={campo} />
            </label>
            <label className="text-xs font-semibold text-gray-600">Origem
              <input aria-label="Origem" value={origem} onChange={(e) => setOrigem(e.target.value)} className={campo} />
            </label>
            <label className="text-xs font-semibold text-gray-600">Destino
              <input aria-label="Destino" value={destino} onChange={(e) => setDestino(e.target.value)} className={campo} />
            </label>
            <label className="text-xs font-semibold text-gray-600">Carga/produto
              <input aria-label="Carga/produto" value={carga} onChange={(e) => setCarga(e.target.value)} className={campo} placeholder="Ex.: Soja a granel" />
            </label>
            {pontosColeta.length > 0 && (
              <div className="text-xs font-semibold text-gray-600">Coleta(s) da solicitação
                <ul className="mt-1 space-y-1 font-normal text-gray-700">
                  {pontosColeta.map((pt: any, i: number) => (
                    <li key={i} className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
                      {pt.nome}{pt.quantidade ? ` — ${pt.quantidade} ${pt.quantity_unit === 'kg' ? 'kg' : 't'}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <label className="text-xs font-semibold text-gray-600 sm:col-span-2">Cliente/embarcador contratante (opcional)
              <input aria-label="Cliente/embarcador contratante" value={clienteContratante}
                onChange={(e) => setClienteContratante(e.target.value)} className={campo}
                list="mesa-clientes-anteriores" autoComplete="off"
                placeholder="Quem está comprando o serviço — ex.: Fazenda Boa Vista" />
              <datalist id="mesa-clientes-anteriores">
                {clientesAnteriores.map((nome) => <option key={nome} value={nome} />)}
              </datalist>
            </label>
            <label className="text-xs font-semibold text-gray-600 sm:col-span-2">Observação para o gestor (opcional)
              <textarea aria-label="Observação para o gestor" value={observacao}
                onChange={(e) => setObservacao(e.target.value)} rows={2} className={campo}
                placeholder="Ex.: cliente pede coleta só após as 7h; fazenda sem balança" />
            </label>
            <label className="text-xs font-semibold text-gray-600">Forma de cálculo
              <select aria-label="Forma de cálculo" value={modalidade}
                onChange={(e) => setModalidade(e.target.value as 'valor_fixo' | 'por_tonelada')} className={campo}>
                <option value="valor_fixo">Valor fixo</option>
                <option value="por_tonelada">Valor por tonelada</option>
              </select>
            </label>
            {modalidade === 'valor_fixo' ? (
              <label className="text-xs font-semibold text-gray-600">Valor do frete (R$)
                <CampoValorReais ariaLabel="Valor do frete" valor={valorFrete}
                  aoMudar={setValorFrete} className={campo} />
              </label>
            ) : (
              <>
                <label className="text-xs font-semibold text-gray-600">Peso total (toneladas)
                  <input aria-label="Peso total" inputMode="decimal" value={toneladas}
                    onChange={(e) => setToneladas(e.target.value)} className={campo} />
                </label>
                <label className="text-xs font-semibold text-gray-600">Valor por tonelada (R$)
                  <CampoValorReais ariaLabel="Valor por tonelada" valor={valorTonelada}
                    aoMudar={setValorTonelada} className={campo} />
                </label>
              </>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={salvando || jaLancada} onClick={() => void salvar()}
              className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
              {salvando ? 'Lançando…' : motoristaId ? 'Confirmar lançamento' : 'Continuar para chamar motoristas'}
            </button>
            <button type="button" onClick={() => setAberto(false)}
              className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700">
              Cancelar
            </button>
          </div>
          {chamadaFinal && (
            <div className="mt-4 rounded-2xl border border-green-100 bg-green-50/50 p-4">
              <h4 className="text-sm font-bold text-gray-800">Chamar motoristas</h4>
              <p className="mt-1 text-sm text-gray-600">
                <b>Chame os motoristas.</b> Quem estiver disponível aceita: um no
                frete simples ou vários no lote. O frete nasce no aceite de cada
                motorista. A chamada é obrigatória para concluir — ou volte e
                escolha um motorista acima. Se a empresa exige aprovação do
                gestor, confirmar a chamada só envia o lançamento para o gestor
                aprovar na Mesa; os motoristas só são chamados depois da
                aprovação.
              </p>
              <div className="mt-3">
                <ChamadaMotoristas
                  iniciais={{
                    origem: origem.trim(),
                    destino: destino.trim(),
                    pesoToneladas: modalidade === 'por_tonelada' ? toneladas : '',
                    valorPorCaminhao: modalidade === 'por_tonelada' ? valorTonelada : valorFrete,
                    modalidadeValor: modalidade === 'por_tonelada' ? 'valor_por_tonelada' : 'valor_fixo_caminhao',
                    observacao: observacaoComReferencia(),
                    clienteContratante: clienteContratante.trim(),
                    carga: carga.trim(),
                  }}
                  onChamadaCriada={(resultado: any) => { void marcarLancada(); setChamadaFeita(true); setChamadaAguardando(resultado?.aprovacao_status === 'aguardando'); }}
                />
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" disabled={!chamadaFeita}
                  onClick={() => { setAberto(false); setOk(chamadaAguardando ? 'Lançamento enviado e aguardando aprovação do gestor. Os motoristas só serão chamados depois que o gestor aprovar na Mesa de Frete.' : 'Chamada disparada a partir da Mesa. Quem aceitar gera o frete e aparece no Gerenciamento de Fretes e na Torre.'); }}
                  className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                  {chamadaFeita ? 'Concluir' : 'Chame para concluir'}
                </button>
                <button type="button" onClick={() => setChamadaFinal(false)}
                  className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700">
                  Voltar ao lançamento
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
