import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api';
import { agruparCadeiasChamadas } from '../utils/cadeiaChamadas';
import type { TentativaHistorico } from '../utils/cadeiaChamadas';

// Fila de aprovação do gestor: lançamentos do Comercial aguardando decisão
// (frete com motorista ou chamada sem motorista/lote). Aprovar libera a
// operação (notifica/chama motorista); recusar exige motivo e avisa quem
// lançou. Só aparece na etapa do gestor (launch.approve).
type Item = {
  tipo: 'frete' | 'chamada';
  id: string;
  origem: string;
  destino: string;
  cliente_contratante?: string | null;
  origem_detalhada?: string | null;
  destino_exato?: string | null;
  pontos_coleta?: Array<{ nome?: string | null; endereco?: string | null; peso_kg?: number | null }>;
  carga_descricao?: string | null;
  observacao_lancamento?: string | null;
  equipamento?: string | null;
  valor_frete?: number | null;
  valor_total_estimado?: number | null;
  toneladas?: number | null;
  peso_total_kg?: number | null;
  valor_por_caminhao?: number | null;
  valor_unitario?: number | null;
  valor_tonelada?: number | null;
  modalidade_valor?: string | null;
  modalidade_calculo?: string | null;
  caminhoes_necessarios?: number | null;
  distancia_km?: number | null;
  duracao_minutos?: number | null;
  pedagio?: number | null;
  custo_rota_estimado?: number | null;
  data?: string | null;
  escopo_motoristas?: string | null;
  validade_minutos?: number | null;
  exigir_equipamento?: boolean;
  incluir_em_viagem?: boolean;
  capacidade_minima_kg?: number | null;
  distancia_maxima_km?: number | null;
  motorista_nome?: string | null;
  motorista_placa?: string | null;
  comissao_percentual?: number | null;
  comissao_estimada?: number | null;
  quem_recebeu?: string | null;
  solicitada_por_nome?: string | null;
  created_at?: string;
  aprovacao_status?: string | null;
  decidida_por_nome?: string | null;
  decidida_em?: string | null;
  aprovacao_observacao?: string | null;
  motivo_recusa?: string | null;
  chamada_status?: string | null;
  status_efetivo?: string | null;
  frete_status?: string | null;
  expires_at?: string | null;
  confirmados?: number;
  aguardando_resposta?: number;
  recusados?: number;
  aceitos?: Array<{ motorista_nome?: string | null; placa?: string | null;
    frete_id?: string | null; frete_status?: string | null }>;
  tentativa_numero?: number | null;
  chamada_anterior_id?: string | null;
  resultado_anterior?: string | null;
  // Um card por cadeia no acompanhamento: vigente + histórico dentro.
  cadeia_id?: string | null;
  vigente_id?: string | null;
  total_tentativas?: number | null;
  historico_tentativas?: TentativaHistorico[] | null;
  insercao_manual?: {
    caminho?: string | null; motivo?: string | null;
    tentativas_expiradas_sem_resposta?: number | null;
  } | null;
};

const ROTULO_STATUS: Record<string, string> = {
  aberta: 'Chamada aberta — aguardando resposta',
  preenchida: 'Chamada preenchida',
  expirada: 'Chamada expirada',
  cancelada: 'Chamada cancelada',
  sem_motoristas: 'Encerrada sem motoristas',
  recusada_gestor: 'Recusada por você',
  ativo: 'Frete ativo',
  pendente: 'Frete pendente',
  em_andamento: 'Frete em andamento',
  concluido: 'Frete concluído',
  finalizado: 'Frete finalizado',
  cancelado: 'Frete cancelado',
};

const ROTULO_CURTO: Record<string, string> = {
  aberta: 'aberta', preenchida: 'preenchida', expirada: 'expirada',
  cancelada: 'cancelada', sem_motoristas: 'sem motoristas',
  recusada_gestor: 'recusada pelo gestor', aguardando_aprovacao: 'aguardando aprovação',
};

const reais = (v: any) => v === null || v === undefined
  ? null
  : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const num = (v: any, casas = 0) => v === null || v === undefined
  ? null
  : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });

