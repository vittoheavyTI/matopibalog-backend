import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import portalApi, { mensagemDeErro } from './portalApi';
import { usePortalAuth } from './PortalAuthContext';
import { BOTAO_PRIMARIO, BOTAO_SECUNDARIO, Cartao, FOCO_CLARO, Quantidade } from './PortalUI';
import { CampoLocalAutocomplete, type LocalSugerido } from '../components/CampoLocalAutocomplete';
import { MapaClicavel, type PontoMapaClicavel } from '../components/MapaClicavel';

// Data 'aaaa-mm-dd' é dia civil: parsear como local para não exibir o dia anterior em UTC-3.
const formatarDataLocal = (iso: string) => {
  const [ano, mes, dia] = iso.split('-').map(Number);
  return new Date(ano, (mes || 1) - 1, dia || 1).toLocaleDateString('pt-BR');
};

type Origem = { nome: string; quantidade: string; latitude?: number | null; longitude?: number | null };

// Pedido de transporte. O teste de produto (§142) é: o embarcador está
// DECLARANDO uma necessidade ou preenchendo o modelo de dados da transportadora?
//
// Por isso a tela pergunta, em linguagem de quem tem carga para mover: o que
// você precisa transportar, de onde sai, para onde vai, e quando. Não existe
// aqui nenhum campo de Campanha, viagem planejada, veículo, unidade operacional
// ou status — isso é trabalho da transportadora e ela já sabe fazer.
//
// Duas etapas: preencher e conferir. A conferência existe porque enviar é um
// compromisso — não porque o formulário é grande.

