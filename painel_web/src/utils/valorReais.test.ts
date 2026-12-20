import { describe, expect, it } from 'vitest';
import { exibicaoReaisDeNumerico, mascaraReaisDeDigitos } from './valorReais';
import { tipoLocalPtBr } from '../components/CampoLocalAutocomplete';

describe('máscara de reais', () => {
  it('organiza os dígitos no padrão brasileiro com centavos', () => {
    expect(mascaraReaisDeDigitos('450000')).toEqual({ exibicao: '4.500,00', numerico: '4500.00' });
    expect(mascaraReaisDeDigitos('250')).toEqual({ exibicao: '2,50', numerico: '2.50' });
    expect(mascaraReaisDeDigitos('')).toEqual({ exibicao: '', numerico: '' });
  });
  it('exibe valor numérico guardado já formatado', () => {
    expect(exibicaoReaisDeNumerico('1250.5')).toBe('1.250,50');
    expect(exibicaoReaisDeNumerico('')).toBe('');
  });
});

describe('tipo de local em pt-BR', () => {
  it('traduz os tipos do OpenStreetMap', () => {
    expect(tipoLocalPtBr('municipality')).toBe('município');
    expect(tipoLocalPtBr('village')).toBe('povoado');
    expect(tipoLocalPtBr('farm')).toBe('fazenda');
    expect(tipoLocalPtBr('desconhecido')).toBe('local');
  });
});
