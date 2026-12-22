import React, { useState } from 'react';
import { CheckCircle2, FileText, Truck } from 'lucide-react';
import { FiscalOperacional } from '../pages/FiscalOperacional';
import { ChamadaMotoristas } from './ChamadaMotoristas';

// Novo Frete em telas de passos (pedido do Jordão, 2026-12-21): uma tela por
// vez — preencher, avançar, revisar tudo numa tela só e salvar. A chamada aos
// motoristas e o Fiscal operacional só existem DEPOIS que o frete foi criado,
// na tela final do mesmo fluxo. Passo/aba sem permissão nem aparece
// (permissões por empresa/profissional; super-admin vê todos para ajudar).
export type EtapaNovoFrete = { id: string; rotulo: string };

export const IndicadorEtapasNovoFrete: React.FC<{
  etapas: EtapaNovoFrete[];
  etapaAtual: number;
  onIrEtapa?: (indice: number) => void;
}> = ({ etapas, etapaAtual, onIrEtapa }) => (
  <ol aria-label="Etapas do Novo Frete" className="flex flex-wrap items-center gap-1.5">
    {etapas.map((etapa, i) => {
      const atual = i === etapaAtual;
      const feita = i < etapaAtual;
      return (
        <li key={etapa.id} className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!onIrEtapa}
            onClick={() => onIrEtapa?.(i)}
            aria-current={atual ? 'step' : undefined}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${
              atual
                ? 'bg-green-700 text-white'
                : feita
                  ? 'bg-green-100 text-green-900 hover:bg-green-200'
                  : 'bg-gray-100 text-gray-600 hover:bg-green-100 hover:text-green-900'
            } disabled:cursor-default`}
          >
            <span aria-hidden="true">{feita ? '✓' : i + 1}</span>
            {etapa.rotulo}
          </button>
          {i < etapas.length - 1 && <span aria-hidden="true" className="text-gray-300">›</span>}
        </li>
      );
    })}
  </ol>
);

// Tela final, já com o frete criado: chamar motoristas (simples/multi-coleta,
// pré-preenchido com os dados do frete) e Fiscal operacional daquele frete
// (documentos salvos nele + envio do pacote ao motorista). Cada aba só aparece
// com a permissão correspondente.
export const PosCriacaoFrete: React.FC<{
  freteId?: string;
  podeChamar: boolean;
  podeFiscal: boolean;
  iniciaisChamada: { origem: string; destino: string; pesoToneladas: string; valorPorCaminhao: string; modalidadeValor?: string; clienteContratante?: string; observacao?: string; carga?: string; equipamento?: string };
  onChamadaCriada?: () => void;
}> = ({ freteId, podeChamar, podeFiscal, iniciaisChamada, onChamadaCriada }) => {
  const [aba, setAba] = useState<'chamar' | 'fiscal'>(podeChamar ? 'chamar' : 'fiscal');
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900">
        <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-green-700" aria-hidden="true" />
        <p>
          {freteId ? <><b>Frete criado.</b>{' '}
          {podeChamar || podeFiscal
            ? 'O motorista escolhido já foi notificado. Chamar outros motoristas é opcional — você pode concluir agora ou gerar os documentos fiscais.'
            : 'Ele já aparece no Gerenciamento de Fretes.'}</>
          : <><b>Chame os motoristas.</b>{' '}Quem estiver disponível aceita: um no frete simples ou vários no lote. O frete nasce no aceite de cada motorista. A chamada é obrigatória para concluir.</>}
        </p>
      </div>
      {(podeChamar || podeFiscal) && (
        <>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Após criar o frete">
            {podeChamar && (
              <button type="button" role="tab" aria-selected={aba === 'chamar'} onClick={() => setAba('chamar')}
                className={`inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold ${aba === 'chamar' ? 'bg-green-700 text-white' : 'border border-green-200 bg-green-50 text-green-900 hover:bg-green-100'}`}>
                <Truck size={16} aria-hidden="true" /> Chamar motoristas
              </button>
            )}
            {podeFiscal && (
              <button type="button" role="tab" aria-selected={aba === 'fiscal'} onClick={() => setAba('fiscal')}
                className={`inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold ${aba === 'fiscal' ? 'bg-green-700 text-white' : 'border border-green-200 bg-green-50 text-green-900 hover:bg-green-100'}`}>
                <FileText size={16} aria-hidden="true" /> Fiscal operacional
              </button>
            )}
          </div>
          {aba === 'chamar' && podeChamar && (
            <>
              <p className="text-sm text-gray-500">{freteId ? 'Opcional: só chame se precisar de mais motoristas além do escolhido.' : 'Calcule pela capacidade e chame: um aceita no simples, vários aceitam no lote.'}</p>
              <ChamadaMotoristas iniciais={iniciaisChamada} onChamadaCriada={onChamadaCriada} />
            </>
          )}
          {aba === 'fiscal' && podeFiscal && freteId && <FiscalOperacional freteIdInicial={freteId} />}
        </>
      )}
    </div>
  );
};
