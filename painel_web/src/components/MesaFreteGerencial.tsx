import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ShieldAlert, Truck } from 'lucide-react';
import api from '../api';
import { usePermissions } from '../hooks/usePermissions';
import { ResumoCard } from './ResumoCard';
import { FreteEpodOcorrencias } from './FreteEpodOcorrencias';

// Visão de comando da Mesa de Frete (gerentes): situação da operação no
// escopo do usuário e intervenções no local, reusando os fluxos existentes
// (Torre de Controle, ocorrências/comprovantes e cancelamento de frete).
// Quem executa (comercial/operador) não vê esta seção: a Mesa dele segue
// exatamente como antes. Erro aqui nunca derruba estimativa/lançamento.
type Item = {
  frete_id: string;
  motorista_nome: string | null;
  origem: string | null;
  destino: string | null;
  status: string | null;
  nivel: 'critico' | 'atencao' | 'ok' | 'informativo';
  situacao: string;
  motivo: string;
  ocorrencias: { abertas: number };
  epod: { pendente_real?: boolean; sem_comprovacao?: boolean };
};
type Resumo = {
  criticos: number; atencao: number; em_andamento: number;
  ocorrencias_abertas: number; epods_pendentes: number; sem_comprovacao: number;
};
type Foco = '' | 'criticos' | 'atencao' | 'andamento' | 'ocorrencias' | 'comprovacoes' | 'sem_comprovante';

