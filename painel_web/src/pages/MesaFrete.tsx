import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Handshake, Route as RouteIcon, ClipboardCheck, Truck,
  ShieldCheck, TowerControl, Landmark, FileText, TrendingUp, Receipt, History,
} from 'lucide-react';
import { RotaInteligente } from './RotaInteligente';
import { usePermissions } from '../hooks/usePermissions';
import { MesaFreteGerencial } from '../components/MesaFreteGerencial';
import { MesaAprovacoesGestor } from '../components/MesaAprovacoesGestor';
import { ChamadaMotoristas } from '../components/ChamadaMotoristas';
import { MesaLancamentoFrete } from '../components/MesaLancamentoFrete';
import { MesaFinanceiroResumo } from '../components/MesaFinanceiroResumo';

// Mesa de Frete organizada por profissional/fluxo: cada etapa tem dono e só
// aparece para quem já tem a permissão daquela etapa (nenhuma função some,
// nada é empilhado na mesma tela):
//   1. Comercial/Analista — estimar, negociar e lançar (freight.create,
//      a mesma permissão da rota; Solicitações se shipper_portal.requests.review)
//   2. Gestor — aprovar e comandar (launch.approve; visão gerencial/Torre)
//   3. Operação/Torre — chamar motoristas e acompanhar (freight.create,
//      contrato /freight-calls; Torre se reports.operational.view)
//   4. Financeiro/Fiscal — fechar depois (finance.operational.view,
//      finance.tax.view ou reports.financial.view), com atalhos para as
//      telas existentes; não trava as etapas anteriores.
// Os painéis ficam montados (só ocultos) para trocar de etapa sem perder a
// estimativa em andamento nem o estado da chamada.
type Etapa = 'comercial' | 'gestor' | 'operacao' | 'financeiro';

