'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { criarBuscaLocais, normalizarLocais, normalizarTrecho } = require('../services/mapaVivo/buscaLocais');

test('locais: normaliza cidade/fazenda BR, deduplica e ignora fora do Brasil', () => {
  const locais = normalizarLocais({ features: [
    { geometry: { coordinates: [-45.8, -12.15] }, properties: { name: 'Luís Eduardo Magalhães', state: 'Bahia', countrycode: 'BR', osm_value: 'city' } },
    { geometry: { coordinates: [-45.8, -12.15] }, properties: { name: 'Luís Eduardo Magalhães', state: 'Bahia', countrycode: 'BR', osm_value: 'city' } },
    { geometry: { coordinates: [-58, -34] }, properties: { name: 'Fora', countrycode: 'AR' } },
  ] });
  assert.equal(locais.length, 1);
  assert.match(locais[0].rotulo, /Luís Eduardo Magalhães, Bahia/);
});

test('locais: cache evita repetir Photon na mesma busca', async () => {
  let chamadas = 0;
  const busca = criarBuscaLocais({
    sleep: async () => {},
    httpGet: async () => {
      chamadas += 1;
      return { features: [{ geometry: { coordinates: [-44.99, -12.14] }, properties: { name: 'Barreiras', state: 'Bahia', countrycode: 'BR' } }] };
    },
  });
  await busca.buscarLocais('Barreiras');
  const segunda = await busca.buscarLocais(' barreiras ');
  assert.equal(chamadas, 1);
  assert.equal(segunda.locais[0].nome, 'Barreiras');
});

test('trecho: OSRM vira distância/tempo/geometria mesmo sem viagem aprendida', async () => {
  const busca = criarBuscaLocais({
    sleep: async () => {},
    httpGet: async (url) => {
      assert.match(url, /router\.project-osrm\.org\/route\/v1\/driving/);
      return { code: 'Ok', routes: [{ distance: 90000, duration: 5400, geometry: { coordinates: [[-45.8, -12.15], [-44.99, -12.14]] } }] };
    },
  });
  const r = await busca.buscarTrecho({
    origem: { latitude: -12.15, longitude: -45.8 },
    destino: { latitude: -12.14, longitude: -44.99 },
  });
  assert.equal(r.rotas[0].distancia_km, 90);
  assert.equal(r.rotas[0].tempo_min, 90);
  assert.equal(r.rotas[0].geometria.length, 2);
  assert.equal(normalizarTrecho({ routes: [] }).length, 0);
});
