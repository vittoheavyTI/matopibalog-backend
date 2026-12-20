import { describe, expect, it } from 'vitest';
import { ehLinkCurtoMaps, extrairCoordenadas } from './localizacaoColada';

describe('extrairCoordenadas (localização colada na Mesa)', () => {
  it('WhatsApp: maps.google.com/?q=lat,lng', () => {
    expect(extrairCoordenadas('Localização: https://maps.google.com/?q=-12.1234,-45.1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
  });

  it('Google Maps completo: pino !3d!4d vence o centro @lat,lng', () => {
    const url = 'https://www.google.com/maps/place/Fazenda/@-12.1000,-45.1000,17z/data=!3m1!4b1!4m6!3d-12.1234!4d-45.1234';
    expect(extrairCoordenadas(url)).toEqual({ latitude: -12.1234, longitude: -45.1234 });
  });

  it('Google Maps busca/direção e centro da tela', () => {
    expect(extrairCoordenadas('https://www.google.com/maps/search/?api=1&query=-12.1234,-45.1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('https://www.google.com/maps/dir/?api=1&destination=-12.1234,-45.1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('https://www.google.com/maps/@-12.1234,-45.1234,15z'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
  });

  it('geo:, coordenadas soltas e vírgula decimal pt-BR', () => {
    expect(extrairCoordenadas('geo:-12.1234,-45.1234?q=Fazenda'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('-12.1234, -45.1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('-12,1234, -45,1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('-12,1234 -45,1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
    expect(extrairCoordenadas('Lat: -12,1234 Lng: -45,1234'))
      .toEqual({ latitude: -12.1234, longitude: -45.1234 });
  });

  it('graus/minutos/segundos', () => {
    const c = extrairCoordenadas(`12°07'24.2"S 45°07'24.2"W`);
    expect(c?.latitude).toBeCloseTo(-12.12339, 4);
    expect(c?.longitude).toBeCloseTo(-45.12339, 4);
  });

  it('link curto não resolve aqui (sem proxy) e texto sem coordenadas é null', () => {
    expect(ehLinkCurtoMaps('https://maps.app.goo.gl/AbCdEf123')).toBe(true);
    expect(extrairCoordenadas('https://maps.app.goo.gl/AbCdEf123')).toBeNull();
    expect(extrairCoordenadas('Fazenda Boa Vista, estrada vicinal km 12')).toBeNull();
    expect(extrairCoordenadas('')).toBeNull();
    expect(extrairCoordenadas('0, 0')).toBeNull();
    expect(extrairCoordenadas('-999.1234, -45.1234')).toBeNull();
  });
});
