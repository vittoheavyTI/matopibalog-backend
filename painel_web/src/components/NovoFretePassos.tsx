import React from 'react';
import { FileText, Route as RouteIcon, Truck, X } from 'lucide-react';
import { RotaInteligente } from '../pages/RotaInteligente';
import { FiscalOperacional } from '../pages/FiscalOperacional';
import { ChamadaMotoristas } from './ChamadaMotoristas';

export type PassoNovoFrete = 'estimar' | 'chamar' | 'fiscal';

// Novo Frete completo sem sair do formulário: cada ferramenta da Mesa/Fiscal
// abre sobreposta; ao voltar, os dados já digitados continuam no formulário.
// Passo sem permissão nem aparece (permissões por empresa/profissional);
// super-admin vê todos para ajudar a empresa (usePermissions já libera).
export const NovoFretePassos: React.FC<{
  passo: PassoNovoFrete | null;
  setPasso: (p: PassoNovoFrete | null) => void;
  podeChamar: boolean;
  podeFiscal: boolean;
  freteId?: string;
  onEstimativa: (e: any) => void;
}> = ({ passo, setPasso, podeChamar, podeFiscal, freteId, onEstimativa }) => {
  const passos = [
    { id: 'estimar' as const, rotulo: '1 · Estimar rota', icon: RouteIcon, visivel: true },
    { id: 'chamar' as const, rotulo: '2 · Chamar motoristas', icon: Truck, visivel: podeChamar },
    { id: 'fiscal' as const, rotulo: '3 · Fiscal operacional', icon: FileText, visivel: podeFiscal },
  ].filter((p) => p.visivel);
  const atual = passos.find((p) => p.id === passo);
  return (
    <>
      <nav aria-label="Passos do Novo Frete" className="flex flex-wrap gap-2">
        {passos.map(({ id, rotulo, icon: Icon }) => (
          <button key={id} type="button" onClick={() => setPasso(id)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm font-semibold text-green-900 hover:bg-green-100">
            <Icon size={16} aria-hidden="true" />{rotulo}
          </button>
        ))}
      </nav>
      {atual && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3" role="dialog" aria-modal="true" aria-label={atual.rotulo}>
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-100 p-4">
              <h3 className="font-bold text-gray-800">{atual.rotulo}</h3>
              <button type="button" onClick={() => setPasso(null)}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white">
                <X size={16} aria-hidden="true" /> Voltar ao Novo Frete
              </button>
            </div>
            <div className="overflow-y-auto">
              {passo === 'estimar' && <RotaInteligente onEstimate={(e: any) => { onEstimativa(e); }} />}
              {passo === 'chamar' && podeChamar && (
                <>
                  <p className="px-4 pt-4 text-sm text-gray-500">Frete simples ou multi-coleta: calcule pela capacidade e chame os motoristas sem sair daqui.</p>
                  <ChamadaMotoristas />
                </>
              )}
              {passo === 'fiscal' && podeFiscal && (
                freteId
                  ? <FiscalOperacional freteIdInicial={freteId} />
                  : <div className="p-5 text-sm text-gray-600">
                      <p className="font-semibold text-gray-800">Salve o frete primeiro.</p>
                      <p className="mt-1">Ao salvar, este passo abre direto nos documentos deste frete: dados fiscais salvos nele, criação dos documentos e envio do pacote ao motorista de uma vez. Documentos anexados no formulário também ficam salvos no frete.</p>
                    </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
