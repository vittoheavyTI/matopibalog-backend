import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MesaLancamentoFrete } from './MesaLancamentoFrete';

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock('../api', () => ({
  default: {
    get: (...a: any[]) => getMock(...a),
    post: (...a: any[]) => postMock(...a),
  },
}));
vi.mock('./ChamadaMotoristas', () => ({
  ChamadaMotoristas: ({ iniciais, onChamadaCriada }: any) => (
    <div>
      Chamada {iniciais?.origem}→{iniciais?.destino} valor {iniciais?.valorPorCaminhao} carga {iniciais?.carga}
      <button type="button" onClick={() => onChamadaCriada?.()}>Disparar chamada</button>
    </div>
  ),
}));

const estimativa = { ok: true, origin: 'Luís Eduardo Magalhães, Bahia', destination: 'Salvador, Bahia' };

async function abrir() {
  render(<MesaLancamentoFrete estimativa={estimativa} />);
  fireEvent.click(screen.getByText('Lançar frete na Mesa'));
  await waitFor(() => expect(screen.getByLabelText('Motorista (opcional)')).toBeTruthy());
}

describe('MesaLancamentoFrete', () => {
  beforeEach(() => {
    getMock.mockReset(); postMock.mockReset();
    getMock.mockResolvedValue({ data: [{ id: 'm1', nome: 'Pedro' }] });
    postMock.mockResolvedValue({ data: {} });
  });

  it('valor usa máscara de reais padrão (digita números, organiza 14.000,00)', async () => {
    await abrir();
    const valor = screen.getByLabelText('Valor do frete') as HTMLInputElement;
    fireEvent.change(valor, { target: { value: '1400000' } });
    expect(valor.value).toBe('14.000,00');
  });

  it('sem motorista não obriga selecionar: vai para a chamada final obrigatória pré-preenchida', async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText('Valor do frete'), { target: { value: '1400000' } });
    fireEvent.click(screen.getByText('Continuar para chamar motoristas'));
    expect(screen.queryByText('Selecione um motorista.')).toBeNull();
    expect(screen.getByText(/Chame os motoristas/)).toBeTruthy();
    expect(screen.getByText(/Luís Eduardo Magalhães, Bahia→Salvador, Bahia valor 14000\.00/)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    const concluir = screen.getByText('Chame para concluir') as HTMLButtonElement;
    expect(concluir.disabled).toBe(true);
    fireEvent.click(screen.getByText('Disparar chamada'));
    fireEvent.click(screen.getByText('Concluir'));
    await waitFor(() => expect(screen.getByText(/Chamada disparada a partir da Mesa/)).toBeTruthy());
  });

  it('com motorista escolhido cria o frete e só notifica (sem chamada obrigatória)', async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText('Motorista (opcional)'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Valor do frete'), { target: { value: '1400000' } });
    fireEvent.click(screen.getByText('Confirmar lançamento'));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const payload = postMock.mock.calls[0][1];
    expect(payload.motorista_id).toBe('m1');
    expect(payload.valor_frete).toBe(14000);
    await waitFor(() => expect(screen.getByText(/motorista escolhido foi notificado/)).toBeTruthy());
    expect(screen.queryByText(/Chame os motoristas/)).toBeNull();
  });

  it('cliente/embarcador contratante opcional vai no payload do lançamento', async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText('Motorista (opcional)'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Cliente/embarcador contratante'), { target: { value: 'Fazenda Boa Vista' } });
    fireEvent.change(screen.getByLabelText('Valor do frete'), { target: { value: '1400000' } });
    fireEvent.click(screen.getByText('Confirmar lançamento'));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0][1].cliente_contratante).toBe('Fazenda Boa Vista');
  });

  it('empresa com aprovação do gestor: lança aguardando, sem notificar motorista', async () => {
    postMock.mockResolvedValue({ data: { aprovacao_status: 'aguardando' } });
    await abrir();
    fireEvent.change(screen.getByLabelText('Motorista (opcional)'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Valor do frete'), { target: { value: '1400000' } });
    fireEvent.click(screen.getByText('Confirmar lançamento'));
    await waitFor(() => expect(screen.getByText(/aguardando aprovação do gestor/)).toBeTruthy());
    expect(screen.queryByText(/motorista escolhido foi notificado/)).toBeNull();
  });

  it('solicitação do embarcador pré-preenche carga, coleta, data e marca lançada', async () => {
    window.history.pushState({}, '', '/mesa-frete?solicitacao=sol1');
    getMock.mockImplementation((url: string) => url.includes('lancamento-mesa')
      ? Promise.resolve({ data: { status: 'SUBMITTED', carga: 'Carga teste', origem: 'Luís Eduardo Magalhães, BA', destino: 'Salvador, BA', cliente_contratante: 'TESTE Embarcador', data: '2026-12-23', peso_toneladas: 50, pontos_coleta: [{ nome: 'Luís Eduardo Magalhães, BA', quantidade: 50, quantity_unit: 'ton' }], observacao_lancamento: 'Teste — SOL-1' } })
      : Promise.resolve({ data: [{ id: 'm1', nome: 'Pedro' }] }));
    const onSolicitacao = vi.fn();
    render(<MesaLancamentoFrete estimativa={null} onSolicitacao={onSolicitacao} />);
    await waitFor(() => expect((screen.getByLabelText('Carga/produto') as HTMLInputElement).value).toBe('Carga teste'));
    expect(screen.getByText(/Coleta\(s\) da solicitação/)).toBeTruthy();
    expect((screen.getByLabelText('Data') as HTMLInputElement).value).toBe('2026-12-23');
    expect(onSolicitacao).toHaveBeenCalledWith(expect.objectContaining({ origem: 'Luís Eduardo Magalhães, BA', destino: 'Salvador, BA' }));
    fireEvent.change(screen.getByLabelText('Valor por tonelada'), { target: { value: '30000' } });
    fireEvent.click(screen.getByText('Continuar para chamar motoristas'));
    expect(screen.getByText(/carga Carga teste/)).toBeTruthy();
    fireEvent.click(screen.getByText('Disparar chamada'));
    await waitFor(() => expect(postMock).toHaveBeenCalledWith('/shipper-inbox/solicitacoes/sol1/lancada-mesa'));
    window.history.pushState({}, '', '/');
  });
});
