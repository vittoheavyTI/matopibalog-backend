import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import portalApi, { mensagemDeErro } from './portalApi';
import { usePortalAuth } from './PortalAuthContext';
import { Carregando, Cartao, DataCurta, Erro, FOCO_CLARO, Vazio } from './PortalUI';
import { ArquivoPreviewModal, type ArquivoPreview } from '../components/ArquivoPreviewModal';

type Documento = {
  id: string;
  origem: 'ENVIADO_POR_MIM' | 'ENVIADO_PELA_TRANSPORTADORA' | 'COMPROVANTE';
  nome: string;
  descricao: string | null;
  enviado_em: string;
  mime_type?: string | null;
  request_id: string;
  pedido_referencia: string | null;
  pedido_titulo: string | null;
};

// Todos os arquivos, de todos os pedidos, em um lugar só.
//
// Existe porque a pessoa procura pelo ARQUIVO ("cadê o canhoto da entrega?") e
// não pelo pedido que o originou — antes era preciso lembrar em qual pedido ele
// estava. A separação por origem continua explícita: quem mandou o quê nunca
// fica ambíguo (§61).

const ROTULO_ORIGEM: Record<Documento['origem'], string> = {
  COMPROVANTE: 'Comprovante de entrega',
  ENVIADO_PELA_TRANSPORTADORA: 'Enviado pela transportadora',
  ENVIADO_POR_MIM: 'Enviado por você',
};

const ORDEM_GRUPOS: Documento['origem'][] = [
  'COMPROVANTE', 'ENVIADO_PELA_TRANSPORTADORA', 'ENVIADO_POR_MIM',
];

export default function PortalDocumentos() {
  const { transportadoraAtiva, transportadoras } = usePortalAuth();
  const relationshipId = transportadoras.length > 1 ? transportadoraAtiva?.relationship_id : undefined;
  // P0-2: geração do contexto — resposta que chega depois da troca (inclusive
  // B→A→B fora de ordem) é descartada, nunca sobrescreve a tela atual.
  const geracao = useRef(0);
  const [itens, setItens] = useState<Documento[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState<string | null>(null);
  const [erroArquivo, setErroArquivo] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArquivoPreview | null>(null);

  const carregar = useCallback(async () => {
    const minhaGeracao = ++geracao.current;
    setCarregando(true);
    setErro(null);
    try {
      const params = relationshipId ? { relationship_id: relationshipId } : undefined;
      const { data } = await portalApi.get('/portal/embarcador/documentos', { params });
      if (geracao.current !== minhaGeracao) return;
      setItens(data.itens || []);
    } catch (e) {
      if (geracao.current !== minhaGeracao) return;
      setErro(mensagemDeErro(e, 'Não foi possível carregar seus documentos agora.'));
    } finally {
      if (geracao.current === minhaGeracao) setCarregando(false);
    }
  }, [relationshipId]);

  // Troca de transportadora: nada do contexto anterior permanece visível —
  // lista, preview e erros são descartados antes de recarregar (P0-2).
  useEffect(() => {
    setItens([]);
    setPreview(null);
    setErroArquivo(null);
    setAbrindo(null);
    void carregar();
  }, [carregar]);

  // A URL assinada continua sendo pedida no clique, e é curta: nunca guardamos
  // link permanente na tela (§39/§105).
  async function abrir(doc: Documento) {
    const minhaGeracao = geracao.current;
    setAbrindo(doc.id);
    setErroArquivo(null);
    try {
      const tipo = doc.origem === 'ENVIADO_POR_MIM' ? 'MEU' : 'COMPARTILHADO';
      const params = relationshipId ? { tipo, relationship_id: relationshipId } : { tipo };
      const { data } = await portalApi.get(`/portal/embarcador/documentos/${doc.id}/url`, { params });
      if (geracao.current !== minhaGeracao) return;
      setPreview({ url: data.url, nome: doc.nome, mime: data.mime_type || doc.mime_type || null });
    } catch (e) {
      if (geracao.current !== minhaGeracao) return;
      setErroArquivo(mensagemDeErro(e, 'Não foi possível abrir o arquivo. Tente novamente.'));
    } finally {
      if (geracao.current === minhaGeracao) setAbrindo(null);
    }
  }

  const grupos = useMemo(() => {
    const mapa = new Map<Documento['origem'], Documento[]>();
    for (const d of itens) {
      if (!mapa.has(d.origem)) mapa.set(d.origem, []);
      mapa.get(d.origem)!.push(d);
    }
    return ORDEM_GRUPOS.filter((g) => mapa.has(g)).map((g) => [g, mapa.get(g)!] as const);
  }, [itens]);

  if (carregando) return <Carregando />;
  if (erro) return <Erro mensagem={erro} aoTentarNovamente={carregar} />;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-[#243128]">Documentos</h1>
        <p className="mt-1 max-w-xl text-sm text-[#5c6a5f]">
          Os arquivos de todos os seus pedidos: comprovantes de entrega, documentos que a
          transportadora disponibilizou e os que você enviou.
        </p>
      </div>

      {erroArquivo && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{erroArquivo}</p>
      )}

      {itens.length === 0 && (
        <Vazio
          titulo="Nenhum documento ainda"
          descricao="Comprovantes de entrega e documentos da transportadora aparecem aqui assim que ficam disponíveis. Você também pode enviar documentos dentro de cada pedido."
        />
      )}

      {grupos.map(([origem, docs]) => (
        <Cartao key={origem} tom={origem === 'COMPROVANTE' ? 'sucesso' : 'neutro'}>
          <h2 className={`text-sm font-semibold ${origem === 'COMPROVANTE' ? 'text-[#175c3a]' : 'text-[#243128]'}`}>
            {ROTULO_ORIGEM[origem]}
          </h2>
          <ul className="mt-2 divide-y divide-[#e3dac4]">
            {docs.map((d) => (
              <li key={d.id} className="py-3 sm:flex sm:items-center sm:justify-between sm:gap-3">
                <div className="min-w-0 sm:flex-1">
                  <p className="text-sm text-[#243128]">{d.nome}</p>
                  <p className="mt-0.5 text-xs text-[#68766a]">
                    {d.pedido_referencia && (
                      <>
                        <Link
                          to={`/portal/embarcador/pedidos/${d.request_id}`}
                          className={`rounded text-[#175c3a] hover:underline ${FOCO_CLARO}`}
                        >
                          {d.pedido_referencia}
                        </Link>
                        {d.pedido_titulo && <> · {d.pedido_titulo}</>}
                        {' · '}
                      </>
                    )}
                    <DataCurta valor={d.enviado_em} />
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => abrir(d)}
                  disabled={abrindo === d.id}
                  className={`mt-2 w-full rounded-lg px-3 py-2 text-center text-xs font-medium sm:mt-0 sm:w-auto sm:py-1.5 ${FOCO_CLARO} ${
                    origem === 'COMPROVANTE'
                      ? 'bg-[#175c3a] text-white hover:bg-[#124a2e]'
                      : 'border border-[#cbbfa3] text-[#334239] hover:bg-[#e9e1cf]'
                  } disabled:opacity-60`}
                >
                  {abrindo === d.id ? 'Abrindo…' : 'Ver'}
                </button>
              </li>
            ))}
          </ul>
        </Cartao>
      ))}

      <ArquivoPreviewModal arquivo={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
