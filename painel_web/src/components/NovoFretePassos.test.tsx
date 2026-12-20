import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NovoFretePassos } from './NovoFretePassos';
vi.mock('../pages/RotaInteligente', () => ({ RotaInteligente: () => <div>Estimador</div> }));
vi.mock('../pages/FiscalOperacional', () => ({ FiscalOperacional: ({freteIdInicial}:any) => <div>Fiscal {freteIdInicial}</div> }));
vi.mock('./ChamadaMotoristas', () => ({ ChamadaMotoristas: () => <div>Chamada multi-coleta</div> }));
describe('NovoFretePassos', () => {
  it('esconde passos sem permissão', () => {
    render(<NovoFretePassos passo={null} setPasso={vi.fn()} podeChamar={false} podeFiscal={false} onEstimativa={vi.fn()} />);
    expect(screen.getByText(/Estimar rota/)).toBeTruthy();
    expect(screen.queryByText(/Chamar motoristas/)).toBeNull();
    expect(screen.queryByText(/Fiscal operacional/)).toBeNull();
  });
  it('abre fiscal do frete criado sobreposto e volta', () => {
    const setPasso = vi.fn();
    render(<NovoFretePassos passo="fiscal" setPasso={setPasso} podeChamar podeFiscal freteId="f1" onEstimativa={vi.fn()} />);
    expect(screen.getByText('Fiscal f1')).toBeTruthy();
    fireEvent.click(screen.getByText(/Voltar ao Novo Frete/));
    expect(setPasso).toHaveBeenCalledWith(null);
  });
});
