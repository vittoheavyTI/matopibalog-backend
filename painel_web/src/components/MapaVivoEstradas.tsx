import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Gauge, Info, MapPin, RefreshCw } from 'lucide-react';
import api from '../api';
import {
  ehAusenciaMapaVivo,
  formatarDistanciaEstrada,
  formatarTempoEstrada,
  formatarVelocidadeEstrada,
  normalizarMapaVivoEstradas,
  ROTULO_SEVERIDADE,
  type CondicaoEstrada,
  type MapaVivoEstradas as MapaVivo,
} from '../utils/mapaVivoEstradas';

// Mapa vivo das estradas na Mesa/criação de frete: rotas alternativas com
// distância, tempo, velocidade média e condições/alertas do trajeto
// (asfalto, terra, buraco, ponte, atoleiro, fiscalização, parada, dormida).
// Consome GET /estradas/rotas. Enquanto o backend não tiver esse endpoint
// (404/405/501) ou não houver dado, mostra estado vazio honesto — nunca
// inventa condição de estrada nem apresenta desconhecido como "livre".
// A rota escolhida é referência visual do operador; não altera valor nem
// é gravada no frete (não existe campo para isso ainda).

type Estado = 'ocioso' | 'carregando' | 'ok' | 'vazio' | 'ausente' | 'erro';

const COR_SEVERIDADE: Record<string, string> = {
  critica: 'border-red-200 bg-red-50 text-red-800',
  alta: 'border-amber-300 bg-amber-50 text-amber-900',
  media: 'border-amber-200 bg-amber-50 text-amber-800',
  baixa: 'border-[#ddd6c6] bg-[#faf7ee] text-gray-700',
  nenhuma: 'border-[#ddd6c6] bg-white text-gray-700',
};

const ChipCondicao: React.FC<{ condicao: CondicaoEstrada }> = ({ condicao }) => (
  <li
    className={`rounded-lg border px-2 py-1 text-xs ${COR_SEVERIDADE[condicao.severidade ?? 'nenhuma']}`}
  >
    <span className="font-semibold">{condicao.rotulo}</span>
    {condicao.trecho && <span> · {condicao.trecho}</span>}
    {condicao.descricao && condicao.descricao !== condicao.rotulo && (
      <span> — {condicao.descricao}</span>
    )}
    {condicao.severidade && (
      <span className="font-semibold"> ({ROTULO_SEVERIDADE[condicao.severidade]})</span>
    )}
  </li>
);

