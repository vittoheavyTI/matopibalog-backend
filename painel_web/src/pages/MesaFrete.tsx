import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Handshake, Route as RouteIcon, ClipboardCheck, Truck, Plus } from 'lucide-react';
import { RotaInteligente } from './RotaInteligente';
import { usePermissions } from '../hooks/usePermissions';
import { MesaFreteGerencial } from '../components/MesaFreteGerencial';
import { ChamadaMotoristas } from '../components/ChamadaMotoristas';

// Mesa de Frete (Comercial): página de trabalho diário de quem fecha frete
// com o embarcador. A Rota Inteligente deixa de ser página solta e vira a
// etapa de estimativa dentro do fechamento; o lançamento segue para o fluxo
// existente de criação (aprovação do gestor e oferta a motoristas).
export const MesaFrete: React.FC = () => {
  const { can, isSuper } = usePermissions();
  const [estimativa, setEstimativa] = useState<any>(null);
  const lancar = () => {
    try {
      if (estimativa?.ok) sessionStorage.setItem('matopiba:rota-estimativa', JSON.stringify(estimativa));
      else sessionStorage.removeItem('matopiba:rota-estimativa');
    } catch { /* armazenamento indisponível: lançamento segue manual */ }
  };
  return (
  <div className="mx-auto max-w-5xl p-4">
    <div className="mb-1 flex items-center gap-2">
      <Handshake className="text-green-700" size={22} aria-hidden="true" />
      <h1 className="text-xl font-bold text-gray-800">Mesa de Frete</h1>
    </div>
    <p className="mb-4 max-w-2xl text-sm text-gray-500">
      Feche o frete com o embarcador em três passos: estime rota e custos,
      lance o frete e acompanhe a aprovação do gestor e a oferta aos motoristas.
    </p>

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
      <RotaInteligente onEstimate={setEstimativa} />
    </section>

    {/* Chamada de frete estilo Uber: calcula os caminhões pela capacidade
        dos motoristas disponíveis e dispara ofertas para aceite no app. */}
    <ChamadaMotoristas />

    <div className="mt-4 flex flex-wrap gap-3">
      <Link
        to="/relatorios/viagens?novoFrete=1" onClick={lancar}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800"
      >
        <Plus size={16} aria-hidden="true" /> Lançar frete para aprovação
      </Link>
      {can('shipper_portal.requests.review') && (
        <Link
          to="/solicitacoes-embarcadores"
          className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          Solicitações de embarcadores
        </Link>
      )}
    </div>

    {/* Gerente não vê só o card do operador: abaixo, a visão de comando
        com situação da operação e intervenções. Comercial/operador não
        têm launch.approve e veem a Mesa exatamente como antes. */}
    {can('launch.approve') && !isSuper && <MesaFreteGerencial />}
  </div>
  );
};
