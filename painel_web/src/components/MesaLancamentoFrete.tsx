import React, { useEffect, useState } from 'react';
import api from '../api';

// Lançamento do frete DENTRO da Mesa (etapa Comercial): antes o botão
// "Lançar frete para aprovação" navegava para Relatórios/Gerenciamento e
// abria o modal lá — o Comercial perdia a estimativa e o contexto da Mesa.
// Aqui o formulário é inline, pré-preenchido pela estimativa de rota, e
// cria pelo mesmo POST /fretes do Gerenciamento (idempotente por
// client_request_id). Aprovação real do gestor segue pendente de decisão:
// o frete nasce ativo, como hoje, e a tela diz isso sem prometer fila.
type Motorista = { id: string; nome: string };

const novoRequestId = () =>
  (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID()
    : `mesa-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export const MesaLancamentoFrete: React.FC<{ estimativa: any }> = ({ estimativa }) => {
  const [aberto, setAberto] = useState(false);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const [motoristaId, setMotoristaId] = useState('');
  const [origem, setOrigem] = useState('');
  const [destino, setDestino] = useState('');
  const [modalidade, setModalidade] = useState<'valor_fixo' | 'por_tonelada'>('valor_fixo');
  const [valorFrete, setValorFrete] = useState('');
  const [toneladas, setToneladas] = useState('');
  const [valorTonelada, setValorTonelada] = useState('');
  const [data, setData] = useState(() => new Date().toISOString().slice(0, 10));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');
  const [ok, setOk] = useState('');

  useEffect(() => {
    if (estimativa?.ok) {
      if (estimativa.origin) setOrigem(estimativa.origin);
      if (estimativa.destination) setDestino(estimativa.destination);
    }
  }, [estimativa]);

  const abrir = async () => {
    setAberto(true);
    setErro(''); setOk('');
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

  const salvar = async () => {
    setErro(''); setOk('');
    if (!motoristaId) { setErro('Selecione um motorista.'); return; }
    if (!origem.trim() || !destino.trim()) { setErro('Informe origem e destino.'); return; }
    const payload: any = {
      motorista_id: motoristaId,
      origem: origem.trim(),
      destino: destino.trim(),
      modalidade_calculo: modalidade,
      quem_recebeu: 'proprietario',
      data,
      client_request_id: novoRequestId(),
      ...(estimativa?.ok ? { rota_estimativa: estimativa } : {}),
    };
    if (modalidade === 'por_tonelada') {
      if (!(Number(toneladas) > 0) || !(Number(valorTonelada) > 0)) {
        setErro('Informe toneladas e valor por tonelada maiores que zero.'); return;
      }
      payload.toneladas = Number(toneladas);
      payload.valor_tonelada = Number(valorTonelada);
    } else {
      if (!(Number(valorFrete) > 0)) { setErro('Informe um valor de frete válido.'); return; }
      payload.valor_frete = Number(valorFrete);
    }
    setSalvando(true);
    try {
      await api.post('/fretes', payload);
      setOk('Frete lançado a partir da Mesa. Ele já aparece no Gerenciamento de Fretes e na Torre.');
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
            Pré-preenchido pela estimativa. Hoje o frete nasce ativo e já entra na
            operação; a aprovação prévia do gestor ainda não está ativa.
          </p>
          {erro && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{erro}</p>}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-gray-600">Motorista
              <select aria-label="Motorista" value={motoristaId} onChange={(e) => setMotoristaId(e.target.value)} className={campo}>
                <option value="">Selecione…</option>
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
            <label className="text-xs font-semibold text-gray-600">Forma de cálculo
              <select aria-label="Forma de cálculo" value={modalidade}
                onChange={(e) => setModalidade(e.target.value as 'valor_fixo' | 'por_tonelada')} className={campo}>
                <option value="valor_fixo">Valor fixo</option>
                <option value="por_tonelada">Valor por tonelada</option>
              </select>
            </label>
            {modalidade === 'valor_fixo' ? (
              <label className="text-xs font-semibold text-gray-600">Valor do frete (R$)
                <input aria-label="Valor do frete" inputMode="decimal" value={valorFrete}
                  onChange={(e) => setValorFrete(e.target.value)} className={campo} />
              </label>
            ) : (
              <>
                <label className="text-xs font-semibold text-gray-600">Peso total (toneladas)
                  <input aria-label="Peso total" inputMode="decimal" value={toneladas}
                    onChange={(e) => setToneladas(e.target.value)} className={campo} />
                </label>
                <label className="text-xs font-semibold text-gray-600">Valor por tonelada (R$)
                  <input aria-label="Valor por tonelada" inputMode="decimal" value={valorTonelada}
                    onChange={(e) => setValorTonelada(e.target.value)} className={campo} />
                </label>
              </>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={salvando} onClick={() => void salvar()}
              className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
              {salvando ? 'Lançando…' : 'Confirmar lançamento'}
            </button>
            <button type="button" onClick={() => setAberto(false)}
              className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700">
              Cancelar
            </button>
          </div>
        </section>
      )}
    </div>
  );
};
