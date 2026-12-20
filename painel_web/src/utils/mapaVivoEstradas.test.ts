import { describe, expect, test } from 'vitest';
import {
  ehAusenciaMapaVivo,
  formatarDistanciaEstrada,
  formatarTempoEstrada,
  formatarVelocidadeEstrada,
  normalizarMapaVivoEstradas,
  rotuloCondicao,
} from './mapaVivoEstradas';

describe('mapaVivoEstradas', () => {
  test('normaliza rotas com condições, distância, tempo e velocidade calculada', () => {
    const mapa = normalizarMapaVivoEstradas({
      fonte: 'relatos de motoristas',
      atualizado_em: '2026-12-20T10:00:00Z',
      rotas: [{
        id: 'r1', nome: 'Via BR-242', distancia_km: 300, tempo_min: 360,
        condicoes: [
          { tipo: 'asfalto', trecho: 'km 0–200' },
          { tipo: 'terra', trecho: 'km 200–300', severidade: 'media' },
          { tipo: 'buraco', descricao: 'Buracos fundos', severidade: 'alta' },
          { tipo: 'ponte', descricao: 'Ponte estreita' },
          { tipo: 'atoleiro', severidade: 'critica' },
          { tipo: 'fiscalizacao' },
          { tipo: 'parada', descricao: 'Posto com pátio' },
          { tipo: 'dormida', descricao: 'Hotel na entrada da cidade' },
        ],
        alertas: [{ tipo: 'chuva', mensagem: 'Chuva forte à tarde' }],
      }],
      alertas: [{ tipo: 'obra', descricao: 'Obra no km 40' }],
    });
    expect(mapa?.fonte).toBe('relatos de motoristas');
    expect(mapa?.rotas).toHaveLength(1);
    const rota = mapa!.rotas[0];
    expect(rota.distanciaKm).toBe(300);
    expect(rota.tempoMin).toBe(360);
    expect(rota.velocidadeMediaKmh).toBe(50);
    expect(rota.velocidadeCalculada).toBe(true);
    expect(rota.condicoes.map((c) => c.rotulo)).toEqual([
      'Asfalto', 'Estrada de terra', 'Buracos', 'Ponte', 'Atoleiro',
      'Fiscalização', 'Parada', 'Dormida',
    ]);
    expect(rota.alertas[0].descricao).toBe('Chuva forte à tarde');
    expect(mapa?.alertasGerais[0].rotulo).toBe('Obra na pista');
  });

  test('aceita envelope data, nomes em inglês e velocidade informada', () => {
    const mapa = normalizarMapaVivoEstradas({
      data: { routes: [{ name: 'Alt', distance_km: '120,5', duration_minutes: 150, average_speed_kmh: 48 }] },
    });
    expect(mapa?.rotas[0].nome).toBe('Alt');
    expect(mapa?.rotas[0].distanciaKm).toBe(120.5);
    expect(mapa?.rotas[0].velocidadeMediaKmh).toBe(48);
    expect(mapa?.rotas[0].velocidadeCalculada).toBe(false);
  });

  test('payload vazio ou inútil vira null (vazio honesto, sem inventar)', () => {
    expect(normalizarMapaVivoEstradas(null)).toBeNull();
    expect(normalizarMapaVivoEstradas({})).toBeNull();
    expect(normalizarMapaVivoEstradas({ rotas: [] })).toBeNull();
    expect(normalizarMapaVivoEstradas({ rotas: [{ nome: 'Sem dado' }] })).toBeNull();
    expect(normalizarMapaVivoEstradas('texto')).toBeNull();
  });

  test('condições soltas na raiz viram trajeto de referência', () => {
    const mapa = normalizarMapaVivoEstradas({ condicoes: ['terra', { tipo: 'ponte' }] });
    expect(mapa?.rotas[0].condicoes.map((c) => c.rotulo)).toEqual(['Estrada de terra', 'Ponte']);
    expect(mapa?.rotas[0].distanciaKm).toBeNull();
  });

  test('ausência do endpoint é só 404/405/501', () => {
    expect(ehAusenciaMapaVivo({ response: { status: 404 } })).toBe(true);
    expect(ehAusenciaMapaVivo({ response: { status: 501 } })).toBe(true);
    expect(ehAusenciaMapaVivo({ response: { status: 500 } })).toBe(false);
    expect(ehAusenciaMapaVivo(new Error('rede'))).toBe(false);
  });

  test('formatação nunca mostra zero para desconhecido', () => {
    expect(formatarDistanciaEstrada(null)).toBe('Indisponível');
    expect(formatarTempoEstrada(null)).toBe('Indisponível');
    expect(formatarVelocidadeEstrada(null)).toBe('Indisponível');
    expect(formatarTempoEstrada(125)).toBe('2h 05min');
    expect(formatarDistanciaEstrada(120.5)).toContain('km');
    expect(rotuloCondicao('fiscalizacao')).toBe('Fiscalização');
    expect(rotuloCondicao('desvio_provisorio')).toBe('Desvio provisorio');
  });
});
