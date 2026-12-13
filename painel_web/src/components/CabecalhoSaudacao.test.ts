import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataPorExtenso, primeiroNome, saudacaoPorHora } from './CabecalhoSaudacao';

const aqui = dirname(fileURLToPath(import.meta.url));

describe('CabecalhoSaudacao', () => {
  it('saudação acompanha o período do dia', () => {
    expect(saudacaoPorHora(5)).toBe('Bom dia');
    expect(saudacaoPorHora(11)).toBe('Bom dia');
    expect(saudacaoPorHora(12)).toBe('Boa tarde');
    expect(saudacaoPorHora(17)).toBe('Boa tarde');
    expect(saudacaoPorHora(18)).toBe('Boa noite');
    expect(saudacaoPorHora(23)).toBe('Boa noite');
    expect(saudacaoPorHora(2)).toBe('Boa noite');
  });

  it('usa só o primeiro nome, capitalizado', () => {
    expect(primeiroNome('Jordão Vittor')).toBe('Jordão');
    expect(primeiroNome('MARIA DA SILVA')).toBe('Maria');
    expect(primeiroNome('')).toBe('');
    expect(primeiroNome(null)).toBe('');
  });

  it('data por extenso em pt-BR', () => {
    expect(dataPorExtenso(new Date(2026, 11, 12))).toContain('12 de dezembro de 2026');
  });

  it('Layout monta só a saudação, sem chip de pendências', () => {
    const layout = readFileSync(join(aqui, 'Layout.tsx'), 'utf8');
    expect(layout).toContain('<CabecalhoSaudacao />');
    expect(layout).not.toContain('CabecalhoPendencias');
  });

  it('saudação maior, só nome e data, sem resumo redundante', () => {
    const componente = readFileSync(join(aqui, 'CabecalhoSaudacao.tsx'), 'utf8');
    expect(componente).not.toContain('resumo da operação');
    expect(componente).not.toContain('pendências abertas');
    expect(componente).toContain('text-lg');
    expect(componente).toContain('{dataPorExtenso(agora)}');
  });

  it('Central de Pendências é oculta para o super-admin e mantida aos clientes', () => {
    const central = readFileSync(join(aqui, 'CentralPendencias.tsx'), 'utf8');
    expect(central).toContain('user?.is_super_admin === true');
    expect(central).toContain('if (ehSuperAdmin) return null;');
    // Clientes continuam com o botão flutuante e o painel.
    expect(central).toContain('Abrir central de pendências');
  });
});