export const MesaFrete: React.FC = () => {
  const { can, canAny, isSuper } = usePermissions();
  const [estimativa, setEstimativa] = useState<any>(null);
  const [solRota, setSolRota] = useState<{ origem?: string; destino?: string }>({});
  const [params, setParams] = useSearchParams();

  // Etapa do gestor exige comandar (launch.approve) E carregar a fila
  // (reports.operational.view, gate do endpoint) — sem desencontro 403.
  // Super-admin também vê para ajudar a empresa.
  const podeGestor = isSuper || (can('launch.approve') && can('reports.operational.view'));
  const podeFinanceiro = canAny(
    'finance.operational.view', 'finance.tax.view', 'reports.financial.view',
  );
  const etapas: { id: Etapa; rotulo: string; responsavel: string }[] = [
    { id: 'comercial', rotulo: 'Estimar e lançar', responsavel: 'Comercial/Analista' },
    ...(podeGestor
      ? [{ id: 'gestor' as Etapa, rotulo: 'Aprovar e comandar', responsavel: 'Gestor' }]
      : []),
    { id: 'operacao', rotulo: 'Chamar e acompanhar', responsavel: 'Operação/Torre' },
    ...(podeFinanceiro
      ? [{ id: 'financeiro' as Etapa, rotulo: 'Fechar depois', responsavel: 'Financeiro/Fiscal' }]
      : []),
  ];
  const etapaParam = params.get('etapa') as Etapa | null;
  const etapa: Etapa = etapas.some((e) => e.id === etapaParam) ? etapaParam! : 'comercial';
  const trocarEtapa = (id: Etapa) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id === 'comercial') next.delete('etapa');
      else next.set('etapa', id);
      return next;
    }, { replace: true });
  };

  const linkAtalho = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50';

  return (
  <div className="mx-auto max-w-5xl p-4">
    <div className="mb-1 flex items-center gap-2">
      <Handshake className="text-green-700" size={22} aria-hidden="true" />
      <h1 className="text-xl font-bold text-gray-800">Mesa de Frete</h1>
    </div>
    <p className="mb-4 max-w-2xl text-sm text-gray-500">
      O frete passa por etapas com responsáveis claros: o Comercial estima e
      lança, o Gestor aprova e comanda, a Operação/Torre chama e acompanha os
      motoristas e o Financeiro/Fiscal fecha depois. Você vê as etapas do seu perfil.
    </p>

    <div role="tablist" aria-label="Etapas da Mesa de Frete" className="mb-4 flex flex-wrap gap-2">
      {etapas.map((e, i) => (
        <button
          key={e.id}
          type="button"
          role="tab"
          id={`mesa-aba-${e.id}`}
          aria-selected={etapa === e.id}
          aria-controls={`mesa-painel-${e.id}`}
          onClick={() => trocarEtapa(e.id)}
          className={etapa === e.id
            ? 'min-h-11 rounded-xl bg-green-700 px-4 py-2 text-left text-white'
            : 'min-h-11 rounded-xl border border-gray-200 bg-white px-4 py-2 text-left text-gray-700 hover:bg-gray-50'}
        >
          <span className="block text-[11px] font-semibold uppercase tracking-wide opacity-80">
            {i + 1} · {e.responsavel}
          </span>
          <span className="block text-sm font-semibold">{e.rotulo}</span>
        </button>
      ))}
    </div>

    {/* 1 · Comercial/Analista: estimar rota/custos, negociar e lançar. */}
    <section
      role="tabpanel"
      id="mesa-painel-comercial"
      aria-labelledby="mesa-aba-comercial"
      hidden={etapa !== 'comercial'}
    >
      <ol className="mb-4 grid gap-3 sm:grid-cols-3">
        {[
          { icon: RouteIcon, titulo: '1. Estimar rota e custos', texto: 'Distância, pedágio e combustível com a fonte sempre visível.' },
          { icon: ClipboardCheck, titulo: '2. Lançar o frete', texto: 'O frete entra no fluxo para aprovação do gestor de frota.' },
          { icon: Truck, titulo: '3. Oferta aos motoristas', texto: 'Aprovado, o frete segue para alocação/oferta na operação.' },
        ].map(({ icon: Icon, titulo, texto }) => (
          <li key={titulo} className="rounded-2xl border border-gray-100 bg-white p-4">
            <Icon size={18} className="mb-2 text-green-700" aria-hidden="true" />
            <p className="text-sm font-semibold text-gray-800">{titulo}</p>
            <p className="mt-1 text-xs text-gray-500">{texto}</p>
          </li>
        ))}
      </ol>

      <section aria-label="Estimativa de rota" className="rounded-2xl border border-gray-100 bg-white/60">
        <RotaInteligente onEstimate={setEstimativa} origemInicial={solRota.origem} destinoInicial={solRota.destino} />
      </section>

      <div className="mt-4 flex flex-wrap items-start gap-3">
        <MesaLancamentoFrete estimativa={estimativa} onSolicitacao={(d) => setSolRota({ origem: d?.origem, destino: d?.destino })} />
        {can('shipper_portal.requests.review') && (
          <Link to="/solicitacoes-embarcadores" className={linkAtalho}>
            Solicitações de embarcadores
          </Link>
        )}
      </div>
    </section>

    {/* 2 · Gestor: aprovar e comandar. Comercial/operador não têm
        launch.approve e não veem esta etapa. */}
    {podeGestor && (
      <section
        role="tabpanel"
        id="mesa-painel-gestor"
        aria-labelledby="mesa-aba-gestor"
        hidden={etapa !== 'gestor'}
      >
        <p className="mb-2 flex max-w-2xl items-start gap-2 text-sm text-gray-500">
          <ShieldCheck className="mt-0.5 shrink-0 text-green-700" size={16} aria-hidden="true" />
          Etapa do gestor: acompanhar a operação no seu escopo, intervir nos
          fretes que precisam de atenção e cancelar com motivo quando necessário.
        </p>
        <MesaAprovacoesGestor ativa={etapa === 'gestor'} />
        <MesaFreteGerencial ativa={etapa === 'gestor'} />
      </section>
    )}

    {/* 3 · Operação/Torre: chamada de frete estilo Uber (calcula os
        caminhões pela capacidade dos motoristas disponíveis e dispara
        ofertas para aceite no app) e acompanhamento na Torre. */}
    <section
      role="tabpanel"
      id="mesa-painel-operacao"
      aria-labelledby="mesa-aba-operacao"
      hidden={etapa !== 'operacao'}
    >
      <ChamadaMotoristas />
      {can('reports.operational.view') && (
        <div className="mt-4 flex flex-wrap gap-3">
          <Link to="/relatorios/torre-controle" className={linkAtalho}>
            <TowerControl size={16} aria-hidden="true" /> Acompanhar na Torre de Controle
          </Link>
        </div>
      )}
    </section>

    {/* 4 · Financeiro/Fiscal: fechamento posterior ao frete, nas telas
        existentes. Só atalhos conforme a permissão; nada aqui trava a Mesa. */}
    {podeFinanceiro && (
      <section
        role="tabpanel"
        id="mesa-painel-financeiro"
        aria-labelledby="mesa-aba-financeiro"
        hidden={etapa !== 'financeiro'}
      >
        {can('reports.financial.view') && <MesaFinanceiroResumo ativo={etapa === 'financeiro'} />}
        <p className="mb-4 max-w-2xl text-sm text-gray-500">
          Depois que o frete roda, o fechamento acontece aqui: documentos
          fiscais, rentabilidade, acerto com o motorista e histórico. Esta
          etapa não trava estimativa, aprovação nem chamada.
        </p>
        <div className="flex flex-wrap gap-3">
          {canAny('finance.tax.view', 'finance.operational.view') && (
            <>
              <Link to="/financeiro/fiscal" className={linkAtalho}>
                <FileText size={16} aria-hidden="true" /> Fiscal operacional
              </Link>
              <Link to="/financeiro/reforma-tributaria" className={linkAtalho}>
                <Landmark size={16} aria-hidden="true" /> Tributação
              </Link>
            </>
          )}
          {can('reports.financial.view') && (
            <>
              <Link to="/relatorios/rentabilidade" className={linkAtalho}>
                <TrendingUp size={16} aria-hidden="true" /> Rentabilidade
              </Link>
              <Link to="/relatorios/acerto-motoristas" className={linkAtalho}>
                <Receipt size={16} aria-hidden="true" /> Acerto de Motoristas
              </Link>
              <Link to="/relatorios/resumo" className={linkAtalho}>
                <History size={16} aria-hidden="true" /> Histórico de Fretes
              </Link>
            </>
          )}
        </div>
      </section>
    )}
  </div>
  );
};
