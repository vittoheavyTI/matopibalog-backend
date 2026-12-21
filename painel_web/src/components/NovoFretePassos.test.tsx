import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { IndicadorEtapasNovoFrete, PosCriacaoFrete } from './NovoFretePassos';
vi.mock('../pages/FiscalOperacional', () => ({ FiscalOperacional: ({ freteIdInicial }: any) => <div>Fiscal {freteIdInicial}</div> }));
vi.mock('./ChamadaMotoristas', () => ({ ChamadaMotoristas: ({ iniciais }: any) => <div>Chamada {iniciais?.origem}→{iniciais?.destino}</div> }));

const iniciais = { origem: 'Fazenda A', destino: 'Cidade B', pesoToneladas: '30', valorPorCaminhao: '5000' };

describe('IndicadorEtapasNovoFrete', () => {
  it('mostra as etapas e marca a atual', () => {
    render(<IndicadorEtapasNovoFrete etapas={[{ id: 'rota', rotulo: 'Motorista e rota' }, { id: 'revisao', rotulo: 'Revisão' }]} etapaAtual={1} />);
    expect(screen.getByText('Motorista e rota')).toBeTruthy();
    expect(screen.getByText('Revisão').closest('button')?.getAttribute('aria-current')).toBe('step');
  });
});

describe('PosCriacaoFrete', () => {
  it('chamada só após criado, pré-preenchida, e fiscal em aba', () => {
    render(<PosCriacaoFrete freteId="f1" podeChamar podeFiscal iniciaisChamada={iniciais} />);
    expect(screen.getByText(/Frete criado/)).toBeTruthy();
    expect(screen.getByText('Chamada Fazenda A→Cidade B')).toBeTruthy();
    fireEvent.click(screen.getByText(/Fiscal operacional/));
    expect(screen.getByText('Fiscal f1')).toBeTruthy();
  });
  it('esconde abas sem permissão', () => {
    render(<PosCriacaoFrete freteId="f1" podeChamar={false} podeFiscal={false} iniciaisChamada={iniciais} />);
    expect(screen.queryByText(/Chamar motoristas/)).toBeNull();
    expect(screen.queryByText(/Fiscal operacional/)).toBeNull();
  });
  it('sem permissão de chamar, abre direto no fiscal', () => {
    render(<PosCriacaoFrete freteId="f2" podeChamar={false} podeFiscal iniciaisChamada={iniciais} />);
    expect(screen.getByText('Fiscal f2')).toBeTruthy();
    expect(screen.queryByText(/Chamar motoristas/)).toBeNull();
  });
});
