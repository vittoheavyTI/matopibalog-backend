import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  CardParametros,
  CampoParametro,
  OpcoesParametro,
  BotaoPrimarioParametro,
  BotaoSecundarioParametro,
  ComboboxParametro,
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

describe('ComboboxParametro (motorista pesquisável, padrão Relatórios/Rentabilidade)', () => {
  const opcoes = [
    { valor: '1', label: 'João da Silva' },
    { valor: '2', label: 'Pedro Motora Bravo' },
    { valor: '3', label: 'Maria Souza' },
  ];

  test('mostra Todos os Motoristas, recentes e dica antes de digitar', () => {
    render(
      <CampoParametro label="Motorista">
        <ComboboxParametro
          valor=""
          opcoes={opcoes}
          recentes={[{ valor: '2', label: 'Pedro Motora Bravo' }]}
          onChange={vi.fn()}
          rotuloTodos="Todos os Motoristas"
          placeholder="Buscar motorista..."
          ariaLabel="Motorista"
        />
      </CampoParametro>,
    );
    const campo = screen.getByRole('combobox', { name: 'Motorista' });
    expect(campo).toHaveValue('Todos os Motoristas');
    fireEvent.focus(campo);
    expect(screen.getByRole('option', { name: 'Todos os Motoristas' })).toBeInTheDocument();
    expect(screen.getByText('Recentes')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Pedro Motora Bravo' })).toBeInTheDocument();
    expect(screen.getByText('Digite para buscar...')).toBeInTheDocument();
  });

  test('escrever procura sem diferenciar acento/caixa e seleciona', () => {
    const onChange = vi.fn();
    render(
      <ComboboxParametro
        valor=""
        opcoes={opcoes}
        onChange={onChange}
        rotuloTodos="Todos os Motoristas"
        placeholder="Buscar motorista..."
        ariaLabel="Motorista"
      />,
    );
    const campo = screen.getByRole('combobox', { name: 'Motorista' });
    fireEvent.focus(campo);
    fireEvent.change(campo, { target: { value: 'JOAO' } });
    // "Todos" continua visível junto com o resultado da busca.
    expect(screen.getByRole('option', { name: 'Todos os Motoristas' })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('option', { name: 'João da Silva' }));
    expect(onChange).toHaveBeenCalledWith('1');
  });

  test('sem resultado avisa e Todos volta para a lista completa', () => {
    const onChange = vi.fn();
    render(
      <ComboboxParametro
        valor="2"
        opcoes={opcoes}
        onChange={onChange}
        rotuloTodos="Todos os Motoristas"
        placeholder="Buscar motorista..."
        ariaLabel="Motorista"
      />,
    );
    const campo = screen.getByRole('combobox', { name: 'Motorista' });
    expect(campo).toHaveValue('Pedro Motora Bravo');
    fireEvent.focus(campo);
    fireEvent.change(campo, { target: { value: 'xyz' } });
    expect(screen.getByText('Nenhum resultado encontrado')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Todos os Motoristas' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  test('teclado: seta para baixo e Enter seleciona o destacado', () => {
    const onChange = vi.fn();
    render(
      <ComboboxParametro
        valor=""
        opcoes={opcoes}
        onChange={onChange}
        rotuloTodos="Todos os Motoristas"
        placeholder="Buscar motorista..."
        ariaLabel="Motorista"
      />,
    );
    const campo = screen.getByRole('combobox', { name: 'Motorista' });
    fireEvent.focus(campo);
    fireEvent.change(campo, { target: { value: 'maria' } });
    fireEvent.keyDown(campo, { key: 'ArrowDown' });
    fireEvent.keyDown(campo, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('3');
  });

  test('chaveRecentes lê e grava os recentes do aparelho', () => {
    localStorage.setItem('teste-recentes-mot', JSON.stringify(['2']));
    const onChange = vi.fn();
    render(
      <ComboboxParametro
        valor=""
        opcoes={opcoes}
        chaveRecentes="teste-recentes-mot"
        onChange={onChange}
        rotuloTodos="Todos os Motoristas"
        placeholder="Buscar motorista..."
        ariaLabel="Motorista"
      />,
    );
    const campo = screen.getByRole('combobox', { name: 'Motorista' });
    fireEvent.focus(campo);
    expect(screen.getByRole('option', { name: 'Pedro Motora Bravo' })).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: 'maria' } });
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Maria Souza' }));
    expect(onChange).toHaveBeenCalledWith('3');
    expect(JSON.parse(localStorage.getItem('teste-recentes-mot') || '[]')).toEqual(['3', '2']);
    localStorage.removeItem('teste-recentes-mot');
  });
});
