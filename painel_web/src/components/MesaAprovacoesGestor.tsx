import React, { useCallback, useEffect, useState } from 'react';
import api from '../api';

// Fila de aprovação do gestor: lançamentos do Comercial aguardando decisão
// (frete com motorista ou chamada sem motorista/lote). Aprovar libera a
// operação (notifica/chama motorista); recusar exige motivo e avisa quem
// lançou. Só aparece na etapa do gestor (launch.approve).
type Item = {
  tipo: 'frete' | 'chamada';
  id: string;
  origem: string;
  destino: string;
  valor_frete?: number | null;
  toneladas?: number | null;
  peso_total_kg?: number | null;
  valor_por_caminhao?: number | null;
  valor_unitario?: number | null;
  modalidade_valor?: string | null;
  caminhoes_necessarios?: number | null;
  motorista_nome?: string | null;
  created_at?: string;
};

const reais = (v: any) => v === null || v === undefined
  ? null
  : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const MesaAprovacoesGestor: React.FC<{ ativa?: boolean }> = ({ ativa = true }) => {
  const [itens, setItens] = useState<Item[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [recusandoId, setRecusandoId] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [decidindoId, setDecidindoId] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const { data } = await api.get('/fretes/aprovacoes/pendentes');
      setItens(Array.isArray(data?.itens) ? data.itens : []);
      setErro('');
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar os fretes aguardando aprovação.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { if (ativa) void carregar(); }, [carregar, ativa]);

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
      });
      setRecusandoId(null);
      setMotivo('');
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
          const valor = item.tipo === 'frete'
            ? reais(item.valor_frete)
            : reais(item.modalidade_valor === 'valor_por_tonelada' ? item.valor_unitario : item.valor_por_caminhao);
          const peso = item.tipo === 'chamada' && item.peso_total_kg
            ? `${(Number(item.peso_total_kg) / 1000).toLocaleString('pt-BR')} t · ${item.caminhoes_necessarios || 1} caminhão(ões)`
            : item.toneladas ? `${Number(item.toneladas).toLocaleString('pt-BR')} t` : null;
          return (
            <li key={`${item.tipo}-${item.id}`} className="rounded-2xl border border-gray-100 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800">{item.origem} → {item.destino}</p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {item.tipo === 'frete'
                      ? `Motorista: ${item.motorista_nome || 'escolhido no lançamento'}`
                      : 'Sem motorista escolhido: chamada após aprovação'}
                    {peso ? ` · ${peso}` : ''}
                    {valor ? ` · ${valor}${item.tipo === 'chamada' && item.modalidade_valor === 'valor_por_tonelada' ? '/t' : ''}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={decidindoId === item.id}
                    onClick={() => void decidir(item, 'aprovar')}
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
    </section>
  );
};