export const MesaFreteGerencial: React.FC<{ ativa?: boolean }> = ({ ativa = true }) => {
  const { can } = usePermissions();
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [itens, setItens] = useState<Item[]>([]);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [foco, setFoco] = useState<Foco>('');
  const [agindoId, setAgindoId] = useState<string | null>(null);
  const [cancelandoId, setCancelandoId] = useState<string | null>(null);
  const [motivoCancelamento, setMotivoCancelamento] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      const { data } = await api.get('/relatorios/torre-controle');
      setResumo(data?.resumo || null);
      setItens(Array.isArray(data?.itens) ? data.itens : []);
    } catch (e: any) {
      setErro(e?.response?.data?.message || 'Não foi possível carregar a situação da operação.');
    } finally {
      setCarregando(false);
    }
  }, []);

  // Painéis ficam montados ocultos: recarregar ao entrar na etapa para a
  // fila não ficar velha depois de lançar/cancelar em outra etapa.
  useEffect(() => { if (ativa) void carregar(); }, [carregar, ativa]);

  // A fila usa a MESMA base dos cards do resumo: finalizado sem comprovante
  // conta em "Precisam de atenção"/"Sem comprovante" e precisa aparecer aqui
  // para intervenção — excluir finalizado fazia o card dizer 5 e a fila vazia.
  const filtrados = itens
    .filter((i) => i.status !== 'cancelado')
    .filter((i) => foco === 'criticos' ? i.nivel === 'critico'
      : foco === 'atencao' ? i.nivel === 'atencao'
      : foco === 'andamento' ? (i.status === 'ativo' || i.status === 'pendente')
      : foco === 'ocorrencias' ? i.ocorrencias.abertas > 0
      : foco === 'comprovacoes' ? i.epod.pendente_real === true
      : foco === 'sem_comprovante' ? i.epod.sem_comprovacao === true
      : i.nivel === 'critico' || i.nivel === 'atencao');
  const fila = filtrados.slice(0, 10);

  const cancelar = async (item: Item) => {
    if (!motivoCancelamento.trim()) { setAviso('Informe o motivo do cancelamento.'); return; }
    setSalvando(true);
    setAviso('');
    try {
      await api.delete(`/fretes/${item.frete_id}`, { data: { motivo: motivoCancelamento.trim() } });
      setCancelandoId(null);
      setMotivoCancelamento('');
      setAviso('Frete cancelado. O motorista e os responsáveis foram notificados.');
      await carregar();
    } catch (e: any) {
      setAviso(e?.response?.data?.message || 'Não foi possível cancelar o frete.');
    } finally {
      setSalvando(false);
    }
  };

  return (
    <section aria-label="Comando da operação" className="mt-6">
      <div className="mb-1 flex items-center gap-2">
        <ShieldAlert className="text-green-700" size={20} aria-hidden="true" />
        <h2 className="text-lg font-bold text-gray-800">Comando da operação</h2>
      </div>
      <p className="mb-4 max-w-2xl text-sm text-gray-500">
        Situação dos fretes no seu escopo. Clique num card para filtrar a fila e
        intervenha no local: resolver ocorrência, analisar comprovante ou cancelar com motivo.
      </p>

      {erro && (
        <div className="mb-4 rounded-2xl border border-red-100 bg-red-50 p-4 text-sm text-red-700" role="alert">
          {erro}{' '}
          <button type="button" onClick={() => void carregar()} className="font-bold underline">Tentar novamente</button>
        </div>
      )}
      {aviso && <p className="mb-4 rounded-2xl border border-green-100 bg-green-50 p-3 text-sm text-green-800" role="status">{aviso}</p>}
      {carregando && !resumo && <p className="text-sm text-gray-500">Carregando situação da operação…</p>}

      {resumo && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          <ResumoCard label="Críticos" valor={String(resumo.criticos)} acao="Ver críticos" Icon={AlertTriangle} alerta
            ativo={foco === 'criticos'} onClick={() => setFoco(foco === 'criticos' ? '' : 'criticos')} />
          <ResumoCard label="Precisam de atenção" valor={String(resumo.atencao)} acao="Ver atenção" Icon={ShieldAlert}
            ativo={foco === 'atencao'} onClick={() => setFoco(foco === 'atencao' ? '' : 'atencao')} />
          <ResumoCard label="Em andamento" valor={String(resumo.em_andamento)} acao="Ver em andamento" Icon={Truck}
            ativo={foco === 'andamento'} onClick={() => setFoco(foco === 'andamento' ? '' : 'andamento')} />
          <ResumoCard label="Ocorrências abertas" valor={String(resumo.ocorrencias_abertas)} acao="Resolver ocorrências"
            ativo={foco === 'ocorrencias'} onClick={() => setFoco(foco === 'ocorrencias' ? '' : 'ocorrencias')} />
          <ResumoCard label="Comprovações pendentes" valor={String(resumo.epods_pendentes)} acao="Analisar comprovantes" Icon={CheckCircle2}
            ativo={foco === 'comprovacoes'} onClick={() => setFoco(foco === 'comprovacoes' ? '' : 'comprovacoes')} />
          <ResumoCard label="Sem comprovante" valor={String(resumo.sem_comprovacao)} acao="Ver sem comprovante"
            ativo={foco === 'sem_comprovante'} onClick={() => setFoco(foco === 'sem_comprovante' ? '' : 'sem_comprovante')} />
        </div>
      )}

      {!carregando && !erro && (
        <p className="mt-3 flex items-center gap-3 text-xs text-gray-500">
          Mostrando {fila.length} de {filtrados.length} frete(s) neste filtro.
          <button type="button" onClick={() => void carregar()} className="font-bold text-green-700 underline">Atualizar</button>
        </p>
      )}
      {!carregando && !erro && (
        fila.length === 0 ? (
          <p className="mt-4 rounded-2xl border border-gray-100 bg-white p-4 text-sm text-gray-600">
            Nenhum frete precisando de intervenção neste filtro. A operação está em dia no seu escopo.
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {fila.map((item) => (
              <li key={item.frete_id} className="rounded-2xl border border-gray-100 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800">
                      {item.origem || 'Origem não informada'} → {item.destino || 'Destino não informado'}
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {item.motorista_nome || 'Sem motorista'} · {item.situacao}
                      {item.ocorrencias.abertas > 0 ? ` · ${item.ocorrencias.abertas} ocorrência(s) aberta(s)` : ''}
                    </p>
                    <p className="mt-1 text-xs text-gray-600">{item.motivo}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {can('freight.manage') && (
                      <button type="button"
                        onClick={() => setAgindoId(agindoId === item.frete_id ? null : item.frete_id)}
                        className="inline-flex min-h-11 items-center rounded-xl bg-green-700 px-3 py-2 text-xs font-semibold text-white hover:bg-green-800">
                        {agindoId === item.frete_id ? 'Fechar intervenção' : 'Intervir aqui'}
                      </button>
                    )}
                    <Link to={`/relatorios/viagens?frete=${item.frete_id}`}
                      className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                      Ver viagem
                    </Link>
                    {can('freight.manage') && (
                      <button type="button"
                        onClick={() => { setCancelandoId(cancelandoId === item.frete_id ? null : item.frete_id); setMotivoCancelamento(''); }}
                        className="inline-flex min-h-11 items-center rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50">
                        Cancelar frete
                      </button>
                    )}
                  </div>
                </div>
                {cancelandoId === item.frete_id && (
                  <div className="mt-3 rounded-xl border border-red-100 bg-red-50 p-3">
                    <label className="block text-xs font-semibold text-red-800" htmlFor={`motivo-${item.frete_id}`}>
                      Motivo do cancelamento (fica na auditoria e vai na notificação)
                    </label>
                    <textarea id={`motivo-${item.frete_id}`} value={motivoCancelamento}
                      onChange={(e) => setMotivoCancelamento(e.target.value)} rows={2}
                      className="mt-1 w-full rounded-lg border border-red-200 bg-white p-2 text-sm" />
                    <div className="mt-2 flex gap-2">
                      <button type="button" disabled={salvando} onClick={() => void cancelar(item)}
                        className="inline-flex min-h-11 items-center rounded-xl bg-red-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                        Confirmar cancelamento
                      </button>
                      <button type="button" onClick={() => setCancelandoId(null)}
                        className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                        Voltar
                      </button>
                    </div>
                  </div>
                )}
                {agindoId === item.frete_id && (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    <FreteEpodOcorrencias freteId={item.frete_id} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
};
