import { useState } from 'react';
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CampoLocalAutocomplete } from './CampoLocalAutocomplete';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const LOCAL = {
  nome: 'Barreiras', rotulo: 'Barreiras, Bahia', tipo: 'city', latitude: -12.14, longitude: -44.99,
};

function CampoControlado({ inicial = '', aoEscolher }: { inicial?: string; aoEscolher?: (l: typeof LOCAL) => void }) {
  const [valor, setValor] = useState(inicial);
  return (
    <CampoLocalAutocomplete id="cidade" rotulo="Cidade / UF" valor={valor} placeholder="Cidade"
      inputCls="" labelCls="" aoDigitar={setValor} aoEscolher={aoEscolher} />
  );
}

describe('CampoLocalAutocomplete', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  test('valor já preenchido ao abrir a edição NÃO busca nem abre a lista sozinho', async () => {
    mockApi.get.mockResolvedValue({ data: { locais: [LOCAL] } });
    render(<CampoControlado inicial="Luís Eduardo Magalhães, Bahia" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mockApi.get).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  test('valor preenchido pelo programa (CEP) também não abre a lista', async () => {
    mockApi.get.mockResolvedValue({ data: { locais: [LOCAL] } });
    const { rerender } = render(
      <CampoLocalAutocomplete id="cidade" rotulo="Cidade / UF" valor="" placeholder="Cidade"
        inputCls="" labelCls="" aoDigitar={() => {}} />,
    );
    rerender(
      <CampoLocalAutocomplete id="cidade" rotulo="Cidade / UF" valor="Luís Eduardo Magalhães - BA" placeholder="Cidade"
        inputCls="" labelCls="" aoDigitar={() => {}} />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mockApi.get).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  test('digitar busca com debounce, clicar fora recolhe e escolher devolve coordenadas', async () => {
    mockApi.get.mockResolvedValue({ data: { locais: [LOCAL] } });
    const aoEscolher = vi.fn();
    render(<CampoControlado aoEscolher={aoEscolher} />);
    const campo = screen.getByLabelText(/Cidade \/ UF/i);
    fireEvent.focus(campo);
    fireEvent.change(campo, { target: { value: 'Barr' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(mockApi.get).toHaveBeenCalledWith('/estradas/locais', { params: { q: 'Barr' } });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    // Clicar fora recolhe (regressão: ficava aberta por cima do formulário).
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    // Voltar ao campo reabre as sugestões já buscadas e escolher funciona.
    fireEvent.focus(campo);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('option', { name: /Barreiras, Bahia/ }));
    expect(aoEscolher).toHaveBeenCalledWith(expect.objectContaining({ latitude: -12.14, longitude: -44.99 }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
