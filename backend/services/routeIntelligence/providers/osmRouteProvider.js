'use strict';

// Provedor gratuito OpenStreetMap (piloto, sem gasto novo):
//   geocodificação: Nominatim público — política: máx. 1 req/s p/ todo o app,
//     User-Agent identificando a aplicação, sem autocomplete, cache obrigatório.
//   rota: OSRM público (perfil carro) — uso razoável, máx. 1 req/s, sem garantia
//     de uptime. NÃO é perfil caminhão e NÃO traz pedágio: ambos seguem
//     UNAVAILABLE/manual, nunca inventados.
// Mitigações implementadas: fila global serializada com intervalo mínimo,
// cache em memória (24 h) de geocodificação e rota, atribuição ODbL exibida.
// Evolução sem reescrever a tela: chave gratuita do openrouteservice
// (ORS_API_KEY, perfil driving-hgv) ou OSRM próprio com extrato do Brasil —
// ver docs/product/v9/ROUTE_INTELLIGENCE_V1.md.

const { RouteProviderError, ROUTE_PROVIDER_ERROR } = require('./errors');
const { LIMITS } = require('../config');

const USER_AGENT = 'MatopibaLog/1.0 (+https://matopibalog.com.br)';
const ATTRIBUTION = '© OpenStreetMap contributors (ODbL) · rota OSRM';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 1100; // política pública: 1 req/s (com folga)

function httpsBase(envValue, fallback) {
  const raw = String(envValue || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s]+$/i.test(raw) ? raw : fallback;
}

function normalizeKey(text) {
  return String(text || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
}

function createOsmRouteProvider(deps = {}) {
  const httpGet = deps.httpGet || (async (url, config) => {
    // require preguiçoso: testes injetam httpGet e não precisam do axios.
    const axios = require('axios');
    const resp = await axios.get(url, config);
    return resp.data;
  });
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const cache = new Map();
  let queue = Promise.resolve();
  let lastCallAt = 0;

  // Serializa TODAS as chamadas externas com intervalo mínimo global.
  function throttled(fn) {
    const run = queue.then(async () => {
      const wait = lastCallAt + MIN_INTERVAL_MS - now();
      if (wait > 0) await sleep(wait);
      lastCallAt = now();
      return fn();
    });
    queue = run.catch(() => {});
    return run;
  }

  function cached(key) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value;
    if (hit) cache.delete(key);
    return null;
  }
  function store(key, value) {
    if (cache.size > 500) cache.clear(); // teto simples de memória
    cache.set(key, { at: now(), value });
    return value;
  }

  async function externalGet(url, params) {
    try {
      return await throttled(() => httpGet(url, {
        params,
        timeout: LIMITS.PROVIDER_TIMEOUT_MS,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      }));
    } catch (err) {
      if (err instanceof RouteProviderError) throw err;
      if (err && err.code === 'ECONNABORTED') throw new RouteProviderError(ROUTE_PROVIDER_ERROR.TIMEOUT, 'osm timeout');
      const status = err && err.response && err.response.status;
      if (status === 429) throw new RouteProviderError(ROUTE_PROVIDER_ERROR.RATE_LIMIT, 'osm rate limited');
      throw new RouteProviderError(ROUTE_PROVIDER_ERROR.UPSTREAM_ERROR, `osm status ${status || 'unknown'}`);
    }
  }

  async function geocode(text) {
    const key = `geo:${normalizeKey(text)}`;
    const hit = cached(key);
    if (hit) return hit;
    const base = httpsBase(process.env.NOMINATIM_BASE_URL, 'https://nominatim.openstreetmap.org');
    const data = await externalGet(`${base}/search`, {
      q: text, format: 'jsonv2', limit: 1, countrycodes: 'br', 'accept-language': 'pt-BR',
    });
    const first = Array.isArray(data) ? data[0] : null;
    const lat = first ? Number(first.lat) : NaN;
    const lon = first ? Number(first.lon) : NaN;
    // Sanidade: dentro do Brasil (evita homônimo fora do país).
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -34 || lat > 6 || lon < -74 || lon > -34) {
      throw new RouteProviderError(ROUTE_PROVIDER_ERROR.NOT_FOUND, `place not found: ${text}`);
    }
    return store(key, { lat, lon, label: String(first.display_name || text) });
  }

  async function calculate({ origin, destination }) {
    const from = await geocode(origin);
    const to = await geocode(destination);
    const key = `route:${from.lon},${from.lat};${to.lon},${to.lat}`;
    const hit = cached(key);
    if (hit) return hit;
    const base = httpsBase(process.env.OSRM_BASE_URL, 'https://router.project-osrm.org');
    const coords = `${from.lon},${from.lat};${to.lon},${to.lat}`;
    const data = await externalGet(`${base}/route/v1/driving/${coords}`, { overview: 'false', steps: 'false' });
    const route = data && data.code === 'Ok' && Array.isArray(data.routes) ? data.routes[0] : null;
    if (!route || !Number.isFinite(Number(route.distance)) || !Number.isFinite(Number(route.duration))) {
      throw new RouteProviderError(ROUTE_PROVIDER_ERROR.NOT_FOUND, 'no route found');
    }
    return store(key, {
      provider: 'OpenStreetMap/OSRM',
      distance_km: Number(route.distance) / 1000,
      duration_minutes: Math.round(Number(route.duration) / 60),
      tolls_amount: null, // OSRM não traz pedágio — manual, nunca zero inventado
      truck_restrictions_status: 'UNAVAILABLE', // perfil carro, não caminhão
      attribution: ATTRIBUTION,
      resolved_origin: from.label,
      resolved_destination: to.label,
    });
  }

  return { name: 'osm', calculate, _cache: cache };
}

const osmRouteProvider = createOsmRouteProvider();

module.exports = { osmRouteProvider, createOsmRouteProvider, ATTRIBUTION };
