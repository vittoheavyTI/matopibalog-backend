import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  CardParametros,
  CampoParametro,
  OpcoesParametro,
  BotaoPrimarioParametro,
  BotaoSecundarioParametro,
  classeCampoParametro,
} from './CardParametros';

describe('CardParametros (padrão Relatórios para todo o sistema)', () => {
  test('renderiza título, campo rotulado e ações primária/secundária', () => {
    const gerar = vi.fn();
    const limpar = vi.fn();
    render(
      <CardParametros>
        <CampoParametro label="Motorista">
          <input className={classeCampoParametro} defaultValue="Todos os Motoristas" />
        </CampoParametro>
        <BotaoPrimarioParametro onClick={gerar}>Gerar Relatório PDF</BotaoPrimarioParametro>
        <BotaoSecundarioParametro onClick={limpar}>Limpar filtros</BotaoSecundarioParametro>
      </CardParametros>,
    );
    expect(screen.getByRole('region', { name: 'Parâmetros' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Motorista/)).toHaveValue('Todos os Motoristas');
    fireEvent.click(screen.getByRole('button', { name: 'Gerar Relatório PDF' }));
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(gerar).toHaveBeenCalledTimes(1);
    expect(limpar).toHaveBeenCalledTimes(1);
  });

  test('opções segmentadas anunciam a vigente e trocam ao clicar', () => {
    const onChange = vi.fn();
    render(
      <OpcoesParametro
        label="Tipo de Período"
        valor="mensal"
        onChange={onChange}
        opcoes={[
          { valor: 'mensal', label: 'Mensal' },
          { valor: 'anual', label: 'Anual' },
          { valor: 'personalizado', label: 'Período Personalizado', larguraTotal: true },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Mensal' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Anual' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Período Personalizado' }));
    expect(onChange).toHaveBeenCalledWith('personalizado');
  });

  test('título customizado e botão primário desabilitado', () => {
    render(
      <CardParametros titulo="Filtros">
        <BotaoPrimarioParametro disabled>Gerar</BotaoPrimarioParametro>
      </CardParametros>,
    );
    expect(screen.getByRole('region', { name: 'Filtros' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Gerar' })).toBeDisabled();
  });
});