const dataHora = (v?: string | null) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const duracao = (min?: number | null) => {
  if (min === null || min === undefined) return null;
  const h = Math.floor(Number(min) / 60);
  const m = Math.round(Number(min) % 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}min` : `${m}min`;
};

export const MesaAprovacoesGestor: React.FC<{ ativa?: boolean }> = ({ ativa = true }) => {
  const [itens, setItens] = useState<Item[]>([]);
  const [recentes, setRecentes] = useState<Item[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [recusandoId, setRecusandoId] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [decidindoId, setDecidindoId] = useState<string | null>(null);
  const [detalheId, setDetalheId] = useState<string | null>(null);
  const [aprovandoId, setAprovandoId] = useState<string | null>(null);
  const [observacaoGestor, setObservacaoGestor] = useState('');
  const [atualizando, setAtualizando] = useState(false);
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState<Date | null>(null);
  const [erroAtualizacao, setErroAtualizacao] = useState('');
  const carregandoRef = useRef(false);

  const carregar = useCallback(async (manual = false) => {
    if (carregandoRef.current) return;
    carregandoRef.current = true;
    setCarregando(true);
    if (manual) { setAtualizando(true); setErroAtualizacao(''); }
    try {
      const { data } = await api.get('/fretes/aprovacoes/pendentes');
      // Pendentes NÃO agrupam: cada aguardando precisa da decisão do
      // gestor. Recentes (acompanhamento) são um card por cadeia —
      // backend já agrupa, aqui é defesa contra tentativas separadas.
      setItens(Array.isArray(data?.itens) ? data.itens : []);
      setRecentes(agruparCadeiasChamadas(
        Array.isArray(data?.recentes) ? data.recentes : [],
        { ehChamada: (item: Item) => item.tipo === 'chamada' },
      ) as Item[]);
      setErro('');
      setErroAtualizacao('');
      setUltimaAtualizacao(new Date());
    } catch (e: any) {
      const mensagem = e?.response?.data?.message
        || 'Não foi possível atualizar. Os dados exibidos foram mantidos.';
      // Erro visível junto ao botão, sem apagar fila nem decisões recentes.
      setErroAtualizacao(mensagem);
      setErro((atual) => atual || mensagem);
    } finally {
      carregandoRef.current = false;
      setCarregando(false);
      setAtualizando(false);
    }
  }, []);

  useEffect(() => { if (ativa) void carregar(); }, [carregar, ativa]);
  // Acompanhamento vivo: aceite/recusa/expiração aparecem sem recarregar.
  useEffect(() => {
    if (!ativa) return undefined;
    const t = setInterval(() => { void carregar(); }, 30000);
    return () => clearInterval(t);
  }, [carregar, ativa]);

  const decidir = async (item: Item, decisao: 'aprovar' | 'recusar') => {
    if (decisao === 'recusar' && motivo.trim().length < 3) {
      setAviso('Informe o motivo da recusa.');
      return;
    }
    setDecidindoId(item.id);
    setAviso('');
    try {
      await api.post(`/fretes/aprovacoes/${item.tipo}/${item.id}/decidir`, {
        decisao,
        ...(decisao === 'recusar' ? { motivo: motivo.trim() } : {}),
        ...(decisao === 'aprovar' && observacaoGestor.trim()
          ? { observacao: observacaoGestor.trim() } : {}),
      });
      setRecusandoId(null);
      setMotivo('');
      setAprovandoId(null);
      setObservacaoGestor('');
      setAviso(decisao === 'aprovar'
        ? 'Frete aprovado. O motorista foi notificado ou a chamada foi disparada.'
        : 'Frete recusado. Quem lançou foi notificado com o motivo.');
      await carregar();
    } catch (e: any) {
      setAviso(e?.response?.data?.message || 'Não foi possível registrar a decisão.');
    } finally {
      setDecidindoId(null);
    }
  };

  return (
    <section aria-label="Fretes aguardando aprovação" className="mb-6">
      <h2 className="text-lg font-bold text-gray-800">Aguardando sua aprovação</h2>
      <p className="mb-3 max-w-2xl text-sm text-gray-500">
        Lançamentos do Comercial aguardando sua decisão. Ao aprovar, o motorista
        é notificado ou a chamada é disparada; ao recusar, quem lançou recebe o motivo.
      </p>
      {erro && <p role="alert" className="mb-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{erro}</p>}
      {aviso && <p role="status" className="mb-3 rounded-xl bg-green-50 p-3 text-sm text-green-800">{aviso}</p>}
      {carregando && !itens.length && <p className="text-sm text-gray-500">Carregando aprovações…</p>}
      {!carregando && !erro && itens.length === 0 && (
        <p className="rounded-2xl border border-gray-100 bg-white p-4 text-sm text-gray-600">
          Nenhum frete aguardando aprovação no momento.
        </p>
      )}
      <ul className="space-y-2">
        {itens.map((item) => {
          const valorTotal = reais(item.valor_total_estimado ?? item.valor_frete);
          const pesoT = item.peso_total_kg
            ? Number(item.peso_total_kg) / 1000
            : (item.toneladas ? Number(item.toneladas) : null);
          const detalhes: Array<[string, string]> = [];
          const add = (rotulo: string, valor: string | null | undefined) => {
            if (valor) detalhes.push([rotulo, valor]);
          };
          add('Cliente/embarcador', item.cliente_contratante || 'Não informado no lançamento');
          add('Origem (coleta)', item.origem_detalhada || item.origem);
          (item.pontos_coleta || []).forEach((ponto, i) => {
            add(`Ponto de coleta ${i + 1}`,
              [ponto.nome, ponto.endereco, ponto.peso_kg ? `${num(Number(ponto.peso_kg) / 1000, 1)} t` : null]
                .filter(Boolean).join(' · ') || null);
          });
          add('Destino exato (entrega)', item.destino_exato || item.destino);
          add('Carga', item.carga_descricao);
          add('Observação do Comercial', item.observacao_lancamento);
          add('Equipamento pedido', item.equipamento
            ? `${item.equipamento}${item.exigir_equipamento ? ' (obrigatório)' : ''}` : null);
          add('Peso total', pesoT !== null ? `${num(pesoT, pesoT % 1 ? 1 : 0)} t` : null);
          add('Caminhões necessários', item.caminhoes_necessarios
            ? String(item.caminhoes_necessarios) : null);
          add('Valor total', valorTotal);
          add('Valor por tonelada', item.valor_tonelada ? `${reais(item.valor_tonelada)}/t` : null);
          add('Valor por caminhão', item.valor_por_caminhao ? reais(item.valor_por_caminhao) : null);
          add('Distância estimada', item.distancia_km ? `${num(item.distancia_km)} km` : null);
          add('Tempo estimado', duracao(item.duracao_minutos));
          add('Pedágio estimado', item.pedagio ? reais(item.pedagio) : null);
          add('Custo de rota estimado', item.custo_rota_estimado ? reais(item.custo_rota_estimado) : null);
          add('Data do frete', item.data
            ? new Date(`${item.data}T12:00:00`).toLocaleDateString('pt-BR') : null);
          add('Motorista', item.tipo === 'frete'
            ? [item.motorista_nome || 'Escolhido no lançamento', item.motorista_placa]
              .filter(Boolean).join(' · ')
            : 'Sem motorista escolhido: chamada após aprovação');
          add('Comissão estimada', item.comissao_estimada
            ? `${reais(item.comissao_estimada)}${item.comissao_percentual ? ` (${num(item.comissao_percentual, 1)}%)` : ''}`
            : null);
          add('Quem recebe', item.quem_recebeu);
          add('Escopo da chamada', item.escopo_motoristas === 'frota_propria'
            ? 'Frota própria'
            : item.escopo_motoristas ? 'Frota própria e autônomos' : null);
          add('Validade da chamada', item.validade_minutos ? `${item.validade_minutos} min após aprovar` : null);
          add('Capacidade mínima', item.capacidade_minima_kg
            ? `${num(Number(item.capacidade_minima_kg) / 1000, 1)} t` : null);
          add('Distância máxima do motorista', item.distancia_maxima_km
            ? `${num(item.distancia_maxima_km)} km` : null);
          add('Lançado por', item.solicitada_por_nome);
          add('Lançado em', dataHora(item.created_at));
          const aberto = detalheId === item.id;
          return (
            <li key={`${item.tipo}-${item.id}`} className="rounded-2xl border border-gray-100 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800">{item.origem} → {item.destino}</p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {item.cliente_contratante
                      ? `Cliente: ${item.cliente_contratante} · `
                      : 'Cliente não informado no lançamento · '}
                    {item.carga_descricao ? `${item.carga_descricao} · ` : ''}
                    {pesoT !== null ? `${num(pesoT, pesoT % 1 ? 1 : 0)} t · ` : ''}
                    {item.caminhoes_necessarios ? `${item.caminhoes_necessarios} caminhão(ões) · ` : ''}
                    {valorTotal ? `${valorTotal}` : ''}
                    {item.valor_tonelada ? ` (${reais(item.valor_tonelada)}/t)` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {item.tipo === 'frete'
                      ? `Motorista: ${item.motorista_nome || 'escolhido no lançamento'}${item.motorista_placa ? ` · ${item.motorista_placa}` : ''}`
                      : 'Sem motorista escolhido: chamada após aprovação'}
                    {item.solicitada_por_nome ? ` · Lançado por ${item.solicitada_por_nome}` : ''}
                    {dataHora(item.created_at) ? ` em ${dataHora(item.created_at)}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" aria-expanded={aberto}
                    onClick={() => setDetalheId(aberto ? null : item.id)}
                    className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                    {aberto ? 'Ocultar detalhes' : 'Ver detalhes'}
                  </button>
                  <button type="button" disabled={decidindoId === item.id}
                    onClick={() => { setAprovandoId(aprovandoId === item.id ? null : item.id); setObservacaoGestor(''); }}
                    className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                    Aprovar
                  </button>
                  <button type="button" disabled={decidindoId === item.id}
                    onClick={() => { setRecusandoId(recusandoId === item.id ? null : item.id); setMotivo(''); }}
                    className="inline-flex min-h-11 items-center rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700">
                    Recusar
                  </button>
                </div>
              </div>
              {aberto && (
                <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 rounded-xl bg-gray-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
                  {detalhes.map(([rotulo, valor]) => (
                    <div key={rotulo} className="min-w-0">
                      <dt className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{rotulo}</dt>
                      <dd className="break-words text-sm text-gray-800">{valor}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {item.observacao_lancamento && (
                <p className="mt-3 rounded-xl border border-amber-100 bg-amber-50 p-3 text-sm text-amber-900">
                  <span className="font-semibold">Observação do Comercial: </span>
                  {item.observacao_lancamento}
                </p>
              )}
              {aprovandoId === item.id && (
                <div className="mt-3 rounded-xl border border-green-100 bg-green-50 p-3">
                  <label className="block text-xs font-semibold text-green-800" htmlFor={`observacao-gestor-${item.id}`}>
                    Observação ao aprovar (opcional, vai para quem lançou)
                  </label>
                  <textarea id={`observacao-gestor-${item.id}`} value={observacaoGestor}
                    onChange={(e) => setObservacaoGestor(e.target.value)} rows={2}
                    className="mt-1 w-full rounded-lg border border-green-200 bg-white p-2 text-sm" />
                  <div className="mt-2 flex gap-2">
                    <button type="button" disabled={decidindoId === item.id}
                      onClick={() => void decidir(item, 'aprovar')}
                      className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      Confirmar aprovação
                    </button>
                    <button type="button" onClick={() => setAprovandoId(null)}
                      className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                      Voltar
                    </button>
                  </div>
                </div>
              )}
              {recusandoId === item.id && (
                <div className="mt-3 rounded-xl border border-red-100 bg-red-50 p-3">
                  <label className="block text-xs font-semibold text-red-800" htmlFor={`motivo-recusa-${item.id}`}>
                    Motivo da recusa (vai para quem lançou)
                  </label>
                  <textarea id={`motivo-recusa-${item.id}`} value={motivo}
                    onChange={(e) => setMotivo(e.target.value)} rows={2}
                    className="mt-1 w-full rounded-lg border border-red-200 bg-white p-2 text-sm" />
                  <div className="mt-2 flex gap-2">
                    <button type="button" disabled={decidindoId === item.id}
                      onClick={() => void decidir(item, 'recusar')}
                      className="inline-flex min-h-11 items-center rounded-xl bg-red-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      Confirmar recusa
                    </button>
                    <button type="button" onClick={() => setRecusandoId(null)}
                      className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                      Voltar
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {recentes.length > 0 && (
        <div className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-gray-800">Suas decisões recentes — acompanhamento</h3>
            <div className="flex flex-wrap items-center gap-2">
              {ultimaAtualizacao && (
                <span role="status" className="text-xs text-gray-500">
                  Atualizado às {ultimaAtualizacao.toLocaleTimeString('pt-BR')}
                </span>
              )}
              <button type="button" disabled={atualizando} aria-busy={atualizando}
                onClick={() => void carregar(true)}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 disabled:cursor-wait disabled:opacity-60">
                <span aria-hidden="true" className={atualizando ? 'inline-block animate-spin' : 'inline-block'}>↻</span>
                {atualizando ? 'Atualizando…' : 'Atualizar'}
              </button>
            </div>
          </div>
          <p className="mb-3 max-w-2xl text-sm text-gray-500">
            Depois de aprovar, acompanhe aqui se o motorista aceitou, quantos
            confirmaram e o estado da chamada/frete.
          </p>
          {erroAtualizacao && (
            <p role="alert" className="mb-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{erroAtualizacao}</p>
          )}
          <ul className="space-y-2">
            {recentes.map((item) => {
              const rotulo = ROTULO_STATUS[item.status_efetivo || '']
                || item.status_efetivo || '—';
              const aprovada = item.aprovacao_status === 'aprovada';
              return (
                <li key={`recente-${item.tipo}-${item.cadeia_id || item.id}`}
                  className="rounded-2xl border border-gray-100 bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-800">{item.origem} → {item.destino}</p>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {aprovada ? 'Aprovada' : 'Recusada'}
                        {item.decidida_por_nome ? ` por ${item.decidida_por_nome}` : ''}
                        {dataHora(item.decidida_em) ? ` em ${dataHora(item.decidida_em)}` : ''}
                        {item.cliente_contratante ? ` · Cliente: ${item.cliente_contratante}` : ''}
                        {item.carga_descricao ? ` · ${item.carga_descricao}` : ''}
                      </p>
                      {item.tipo === 'chamada' && aprovada && (
                        <p className="mt-1 text-sm text-gray-700">
                          {item.confirmados ?? 0} de {item.caminhoes_necessarios ?? 1} caminhão(ões) confirmados
                          {` · ${item.aguardando_resposta ?? 0} aguardando resposta`}
                          {` · ${item.recusados ?? 0} recusado(s)`}
                          {item.expires_at && item.status_efetivo === 'aberta'
                            ? ` · válida até ${dataHora(item.expires_at)}` : ''}
                        </p>
                      )}
                      {(item.aceitos || []).map((a, i) => (
                        <p key={i} className="mt-1 text-sm font-medium text-green-800">
                          Aceitou: {a.motorista_nome || 'Motorista'}
                          {a.placa ? ` · ${a.placa}` : ''}
                          {a.frete_status ? ` · ${ROTULO_STATUS[a.frete_status] || a.frete_status}` : ''}
                        </p>
                      ))}
                      {Number(item.total_tentativas) > 1 && (
                        <p className="mt-1 text-xs font-medium text-amber-800">
                          Re-chamada — tentativa {Number(item.tentativa_numero) || item.total_tentativas} de {item.total_tentativas}
                          {item.resultado_anterior ? ` (anterior: ${ROTULO_CURTO[item.resultado_anterior] || item.resultado_anterior})` : ''}
                        </p>
                      )}
                      {Number(item.total_tentativas) > 1
                        && Array.isArray(item.historico_tentativas)
                        && item.historico_tentativas.length > 0 && (
                        <p className="mt-1 text-xs text-gray-500">
                          Histórico das tentativas: {item.historico_tentativas.map((t) =>
                            `tentativa ${t.tentativa_numero} ${ROTULO_CURTO[t.status_efetivo || ''] || t.status_efetivo || '—'} (${t.confirmados}/${t.necessarios}${Number(t.recusadas) > 0 ? `, ${t.recusadas} recusaram` : ''})`).join(' · ')}
                          {item.historico_tentativas.length < Number(item.total_tentativas)
                            ? ' · tentativas anteriores fora da lista recente' : ''}
                        </p>
                      )}
                      {item.insercao_manual && (
                        <p className="mt-1 text-xs font-medium text-amber-800">
                          Inserção manual de motorista
                          {item.insercao_manual.caminho === 'apos_duas_expiradas'
                            ? ' após duas chamadas expiradas sem resposta (sem nova aprovação, com ciência)'
                            : item.insercao_manual.caminho === 'imediato_com_gestor'
                              ? ' aguardando/decidida pelo gestor'
                              : ''}
                          {item.insercao_manual.motivo ? ` · Motivo: ${item.insercao_manual.motivo}` : ''}
                        </p>
                      )}
                      {item.aprovacao_observacao && (
                        <p className="mt-1 text-xs text-gray-500">Sua observação: {item.aprovacao_observacao}</p>
                      )}
                      {!aprovada && item.motivo_recusa && (
                        <p className="mt-1 text-xs text-red-700">Motivo: {item.motivo_recusa}</p>
                      )}
                    </div>
                    <span className={`inline-flex shrink-0 items-center rounded-full px-3 py-1 text-xs font-semibold ${
                      item.status_efetivo === 'aberta' ? 'bg-amber-100 text-amber-800'
                        : aprovada ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-700'}`}>
                      {rotulo}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
};
