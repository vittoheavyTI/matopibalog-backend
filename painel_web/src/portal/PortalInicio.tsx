import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import portalApi, { mensagemDeErro } from './portalApi';
import { usePortalAuth } from './PortalAuthContext';
import { Carregando, Cartao, DataCurta, Erro, FOCO_CLARO, Quantidade, Situacao, Vazio } from './PortalUI';

type Operacao = {
  request_id: string;
  reference_code: string;
  cargo_name: string;
  destination_name: string;
  quantity_unit: string;
  total_quantidade: number;
  status_externo: string;
  status_rotulo: string;
  comprovante_disponivel: boolean;
  proxima_acao: { rotulo: string; tipo: string; request_id: string };
  atualizado_em: string | null;
};

type Resumo = {
  precisam_atencao: Operacao[];
  em_andamento: Operacao[];
  comprovantes_disponiveis: Operacao[];
  contadores: { precisam_atencao: number; em_andamento: number; comprovantes_disponiveis: number; total: number };
};

// Início do portal. Ordenado por URGÊNCIA, não por completude (§79): primeiro o
// que depende do embarcador, depois o que está andando, depois o que ele veio
// buscar (o comprovante). Nada de uma parede de cartões genéricos.

function LinhaOperacao({ op }: { op: Operacao }) {
  const destino = op.proxima_acao.tipo === 'REVISAR'
    ? `/portal/embarcador/pedidos/${op.request_id}?acao=corrigir`
    : `/portal/embarcador/pedidos/${op.request_id}`;

  return (
    <li className="border-b border-[#e3dac4] py-3 last:border-0">
      {/* No celular, texto e ações NÃO disputam a mesma faixa (VIS-04). Antes,
          o grupo selo+botão não cedia largura e o título era espremido até uma
          palavra por linha — "Algodão / em / pluma / . / Armazém / de / Luís".
          Abaixo de `sm` o conteúdo ocupa a linha inteira e as ações descem. */}
      <div className="sm:flex sm:items-center sm:justify-between sm:gap-3">
        <div className="min-w-0 sm:flex-1">
          <Link
            to={destino}
            className={`rounded text-sm font-medium text-[#243128] hover:underline ${FOCO_CLARO}`}
          >
            {op.cargo_name} · {op.destination_name}
          </Link>
          <p className="mt-0.5 text-xs text-[#68766a]">
            {op.reference_code} · <Quantidade valor={op.total_quantidade} unidade={op.quantity_unit} />
            {op.atualizado_em && <> · atualizado em <DataCurta valor={op.atualizado_em} /></>}
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-0 sm:shrink-0">
          <Situacao codigo={op.status_externo} rotulo={op.status_rotulo} />
          {op.proxima_acao.tipo !== 'NENHUMA' && (
            <Link
              to={destino}
              className={`w-full rounded-lg bg-[#175c3a] px-3 py-2 text-center text-xs font-medium text-white hover:bg-[#124a2e] sm:w-auto sm:py-1.5 ${FOCO_CLARO}`}
            >
              {op.proxima_acao.rotulo}
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}

export default function PortalInicio() {
  const { transportadoraAtiva, transportadoras } = usePortalAuth();
  const [dados, setDados] = useState<Resumo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const params = transportadoras.length > 1 && transportadoraAtiva
        ? { relationship_id: transportadoraAtiva.relationship_id } : undefined;
      const { data } = await portalApi.get('/portal/embarcador/inicio', { params });
      setDados(data);
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível carregar seus dados agora.'));
    } finally {
      setCarregando(false);
    }
  }, [transportadoraAtiva, transportadoras.length]);

  useEffect(() => { void carregar(); }, [carregar]);

  if (carregando) return <Carregando />;
  if (erro) return <Erro mensagem={erro} aoTentarNovamente={carregar} />;
  if (!dados) return null;

  const semNada = dados.contadores.total === 0;
  // Entrega parcial vive dentro de "Em andamento" (§18) — parte da carga ainda
  // está a caminho. Quando há uma, o bloco inteiro ganha tom de atenção, para
  // não passar como acompanhamento rotineiro.
  const temEntregaParcial = dados.em_andamento.some((o) => o.status_externo === 'PARCIALMENTE_ENTREGUE');

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-[#243128]">Início</h1>
        <Link
          to="/portal/embarcador/pedidos/novo"
          className={`rounded-lg bg-[#175c3a] px-4 py-2 text-sm font-medium text-white hover:bg-[#124a2e] ${FOCO_CLARO}`}
        >
          Pedir um transporte
        </Link>
      </div>


      {!semNada && (
        <nav aria-label="Resumo dos seus pedidos" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { rotulo: 'Precisam de atenção', valor: dados.contadores.precisam_atencao, href: '#portal-atencao', destaque: true },
            { rotulo: 'Em andamento', valor: dados.contadores.em_andamento, href: '#portal-andamento', destaque: false },
            { rotulo: 'Comprovantes', valor: dados.contadores.comprovantes_disponiveis, href: '#portal-comprovantes', destaque: false },
            { rotulo: 'Total de pedidos', valor: dados.contadores.total, href: '/portal/embarcador/pedidos', destaque: false },
          ].map((c) => {
            const conteudo = (<>
              <span className="block text-2xl font-bold tabular-nums text-[#243128]">{c.valor}</span>
              <span className="mt-1 block text-xs font-medium text-[#68766a]">{c.rotulo}</span>
            </>);
            const classe = `rounded-2xl border p-4 ${c.destaque && c.valor > 0 ? 'border-amber-200 bg-amber-50' : 'border-[#e3dac4] bg-[#fffcf4]'}`;
            // Contador zerado: a seção de destino nem renderiza; card sem link morto.
            return c.valor > 0 ? (
              <a key={c.rotulo} href={c.href} className={`${classe} ${FOCO_CLARO}`}>{conteudo}</a>
            ) : (
              <div key={c.rotulo} className={classe}>{conteudo}</div>
            );
          })}
        </nav>
      )}

      {semNada && (
        <Vazio
          titulo="Você ainda não pediu nenhum transporte"
          descricao="Quando precisar mover uma carga, descreva o que é, de onde sai e para onde vai. A transportadora recebe o pedido e responde por aqui."
          acao={(
            <Link
              to="/portal/embarcador/pedidos/novo"
              className={`inline-block rounded-lg bg-[#175c3a] px-4 py-2 text-sm font-medium text-white hover:bg-[#124a2e] ${FOCO_CLARO}`}
            >
              Pedir um transporte
            </Link>
          )}
        />
      )}

      {dados.precisam_atencao.length > 0 && (
        <><span id="portal-atencao" /><Cartao tom="atencao">
          <h2 className="text-sm font-semibold text-amber-900">Precisa da sua atenção</h2>
          <p className="mt-1 text-xs text-amber-800">
            A transportadora pediu ajustes nestes pedidos. Depois de corrigir, eles voltam para análise.
          </p>
          <ul className="mt-2">
            {dados.precisam_atencao.map((op) => <LinhaOperacao key={op.request_id} op={op} />)}
          </ul>
        </Cartao></>
      )}

      {dados.comprovantes_disponiveis.length > 0 && (
        <><span id="portal-comprovantes" /><Cartao tom="sucesso">
          <h2 className="text-sm font-semibold text-[#175c3a]">Comprovantes disponíveis</h2>
          <ul className="mt-2">
            {dados.comprovantes_disponiveis.map((op) => <LinhaOperacao key={op.request_id} op={op} />)}
          </ul>
        </Cartao></>
      )}

      {dados.em_andamento.length > 0 && (
        <><span id="portal-andamento" /><Cartao tom={temEntregaParcial ? 'atencao' : 'neutro'}>
          <h2 className={`text-sm font-semibold ${temEntregaParcial ? 'text-amber-900' : 'text-[#243128]'}`}>
            Em andamento
          </h2>
          {temEntregaParcial && (
            <p className="mt-1 text-xs text-amber-800">
              Um transporte teve entrega parcial: parte da carga ainda está a caminho.
            </p>
          )}
          <ul className="mt-2">
            {dados.em_andamento.map((op) => <LinhaOperacao key={op.request_id} op={op} />)}
          </ul>
        </Cartao></>
      )}

      {!semNada && dados.precisam_atencao.length === 0 && dados.em_andamento.length === 0
        && dados.comprovantes_disponiveis.length === 0 && (
        <Cartao>
          <p className="text-sm text-[#5c6a5f]">No momento, nenhuma ação é necessária.</p>
        </Cartao>
      )}
    </div>
  );
}