export const MapaVivoEstradas: React.FC<{
  origem: string;
  destino: string;
  origemLatitude?: number | null;
  origemLongitude?: number | null;
  /** Consulta sozinho quando origem/destino mudam (ex.: após estimar a rota). */
  auto?: boolean;
}> = ({ origem, destino, origemLatitude, origemLongitude, auto = false }) => {
  const [estado, setEstado] = useState<Estado>('ocioso');
  const [mapa, setMapa] = useState<MapaVivo | null>(null);
  const [rotaSelecionada, setRotaSelecionada] = useState<string | null>(null);
  const [consultadoPara, setConsultadoPara] = useState('');
  const requisicaoRef = useRef(0);

  const origemLimpa = origem.trim();
  const destinoLimpo = destino.trim();
  const parAtual = `${origemLimpa}→${destinoLimpo}`;
  const podeConsultar = Boolean(origemLimpa && destinoLimpo);
  const desatualizado = estado !== 'ocioso' && consultadoPara !== '' && consultadoPara !== parAtual;

  const consultar = useCallback(async () => {
    if (!origemLimpa || !destinoLimpo) return;
    const requisicao = ++requisicaoRef.current;
    setEstado('carregando');
    try {
      const params: Record<string, string | number> = { origem: origemLimpa, destino: destinoLimpo };
      if (typeof origemLatitude === 'number' && Number.isFinite(origemLatitude)) {
        params.origem_latitude = origemLatitude;
      }
      if (typeof origemLongitude === 'number' && Number.isFinite(origemLongitude)) {
        params.origem_longitude = origemLongitude;
      }
      const resposta = await api.get('/estradas/rotas', { params });
      if (requisicao !== requisicaoRef.current) return;
      const normalizado = normalizarMapaVivoEstradas(resposta?.data);
      setConsultadoPara(parAtual);
      setMapa(normalizado);
      setRotaSelecionada(normalizado?.rotas[0]?.id ?? null);
      setEstado(normalizado ? 'ok' : 'vazio');
    } catch (erro) {
      if (requisicao !== requisicaoRef.current) return;
      setConsultadoPara(parAtual);
      setMapa(null);
      setRotaSelecionada(null);
      setEstado(ehAusenciaMapaVivo(erro) ? 'ausente' : 'erro');
    }
  }, [origemLimpa, destinoLimpo, origemLatitude, origemLongitude, parAtual]);

  useEffect(() => {
    if (auto && podeConsultar && consultadoPara !== parAtual) void consultar();
  }, [auto, podeConsultar, consultadoPara, parAtual, consultar]);

  return (
    <section
      aria-label="Mapa vivo das estradas"
      className="mt-3 rounded-2xl border border-[#ddd6c6] bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-bold text-gray-800">
            <MapPin size={18} className="text-green-700" aria-hidden="true" />
            Mapa vivo das estradas
          </h3>
          <p className="mt-1 text-sm text-gray-500">
            Rotas alternativas com distância, tempo, velocidade média e condições
            do trajeto: asfalto, terra, buraco, ponte, atoleiro, fiscalização,
            parada e dormida.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void consultar()}
          disabled={!podeConsultar || estado === 'carregando'}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-700 bg-white px-3 py-2 text-sm font-semibold text-green-800 hover:bg-[#eef3ec] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={15} aria-hidden="true" />
          {estado === 'carregando' ? 'Consultando…' : 'Consultar condições das estradas'}
        </button>
      </div>

      <div aria-live="polite">
        {!podeConsultar && (
          <p className="mt-3 flex items-start gap-1 text-sm text-gray-500">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            Informe origem e destino para consultar as condições das estradas.
          </p>
        )}

        {podeConsultar && estado === 'ocioso' && (
          <p className="mt-3 text-sm text-gray-500">
            Consulte para ver as rotas alternativas de {origemLimpa} → {destinoLimpo}.
          </p>
        )}

        {desatualizado && estado !== 'carregando' && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            Origem/destino mudaram desde a última consulta. Consulte de novo para
            não decidir com condição de outro trajeto.
          </p>
        )}

        {estado === 'ausente' && !desatualizado && (
          <p className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">
            O mapa vivo das estradas ainda não está disponível neste sistema
            (a consulta de condições ainda não foi liberada). Isso não quer
            dizer que a estrada esteja livre: confira as condições do trajeto
            por fora antes de fechar o frete.
          </p>
        )}

        {estado === 'vazio' && !desatualizado && (
          <p className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">
            Nenhuma rota ou condição foi retornada para {origemLimpa} → {destinoLimpo}.
            Sem dado não é estrada livre: confira o trajeto por fora antes de fechar.
          </p>
        )}

        {estado === 'erro' && !desatualizado && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            Não foi possível consultar as condições das estradas agora. Tente de
            novo em instantes; o lançamento do frete não depende desta consulta.
          </p>
        )}

        {estado === 'ok' && mapa && !desatualizado && (
          <div className="mt-3 space-y-3">
            {mapa.alertasGerais.length > 0 && (
              <div>
                <p className="flex items-center gap-1 text-sm font-semibold text-amber-800">
                  <AlertTriangle size={15} aria-hidden="true" /> Alertas do trajeto
                </p>
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {mapa.alertasGerais.map((alerta, i) => (
                    <ChipCondicao key={`${alerta.tipo}-${i}`} condicao={alerta} />
                  ))}
                </ul>
              </div>
            )}

            {mapa.rotas.length > 0 && (
              <div role="radiogroup" aria-label="Rotas alternativas" className="grid gap-3">
                {mapa.rotas.map((rota) => {
                  const selecionada = rotaSelecionada === rota.id;
                  return (
                    <article
                      key={rota.id}
                      className={`rounded-xl border p-3 ${selecionada ? 'border-green-700 bg-[#eef3ec]' : 'border-gray-200 bg-white'}`}
                    >
                      <label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
                        <input
                          type="radio"
                          name="rota-mapa-vivo"
                          className="h-5 w-5 accent-green-700"
                          checked={selecionada}
                          onChange={() => setRotaSelecionada(rota.id)}
                          aria-label={`Selecionar ${rota.nome}`}
                        />
                        <span className="text-sm font-bold text-gray-800">{rota.nome}</span>
                        {selecionada && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-green-800">
                            <CheckCircle2 size={13} aria-hidden="true" /> referência do operador
                          </span>
                        )}
                      </label>
                      <dl className="mt-1 grid grid-cols-3 gap-2 text-sm">
                        <div>
                          <dt className="text-xs text-gray-400">Distância</dt>
                          <dd className="font-semibold text-gray-800">{formatarDistanciaEstrada(rota.distanciaKm)}</dd>
                        </div>
                        <div>
                          <dt className="flex items-center gap-1 text-xs text-gray-400">
                            <Clock size={12} aria-hidden="true" /> Tempo
                          </dt>
                          <dd className="font-semibold text-gray-800">{formatarTempoEstrada(rota.tempoMin)}</dd>
                        </div>
                        <div>
                          <dt className="flex items-center gap-1 text-xs text-gray-400">
                            <Gauge size={12} aria-hidden="true" /> Velocidade média
                          </dt>
                          <dd className="font-semibold text-gray-800">
                            {formatarVelocidadeEstrada(rota.velocidadeMediaKmh)}
                            {rota.velocidadeCalculada && rota.velocidadeMediaKmh !== null && (
                              <span className="ml-1 text-xs font-normal text-gray-500">(calculada)</span>
                            )}
                          </dd>
                        </div>
                      </dl>
                      {rota.condicoes.length > 0 ? (
                        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Condições de ${rota.nome}`}>
                          {rota.condicoes.map((condicao, i) => (
                            <ChipCondicao key={`${condicao.tipo}-${i}`} condicao={condicao} />
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-2 text-xs text-gray-500">
                          Sem condições detalhadas para esta rota (não é confirmação de estrada livre).
                        </p>
                      )}
                      {rota.alertas.length > 0 && (
                        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Alertas de ${rota.nome}`}>
                          {rota.alertas.map((alerta, i) => (
                            <ChipCondicao key={`${alerta.tipo}-${i}`} condicao={alerta} />
                          ))}
                        </ul>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            <p className="text-xs text-gray-500">
              {mapa.fonte && <>Fonte: {mapa.fonte}. </>}
              {mapa.atualizadoEm && <>Atualizado em {mapa.atualizadoEm}. </>}
              A rota selecionada é só referência visual: não altera o valor do
              frete nem fica gravada nele.
            </p>
          </div>
        )}
      </div>
    </section>
  );
};
