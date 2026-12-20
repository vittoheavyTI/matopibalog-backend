import React, { useEffect, useState } from 'react';
import api from '../api';
import { Link } from 'react-router-dom';

// Resumo financeiro INLINE da etapa Financeiro/Fiscal da Mesa: antes eram só
// atalhos, sem nenhum número. Reusa /relatorios/rentabilidade (mesma fonte da
// tela de Rentabilidade), só busca quando a etapa está ativa e só para quem
// tem reports.financial.view (o pai garante). Erro aqui não derruba a Mesa.
type Resumo = {
  receita_realizada: number;
  custo_direto: number;
  resultado_operacional: number;
  margem_percentual: number | null;
  viagens_finalizadas: number;
  viagens_em_andamento: number;
};

const moeda = (v: number) =>
  Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const MesaFinanceiroResumo: React.FC<{ ativo: boolean }> = ({ ativo }) => {
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(false);

  useEffect(() => {
    if (!ativo || resumo) return;
    let vivo = true;
    setCarregando(true);
    api.get('/relatorios/rentabilidade')
      .then(({ data }) => { if (vivo) setResumo(data?.resumo ?? null); })
      .catch((e: any) => {
        if (vivo) setErro(e?.response?.data?.message || 'Não foi possível carregar o resumo financeiro.');
      })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [ativo, resumo]);

  if (carregando && !resumo) return <p className="mb-4 text-sm text-gray-500">Carregando resumo financeiro…</p>;
  if (erro) return <p role="alert" className="mb-4 rounded-2xl border border-red-100 bg-red-50 p-3 text-sm text-red-700">{erro}</p>;
  if (!resumo) return null;

  return (
    <section aria-label="Resumo financeiro" className="mb-4">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {[
          { label: 'Receita realizada', valor: moeda(resumo.receita_realizada), sub: '' },
          { label: 'Custo direto', valor: moeda(resumo.custo_direto), sub: '' },
          { label: 'Resultado operacional', valor: moeda(resumo.resultado_operacional),
            sub: resumo.margem_percentual !== null && resumo.margem_percentual !== undefined
              ? `Margem de ${Number(resumo.margem_percentual).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : '' },
          { label: 'Viagens finalizadas', valor: String(resumo.viagens_finalizadas),
            sub: `${resumo.viagens_em_andamento} em andamento` },
        ].map((c) => (
          <Link key={c.label} to="/relatorios/rentabilidade"
            className="rounded-2xl border border-gray-100 bg-white p-4 hover:bg-gray-50">
            <span className="block text-xs font-semibold uppercase tracking-wide text-gray-500">{c.label}</span>
            <span className="mt-1 block text-xl font-bold tabular-nums text-gray-800">{c.valor}</span>
            {c.sub && <span className="mt-1 block text-xs text-gray-500">{c.sub}</span>}
          </Link>
        ))}
      </div>
    </section>
  );
};
