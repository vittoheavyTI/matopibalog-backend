'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOsmRouteProvider } = require('../services/routeIntelligence/providers/osmRouteProvider');
const { resolveMode, providerAvailable } = require('../services/routeIntelligence/config');

function fakeHttp(calls) {
  return async (url, config) => {
    calls.push({ url, config });
    if (url.includes('/search')) {
      const q = config.params.q;
      if (/salvador/i.test(q)) return [{ lat: '-12.9714', lon: '-38.5014', display_name: 'Salvador, Bahia, Brasil' }];
      if (/luis|luís/i.test(q)) return [{ lat: '-12.0956', lon: '-45.7867', display_name: 'Luís Eduardo Magalhães, Bahia, Brasil' }];
      return [];
    }
    if (url.includes('/route/v1/driving/')) {
      return { code: 'Ok', routes: [{ distance: 905000, duration: 54000 }] };
    }
    throw new Error(`url inesperada ${url}`);
  };
}

test('OSM: geocodifica BR + OSRM devolve distância/duração, pedágio null, atribuição', async () => {
  const calls = [];
  const provider = createOsmRouteProvider({ httpGet: fakeHttp(calls), sleep: async () => {} });
  const r = await provider.calculate({ origin: 'Luís Eduardo Magalhães/BA', destination: 'Salvador/BA' });
  assert.equal(r.distance_km, 905);
  assert.equal(r.duration_minutes, 900);
  assert.equal(r.tolls_amount, null); // nunca inventa pedágio
  assert.equal(r.truck_restrictions_status, 'UNAVAILABLE'); // perfil carro
  assert.match(r.attribution, /OpenStreetMap/);
  assert.match(r.resolved_destination, /Salvador/);
  // Política Nominatim: User-Agent identificando o app + só Brasil.
  const geo = calls.find((c) => c.url.includes('/search'));
  assert.match(geo.config.headers['User-Agent'], /MatopibaLog/);
  assert.equal(geo.config.params.countrycodes, 'br');
});

test('OSM: cache evita repetir chamadas externas (política 1 req/s)', async () => {
  const calls = [];
  const provider = createOsmRouteProvider({ httpGet: fakeHttp(calls), sleep: async () => {} });
  await provider.calculate({ origin: 'Luís Eduardo Magalhães/BA', destination: 'Salvador/BA' });
  const total = calls.length;
  await provider.calculate({ origin: 'luis eduardo magalhaes/ba', destination: 'SALVADOR/BA' });
  assert.equal(calls.length, total);
});

test('OSM: lugar não encontrado → NOT_FOUND com orientação manual', async () => {
  const provider = createOsmRouteProvider({ httpGet: fakeHttp([]), sleep: async () => {} });
  await assert.rejects(
    () => provider.calculate({ origin: 'Cidade Que Nao Existe XYZ', destination: 'Salvador/BA' }),
    (err) => err.code === 'NOT_FOUND' && /manualmente/i.test(err.userMessage),
  );
});

test('config: padrão é osm (automático gratuito); disabled só explícito', () => {
  const prev = process.env.ROUTE_PROVIDER_MODE;
  delete process.env.ROUTE_PROVIDER_MODE;
  assert.equal(resolveMode(), 'osm');
  assert.equal(providerAvailable(), true);
  process.env.ROUTE_PROVIDER_MODE = 'disabled';
  assert.equal(resolveMode(), 'disabled');
  assert.equal(providerAvailable(), false);
  if (prev === undefined) delete process.env.ROUTE_PROVIDER_MODE;
  else process.env.ROUTE_PROVIDER_MODE = prev;
});
