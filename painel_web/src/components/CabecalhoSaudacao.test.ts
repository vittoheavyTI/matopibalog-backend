import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calcularDeslocamentoServidor, dataPorExtenso, horaNoFuso, primeiroNome, saudacaoPorHora, timezoneValido } from './CabecalhoSaudacao';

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
    expect(componente).toContain('{dataPorExtenso(agora, timezone)}');
  });

  it('sincroniza com o relógio do servidor, com fallback do aparelho', () => {
    const componente = readFileSync(join(aqui, 'CabecalhoSaudacao.tsx'), 'utf8');
    expect(componente).toContain("api.get('/auth/server-time')");
    expect(componente).toContain('calcularDeslocamentoServidor');
    // Aparelho 1h atrasado, requisição de 200ms: deslocamento ≈ +1h.
    const inicio = 1_000_000;
    const fim = inicio + 200;
    const servidor = fim + 3_600_000;
    expect(calcularDeslocamentoServidor(servidor, inicio, fim)).toBe(3_600_100);
  });

  it('hora e data respeitam o fuso da operação, não o do aparelho', () => {
    // 02:31 UTC = 23:31 do dia anterior em São Paulo (UTC-3).
    const instante = new Date('2026-12-13T02:31:00.000Z');
    expect(horaNoFuso(instante, 'America/Sao_Paulo')).toBe(23);
    expect(saudacaoPorHora(horaNoFuso(instante, 'America/Sao_Paulo'))).toBe('Boa noite');
    expect(dataPorExtenso(instante, 'America/Sao_Paulo')).toContain('12 de dezembro de 2026');
    expect(horaNoFuso(instante, 'America/Manaus')).toBe(22);
    expect(timezoneValido('Fuso/Invalido')).toBeNull();
    expect(timezoneValido('America/Sao_Paulo')).toBe('America/Sao_Paulo');
  });

  it('Central de Pendências é oculta para o super-admin e mantida aos clientes', () => {
    const central = readFileSync(join(aqui, 'CentralPendencias.tsx'), 'utf8');
    expect(central).toContain('user?.is_super_admin === true');
    expect(central).toContain('if (ehSuperAdmin) return null;');
    // Clientes continuam com o botão flutuante e o painel.
    expect(central).toContain('Abrir central de pendências');
  });
});