export default function PortalNovaSolicitacao() {
  const { transportadoraAtiva, transportadoras } = usePortalAuth();
  const navigate = useNavigate();

  const [etapa, setEtapa] = useState<'dados' | 'conferir'>('dados');
  const [cargo, setCargo] = useState('');
  const [destino, setDestino] = useState('');
  const [destinoCoords, setDestinoCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [unidade, setUnidade] = useState<'ton' | 'kg'>('ton');
  const [origens, setOrigens] = useState<Origem[]>([{ nome: '', quantidade: '' }]);
  const [inicio, setInicio] = useState('');
  const [fim, setFim] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // Gerado UMA vez e reaproveitado em todas as tentativas (§30). Se o envio for
  // repetido por falha de rede, o backend reconhece o mesmo pedido lógico em vez
  // de criar uma segunda solicitação.
  const clientRequestId = useRef(
    `portal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  );

  const pontosMapa: PontoMapaClicavel[] = useMemo(() => [
    ...origens.filter((o) => o.latitude != null && o.longitude != null)
      .map((o) => ({ latitude: o.latitude as number, longitude: o.longitude as number, rotulo: `Coleta: ${o.nome}`, cor: '#175c3a' })),
    ...(destinoCoords ? [{ ...destinoCoords, rotulo: `Destino: ${destino}`, cor: '#9a6206' }] : []),
  ], [origens, destino, destinoCoords]);

  const mapaLocais = (
    <Cartao>
      <h2 className="text-sm font-semibold text-[#243128]">Mapa dos locais</h2>
      <p className="mt-1 text-xs text-[#5c6a5f]">
        {pontosMapa.length
          ? 'Pinos dos locais escolhidos na busca. Confira se estão no lugar certo.'
          : 'Digite origem, coleta ou destino e escolha uma sugestão da busca para ver o pino aqui no mapa. Você também pode escrever o local livremente.'}
      </p>
      <MapaClicavel pontos={pontosMapa} instrucaoClique="Mapa OpenStreetMap dos locais de coleta e destino" />
      <p className="mt-1 text-[11px] text-[#68766a]">© OpenStreetMap contributors (ODbL) · busca de locais Photon</p>
    </Cartao>
  );

  const total = useMemo(
    () => origens.reduce((s, o) => s + (Number(String(o.quantidade).replace(',', '.')) || 0), 0),
    [origens],
  );

  function atualizarOrigem(indice: number, campo: keyof Origem, valor: string) {
    setOrigens((atual) => atual.map((o, i) => (i === indice ? { ...o, [campo]: valor, ...(campo === 'nome' ? { latitude: null, longitude: null } : {}) } : o)));
  }
  const buscarLocaisPortal = async (q: string): Promise<LocalSugerido[]> => {
    const { data } = await portalApi.get('/portal/embarcador/locais', { params: { q } });
    return Array.isArray(data?.locais) ? data.locais : [];
  };

  function validar(): string | null {
    if (!cargo.trim()) return 'Informe o que será transportado.';
    if (!destino.trim()) return 'Informe para onde a carga vai.';
    const preenchidas = origens.filter((o) => o.nome.trim());
    if (!preenchidas.length) return 'Informe ao menos um local de coleta.';
    for (const o of preenchidas) {
      const q = Number(String(o.quantidade).replace(',', '.'));
      if (!Number.isFinite(q) || q <= 0) return `Informe a quantidade de "${o.nome.trim()}".`;
    }
    const nomes = preenchidas.map((o) => o.nome.trim().toLowerCase());
    if (new Set(nomes).size !== nomes.length) return 'Há locais de coleta repetidos.';
    if (inicio && fim && new Date(fim) < new Date(inicio)) return 'A data final não pode ser anterior à inicial.';
    return null;
  }

  function irParaConferencia(e: FormEvent) {
    e.preventDefault();
    const problema = validar();
    if (problema) { setErro(problema); return; }
    setErro(null);
    setEtapa('conferir');
  }

  async function enviar() {
    setErro(null);
    setEnviando(true);
    try {
      const { data } = await portalApi.post('/portal/embarcador/solicitacoes', {
        relationship_id: transportadoraAtiva?.relationship_id,
        cargo_name: cargo.trim(),
        destination_name: destino.trim(),
        destination_latitude: destinoCoords?.latitude ?? null,
        destination_longitude: destinoCoords?.longitude ?? null,
        quantity_unit: unidade,
        origins: origens
          .filter((o) => o.nome.trim())
          .map((o) => ({ nome: o.nome.trim(), quantidade: Number(String(o.quantidade).replace(',', '.')), latitude: o.latitude ?? null, longitude: o.longitude ?? null })),
        window_start: inicio || null,
        window_end: fim || null,
        notes: observacoes.trim() || null,
        client_request_id: clientRequestId.current,
      });
      navigate(`/portal/embarcador/pedidos/${data.id}?enviada=1`, { replace: true });
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível enviar seu pedido.'));
      setEtapa('dados');
    } finally {
      setEnviando(false);
    }
  }

  const campo = 'mt-1 w-full rounded-lg border border-[#cbbfa3] px-3 py-2 text-sm focus:border-[#71806f] focus:outline-none focus:ring-1 focus:ring-[#9a6206]';

  if (etapa === 'conferir') {
    return (
      <div className="space-y-5">
        <h1 className="text-lg font-semibold text-[#243128]">Confira antes de enviar</h1>
        <Cartao>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs uppercase tracking-wide text-[#68766a]">O que será transportado</dt>
              <dd className="text-[#243128]">{cargo}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-[#68766a]">Destino</dt>
              <dd className="text-[#243128]">{destino}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-[#68766a]">Locais de coleta</dt>
              <dd className="text-[#243128]">
                <ul className="mt-1 space-y-1">
                  {origens.filter((o) => o.nome.trim()).map((o) => (
                    <li key={o.nome} className="flex justify-between gap-4">
                      <span>{o.nome}</span>
                      <Quantidade valor={Number(String(o.quantidade).replace(',', '.'))} unidade={unidade} />
                    </li>
                  ))}
                </ul>
                <p className="mt-2 border-t border-[#e3dac4] pt-2 text-sm font-medium">
                  Total: <Quantidade valor={total} unidade={unidade} />
                </p>
              </dd>
            </div>
            {(inicio || fim) && (
              <div>
                <dt className="text-xs uppercase tracking-wide text-[#68766a]">Período desejado</dt>
                <dd className="text-[#243128]">
                  {inicio ? formatarDataLocal(inicio) : 'a combinar'}
                  {' até '}
                  {fim ? formatarDataLocal(fim) : 'a combinar'}
                </dd>
              </div>
            )}
            {observacoes.trim() && (
              <div>
                <dt className="text-xs uppercase tracking-wide text-[#68766a]">Observações</dt>
                <dd className="whitespace-pre-line text-[#243128]">{observacoes}</dd>
              </div>
            )}
            {transportadoras.length > 1 && transportadoraAtiva && (
              <div>
                <dt className="text-xs uppercase tracking-wide text-[#68766a]">Transportadora</dt>
                <dd className="text-[#243128]">{transportadoraAtiva.nome}</dd>
              </div>
            )}
          </dl>
        </Cartao>

        {mapaLocais}

        {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{erro}</p>}

        <div className="flex flex-wrap gap-3">
          <button
            type="button" onClick={() => setEtapa('dados')} disabled={enviando}
            className={BOTAO_SECUNDARIO}
          >
            Voltar e ajustar
          </button>
          <button
            type="button" onClick={enviar} disabled={enviando}
            className={BOTAO_PRIMARIO}
          >
            {enviando ? 'Enviando…' : 'Enviar pedido'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={irParaConferencia} className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-[#243128]">Pedir um transporte</h1>
        <p className="mt-1 text-sm text-[#5c6a5f]">
          Descreva o que você precisa mover. A transportadora cuida do resto.
        </p>
      </div>

      <Cartao>
        <div className="space-y-4">
          <div>
            <label htmlFor="cargo" className="block text-sm font-medium text-[#334239]">O que será transportado?</label>
            <input id="cargo" className={campo} value={cargo} onChange={(e) => setCargo(e.target.value)}
              placeholder="Ex.: Soja em grãos" required />
          </div>
          <CampoLocalAutocomplete id="destino" rotulo="Para onde vai?" valor={destino} placeholder="Ex.: Porto de Itaqui"
            inputCls={campo} labelCls="block text-sm font-medium text-[#334239]" buscar={buscarLocaisPortal}
            ajuda="Busca ligada ao mapa OpenStreetMap: escolha uma sugestão para ver o pino abaixo, ou escreva livremente."
            aoDigitar={(t) => { setDestino(t); setDestinoCoords(null); }}
            aoEscolher={(l) => { setDestino(l.rotulo); setDestinoCoords({ latitude: l.latitude, longitude: l.longitude }); }} />
        </div>
      </Cartao>

      <Cartao>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#243128]">De onde sai?</h2>
          {/* A unidade é da SOLICITAÇÃO inteira, não de cada local. Misturar kg e
              toneladas produziria um total sem significado. */}
          <label className="flex items-center gap-2 text-xs text-[#5c6a5f]">
            Unidade
            <select
              className="rounded-lg border border-[#cbbfa3] px-2 py-1 text-sm"
              value={unidade} onChange={(e) => setUnidade(e.target.value as 'ton' | 'kg')}
              aria-label="Unidade das quantidades"
            >
              <option value="ton">toneladas</option>
              <option value="kg">quilos</option>
            </select>
          </label>
        </div>

        <div className="mt-3 space-y-3">
          {origens.map((o, i) => (
            <div key={i} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[12rem] flex-1">
                <CampoLocalAutocomplete id={`origem-${i}`} rotulo={`Local de coleta ${i + 1}`} valor={o.nome}
                  placeholder="Ex.: Fazenda Boa Vista" inputCls={campo} labelCls="block text-xs text-[#5c6a5f]"
                  buscar={buscarLocaisPortal} ajuda="Busca ligada ao mapa OpenStreetMap: escolha uma sugestão para ver o pino abaixo, ou escreva livremente."
                  aoDigitar={(t) => atualizarOrigem(i, 'nome', t)}
                  aoEscolher={(l) => setOrigens((atual) => atual.map((x, idx) => idx === i ? { ...x, nome: l.rotulo, latitude: l.latitude, longitude: l.longitude } : x))} />
              </div>
              <div className="w-32">
                <label htmlFor={`qtd-${i}`} className="block text-xs text-[#5c6a5f]">Quantidade</label>
                <input
                  id={`qtd-${i}`} className={campo} value={o.quantidade} inputMode="decimal"
                  onChange={(e) => atualizarOrigem(i, 'quantidade', e.target.value)} placeholder="0"
                />
              </div>
              {origens.length > 1 && (
                <button
                  type="button"
                  onClick={() => setOrigens((atual) => atual.filter((_, idx) => idx !== i))}
                  className={`rounded-lg border border-[#cbbfa3] px-3 py-2 text-xs text-[#5c6a5f] hover:bg-[#e9e1cf] ${FOCO_CLARO}`}
                  aria-label={`Remover local de coleta ${i + 1}`}
                >
                  Remover
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setOrigens((atual) => [...atual, { nome: '', quantidade: '' }])}
            className={`rounded-lg border border-[#175c3a] px-3 py-1.5 text-xs font-medium text-[#175c3a] hover:bg-[#e4ead9] ${FOCO_CLARO}`}
          >
            Adicionar outro local
          </button>
          {/* Total DERIVADO, nunca digitado. */}
          <p className="text-sm text-[#334239]">Total: <Quantidade valor={total} unidade={unidade} /></p>
        </div>
      </Cartao>

      {mapaLocais}

      <Cartao>
        <h2 className="text-sm font-semibold text-[#243128]">Quando você precisa? <span className="font-normal text-[#68766a]">(opcional)</span></h2>
        <div className="mt-3 flex flex-wrap gap-3">
          <div>
            <label htmlFor="inicio" className="block text-xs text-[#5c6a5f]">A partir de</label>
            <input id="inicio" type="date" className={campo} value={inicio} onChange={(e) => setInicio(e.target.value)} />
          </div>
          <div>
            <label htmlFor="fim" className="block text-xs text-[#5c6a5f]">Até</label>
            <input id="fim" type="date" className={campo} value={fim} onChange={(e) => setFim(e.target.value)} />
          </div>
        </div>
        <div className="mt-4">
          <label htmlFor="obs" className="block text-sm font-medium text-[#334239]">
            Algo que a transportadora precisa saber? <span className="font-normal text-[#68766a]">(opcional)</span>
          </label>
          <textarea
            id="obs" rows={3} className={campo} value={observacoes}
            onChange={(e) => setObservacoes(e.target.value)}
            placeholder="Ex.: portaria fecha às 17h"
          />
        </div>
      </Cartao>

      {erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{erro}</p>}

      <div className="flex flex-wrap gap-3">
        <Link
          to="/portal/embarcador/pedidos"
          className={BOTAO_SECUNDARIO}
        >
          Cancelar
        </Link>
        <button type="submit" className={BOTAO_PRIMARIO}>
          Conferir pedido
        </button>
      </div>
    </form>
  );
}
