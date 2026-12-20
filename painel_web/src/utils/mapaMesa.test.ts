import { describe, expect, it } from 'vitest';
import { normalizarMapaMesa, urlMapaEmbutido } from './mapaMesa';

describe('mapaMesa (config da plataforma + embed OSM)', () => {
  it('padrão seguro é OSM; só "desligado" desliga', () => {
    expect(normalizarMapaMesa(undefined)).toEqual({ provedor: 'osm' });
    expect(normalizarMapaMesa({ provedor: 'google' })).toEqual({ provedor: 'osm' });
    expect(normalizarMapaMesa({ provedor: 'desligado' })).toEqual({ provedor: 'desligado' });
  });

  it('embed enquadra todos os pontos e marca o primeiro, sem chave', () => {
    const url = urlMapaEmbutido([
      { latitude: -12.1234, longitude: -45.1234 },
      { latitude: -12.2345, longitude: -45.2345 },
    ]);
    expect(url).toContain('https://www.openstreetmap.org/export/embed.html?bbox=');
    expect(url).toContain('marker=-12.1234,-45.1234');
    expect(url).not.toContain('key=');
    expect(urlMapaEmbutido([])).toBeNull();
  });
});
