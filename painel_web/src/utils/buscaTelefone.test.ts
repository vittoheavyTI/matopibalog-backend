import { describe, expect, it } from 'vitest';
import { correspondeBusca, normalizarBusca } from './busca';
import {
  PLACEHOLDER_TELEFONE,
  digitosTelefone,
  exibirTelefone,
  formatPhone,
  numeroWhatsapp,
} from './telefone';
import { maskPhone } from './masks';
import { montarLinkComercial } from './contatoComercial';

describe('busca compartilhada', () => {
  it('normaliza acento e caixa', () => {
    expect(normalizarBusca('  João ÁÉÍ ')).toBe('joao aei');
    expect(normalizarBusca(null)).toBe('');
  });

  it('texto casa sem acento/caixa; vazio casa tudo', () => {
    expect(correspondeBusca('joao', ['João da Silva'])).toBe(true);
    expect(correspondeBusca('SILVA', ['João da Silva'])).toBe(true);
    expect(correspondeBusca('maria', ['João da Silva'])).toBe(false);
    expect(correspondeBusca('', ['qualquer'])).toBe(true);
    expect(correspondeBusca('x', [null, undefined])).toBe(false);
  });

  it('dígitos casam documento/telefone só com 3+ dígitos', () => {
    expect(correspondeBusca('456789', [], ['123.456.789-00'])).toBe(true);
    expect(correspondeBusca('99999', [], ['(77) 9 9999-1234'])).toBe(true);
    expect(correspondeBusca('12', [], ['123.456.789-00'])).toBe(false);
  });
});

describe('telefone: máscara única', () => {
  it('placeholder único no formato celular', () => {
    expect(PLACEHOLDER_TELEFONE).toBe('(00) 0 0000-0000');
  });

  it('celular e fixo completos', () => {
    expect(formatPhone('77999991234')).toBe('(77) 9 9999-1234');
    expect(formatPhone('7733331234')).toBe('(77) 3333-1234');
    expect(formatPhone('')).toBe('');
    expect(formatPhone('7')).toBe('(7');
  });

  it('colar com DDI ou tronco não vira DDD errado', () => {
    expect(formatPhone('+55 (77) 9 9999-1234')).toBe('(77) 9 9999-1234');
    expect(formatPhone('5577999991234')).toBe('(77) 9 9999-1234');
    expect(formatPhone('077999991234')).toBe('(77) 9 9999-1234');
    // DDD 55 (RS) com 11 dígitos é nacional, não DDI.
    expect(formatPhone('55999991234')).toBe('(55) 9 9999-1234');
    expect(digitosTelefone('5577999991234')).toBe('77999991234');
  });

  it('maskPhone continua sendo a mesma máscara (compatibilidade)', () => {
    expect(maskPhone('77999991234')).toBe(formatPhone('77999991234'));
    expect(maskPhone('+55 77 99999-1234')).toBe('(77) 9 9999-1234');
  });

  it('exibição formata completo e preserva legado estranho', () => {
    expect(exibirTelefone('5577999991234')).toBe('(77) 9 9999-1234');
    expect(exibirTelefone('(77) 99999-1234')).toBe('(77) 9 9999-1234');
    expect(exibirTelefone('123')).toBe('123');
    expect(exibirTelefone('')).toBe('-');
    expect(exibirTelefone(null, 'Não informado')).toBe('Não informado');
  });
});

describe('telefone: WhatsApp', () => {
  it('monta wa.me com DDI a partir de qualquer formato salvo', () => {
    expect(numeroWhatsapp('(77) 9 9999-1234')).toBe('5577999991234');
    expect(numeroWhatsapp('5577999991234')).toBe('5577999991234');
    expect(numeroWhatsapp('+55 77 3333-1234')).toBe('557733331234');
  });

  it('inválido não gera link quebrado', () => {
    expect(numeroWhatsapp('9999')).toBe('');
    expect(numeroWhatsapp('')).toBe('');
    expect(numeroWhatsapp(null)).toBe('');
    expect(numeroWhatsapp('123456789012345')).toBe('');
  });

  it('contato comercial usa a mesma regra (mascarado ganha DDI)', () => {
    const link = montarLinkComercial({ whatsapp: '(77) 9 9999-1234' });
    expect(link.tipo).toBe('whatsapp');
    expect(link.href).toBe('https://wa.me/5577999991234');
    const soTelefone = montarLinkComercial({ telefone: '(77) 9 9999-1234' });
    expect(soTelefone.telHref).toBe('tel:+5577999991234');
  });
});
