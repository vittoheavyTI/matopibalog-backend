import { describe, expect, test, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CampoLocalAutocomplete } from './CampoLocalAutocomplete';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));
const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

describe('CampoLocalAutocomplete', () => {
  beforeEach(() => vi.clearAllMocks());

  test('busca por nome com debounce e escolher devolve coordenadas', async () => {
    vi.useFakeTimers();
    mockApi.get.mockResolvedValue({ data: { locais: [{
      nome: 'Barreiras', rotulo: 'Barreiras, Bahia', tipo: 'city', latitude: -12.14, longitude: -44.99,
    }] } });
    const aoEscolher = vi.fn();
    const { rerender } = render(
      <CampoLocalAutocomplete id="origem" rotulo="Origem" valor="" placeholder="Cidade"
        inputCls="" labelCls="" aoDigitar={() => {}} aoEscolher={aoEscolher} />,
    );
    rerender(
      <CampoLocalAutocomplete id="origem" rotulo="Origem" valor="Barr" placeholder="Cidade"
        inputCls="" labelCls="" aoDigitar={() => {}} aoEscolher={aoEscolher} />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(mockApi.get).toHaveBeenCalledWith('/estradas/locais', { params: { q: 'Barr' } });
    fireEvent.mouseDown(screen.getByRole('option', { name: /Barreiras, Bahia/ }));
    expect(aoEscolher).toHaveBeenCalledWith(expect.objectContaining({ latitude: -12.14, longitude: -44.99 }));
    vi.useRealTimers();
  });
});
