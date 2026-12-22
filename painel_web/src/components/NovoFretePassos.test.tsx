import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { IndicadorEtapasNovoFrete, PosCriacaoFrete } from './NovoFretePassos';
vi.mock('../pages/FiscalOperacional', () => ({ FiscalOperacional: ({ freteIdInicial }: any) => <div>Fiscal {freteIdInicial}</div> }));
vi.mock('./ChamadaMotoristas', () => ({ ChamadaMotoristas: ({ iniciais }: any) => <div>Chamada {iniciais?.origem}→{iniciais?.destino} {iniciais?.clienteContratante} {iniciais?.carga} {iniciais?.equipamento} {iniciais?.observacao}</div> }));

const iniciais = { origem: 'Fazenda A', destino: 'Cidade B', pesoToneladas: '30', valorPorCaminhao: '5000' };

describe('IndicadorEtapasNovoFrete', () => {
  it('mostra as etapas e marca a atual', () => {
    render(<IndicadorEtapasNovoFrete etapas={[{ id: 'rota', rotulo: 'Motorista e rota' }, { id: 'revisao', rotulo: 'Revisão' }]} etapaAtual={1} />);
    expect(screen.getByText('Motorista e rota')).toBeTruthy();
    expect(screen.getByText('Revisão').closest('button')?.getAttribute('aria-current')).toBe('step');
  });
  it('todas as etapas são botões clicáveis, inclusive futuras e anteriores', () => {
    const ir = vi.fn();
    render(<IndicadorEtapasNovoFrete etapas={[{ id: 'rota', rotulo: 'Motorista e rota' }, { id: 'valores', rotulo: 'Valores' }, { id: 'pos', rotulo: 'Chamar e fiscal' }]} etapaAtual={2} onIrEtapa={ir} />);
    fireEvent.click(screen.getByText('Motorista e rota'));
    fireEvent.click(screen.getByText('Valores'));
    expect(ir.mock.calls).toEqual([[0], [1]]);
    expect((screen.getByText('Motorista e rota').closest('button') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('PosCriacaoFrete', () => {
  it('chamada só após criado, pré-preenchida, e fiscal em aba', () => {
    render(<PosCriacaoFrete freteId="f1" podeChamar podeFiscal iniciaisChamada={iniciais} />);
    expect(screen.getByText(/motorista escolhido já foi notificado/)).toBeTruthy();
    expect(screen.getByText(/Chamar outros motoristas é opcional/)).toBeTruthy();
    expect(screen.getByText('Chamada Fazenda A→Cidade B')).toBeTruthy();
    fireEvent.click(screen.getByText(/Fiscal operacional/));
    expect(screen.getByText('Fiscal f1')).toBeTruthy();
  });
  it('esconde abas sem permissão', () => {
    render(<PosCriacaoFrete freteId="f1" podeChamar={false} podeFiscal={false} iniciaisChamada={iniciais} />);
    expect(screen.queryByText(/Chamar motoristas/)).toBeNull();
    expect(screen.queryByText(/Fiscal operacional/)).toBeNull();
  });
  it('sem motorista/frete prévio, chama um ou lote e fiscal só após aceite', () => {
    render(<PosCriacaoFrete podeChamar podeFiscal={false} iniciaisChamada={iniciais} />);
    expect(screen.getByText(/Quem estiver disponível aceita/)).toBeTruthy();
    expect(screen.getByText(/chamada é obrigatória para concluir/)).toBeTruthy();
    expect(screen.getByText('Chamada Fazenda A→Cidade B')).toBeTruthy();
    expect(screen.queryByText(/Fiscal operacional/)).toBeNull();
  });
  it('propaga paridade da Mesa: cliente, carga, equipamento e observação', () => {
    render(<PosCriacaoFrete podeChamar podeFiscal={false} iniciaisChamada={{ ...iniciais, clienteContratante: 'Fazenda Boa Vista', carga: 'soja a granel', equipamento: 'graneleiro', observacao: 'coleta após as 7h' }} />);
    expect(screen.getByText(/Fazenda Boa Vista soja a granel graneleiro coleta após as 7h/)).toBeTruthy();
  });
  it('sem permissão de chamar, abre direto no fiscal', () => {
    render(<PosCriacaoFrete freteId="f2" podeChamar={false} podeFiscal iniciaisChamada={iniciais} />);
    expect(screen.getByText('Fiscal f2')).toBeTruthy();
    expect(screen.queryByText(/Chamar motoristas/)).toBeNull();
  });
});
