import { describe, expect, it } from 'vitest';
import { erroSanidadePorTonelada } from './limitesFrete';

describe('erroSanidadePorTonelada (modalidade valor por tonelada)', () => {
  it('aceita valores normais e formulário incompleto', () => {
    expect(erroSanidadePorTonelada({ toneladas: '30', valorTonelada: '95.50' })).toBeNull();
    expect(erroSanidadePorTonelada({ toneladas: '', valorTonelada: '' })).toBeNull();
    expect(erroSanidadePorTonelada({})).toBeNull();
  });

  it('barra escala errada, toneladas acima do teto e total absurdo', () => {
    expect(erroSanidadePorTonelada({ toneladas: '30', valorTonelada: '9550' }))
      .toMatch(/valor por tonelada não pode passar/);
    expect(erroSanidadePorTonelada({ toneladas: '800', valorTonelada: '95.50' }))
      .toMatch(/toneladas não podem passar de 100 t/);
    expect(erroSanidadePorTonelada({ toneladas: '100', valorTonelada: '1000' })).toBeNull();
  });
});
