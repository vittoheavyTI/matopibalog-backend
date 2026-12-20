import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MapaVivoEstradas } from './MapaVivoEstradas';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

beforeEach(() => { vi.clearAllMocks(); });

describe('MapaVivoEstradas', () => {
  test('sem origem/destino pede os dois e não consulta', () => {
    render(<MapaVivoEstradas origem="" destino="" />);
    expect(screen.getByText(/Informe origem e destino/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Consultar condições/ })).toBeDisabled();
    expect(mockApi.get).not.toHaveBeenCalled();
  });

  test('mostra rotas alternativas com condições, alertas e métricas; selecionar troca a referência', async () => {
    mockApi.get.mockResolvedValue({ data: {
      fonte: 'relatos de motoristas',
      alertas: [{ tipo: 'fiscalizacao', descricao: 'Blitz no km 80', severidade: 'media' }],
      rotas: [
        {
          id: 'a', nome: 'Via asfalto', distancia_km: 300, tempo_min: 360,
          condicoes: [
            { tipo: 'asfalto' }, { tipo: 'buraco', severidade: 'alta' },
            { tipo: 'parada', descricao: 'Posto com pátio' },
            { tipo: 'dormida', descricao: 'Hotel na entrada' },
          ],
        },
        {
          id: 'b', nome: 'Via terra (atalho)', distancia_km: 220, tempo_min: 420,
          velocidade_media_kmh: 31.4,
          condicoes: [
            { tipo: 'terra' }, { tipo: 'ponte', descricao: 'Ponte estreita' },
            { tipo: 'atoleiro', severidade: 'critica' },
          ],
        },
      ],
    } });
    render(<MapaVivoEstradas origem="Fazenda A" destino="Porto B" origemLatitude={-12.1} origemLongitude={-45.2} />);
    fireEvent.click(screen.getByRole('button', { name: /Consultar condições/ }));
    await waitFor(() => expect(screen.getByText('Via asfalto')).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledWith('/estradas/rotas', {
      params: { origem: 'Fazenda A', destino: 'Porto B', origem_latitude: -12.1, origem_longitude: -45.2 },
    });
    expect(screen.getByText('300 km')).toBeInTheDocument();
    expect(screen.getByText('6h 00min')).toBeInTheDocument();
    expect(screen.getByText(/50 km\/h/)).toBeInTheDocument();
    expect(screen.getByText(/\(calculada\)/)).toBeInTheDocument();
    for (const rotulo of ['Asfalto', 'Buracos', 'Parada', 'Dormida', 'Estrada de terra', 'Ponte', 'Atoleiro', 'Fiscalização']) {
      expect(screen.getAllByText(new RegExp(rotulo)).length).toBeGreaterThan(0);
    }
    expect(screen.getByText(/Fonte: relatos de motoristas/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Selecionar Via terra (atalho)'));
    expect(screen.getByLabelText('Selecionar Via terra (atalho)')).toBeChecked();
  });

  test('404 do backend vira estado vazio honesto (não é estrada livre)', async () => {
    mockApi.get.mockRejectedValue({ response: { status: 404 } });
    render(<MapaVivoEstradas origem="A" destino="B" />);
    fireEvent.click(screen.getByRole('button', { name: /Consultar condições/ }));
    await waitFor(() => expect(screen.getByText(/ainda não está disponível/)).toBeInTheDocument());
    expect(screen.getByText(/não quer dizer que a estrada esteja livre/)).toBeInTheDocument();
  });

  test('resposta vazia e erro de rede têm estados próprios', async () => {
    mockApi.get.mockResolvedValueOnce({ data: { rotas: [] } });
    const { rerender } = render(<MapaVivoEstradas origem="A" destino="B" />);
    fireEvent.click(screen.getByRole('button', { name: /Consultar condições/ }));
    await waitFor(() => expect(screen.getByText(/Ainda não há condições aprendidas/)).toBeInTheDocument());

    mockApi.get.mockRejectedValueOnce(new Error('rede'));
    rerender(<MapaVivoEstradas origem="A" destino="C" />);
    expect(screen.getByText(/mudaram desde a última consulta/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Consultar condições/ }));
    await waitFor(() => expect(screen.getByText(/Não foi possível consultar/)).toBeInTheDocument());
  });

  test('auto consulta quando origem/destino chegam (pós-estimativa da Mesa)', async () => {
    mockApi.get.mockResolvedValue({ data: { rotas: [{ nome: 'Única', distancia_km: 10, tempo_min: 20 }] } });
    render(<MapaVivoEstradas origem="A" destino="B" auto />);
    await waitFor(() => expect(screen.getByText('Única')).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledTimes(1);
  });

  test('com coordenadas mostra trecho base e mapa clicável mesmo sem relatos', async () => {
    mockApi.get.mockImplementation((url: string) => Promise.resolve(url === '/estradas/trecho'
      ? { data: { fonte: 'OSM/OSRM', rotas: [{ id: 'osrm-1', nome: 'Trecho pelo mapa (OSRM)', distancia_km: 90, tempo_min: 90, geometria: [{ latitude: -12.15, longitude: -45.8 }, { latitude: -12.14, longitude: -44.99 }] }] } }
      : { data: { rotas: [], alertas: [] } }));
    const aoMarcarDestino = vi.fn();
    render(<MapaVivoEstradas origem="Luís Eduardo Magalhães" destino="Barreiras"
      origemLatitude={-12.15} origemLongitude={-45.8} destinoLatitude={-12.14} destinoLongitude={-44.99}
      aoMarcarOrigem={() => {}} aoMarcarDestino={aoMarcarDestino} />);
    await waitFor(() => expect(screen.getByText('Trecho pelo mapa (OSRM)')).toBeInTheDocument());
    expect(screen.getByText('90 km')).toBeInTheDocument();
    expect(document.querySelector('img[src*="tile.openstreetmap.org"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar destino no mapa' }));
    const mapa = screen.getByRole('button', { name: /Clique no mapa para marcar o destino/ });
    fireEvent.pointerDown(mapa, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(mapa, { clientX: 100, clientY: 100 });
    expect(aoMarcarDestino).toHaveBeenCalledWith(expect.objectContaining({ latitude: expect.any(Number), longitude: expect.any(Number) }));
  });
});
