'use strict';

// openrouteservice (HeiGIT) — plano gratuito com chave (sem cartão):
// perfil driving-hgv (caminhão, respeita restrições mapeadas no OSM),
// geocodificação própria. Ativa sozinho quando ORS_API_KEY existe no servidor;
// sem chave, o gateway usa o provedor OSM público. Pedágio continua sem fonte
// gratuita confiável no Brasil: segue manual (null = desconhecido).

const { RouteProviderError, ROUTE_PROVIDER_ERROR } = require('./errors');
const { LIMITS } = require('../config');

const ATTRIBUTION = '© OpenStreetMap contributors (ODbL) · rota openrouteservice (caminhão)';

function apiKey() {
  return String(process.env.ORS_API_KEY || process.env.OPENROUTESERVICE_API_KEY || '').trim();
}
function baseUrl() {
  const raw = String(process.env.ORS_BASE_URL || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s]+$/i.test(raw) ? raw : 'https://api.openrouteservice.org';
}

function createOpenRouteServiceProvider(deps = {}) {
  const http = deps.http || null; // { get(url, config), post(url, body, config) } -> data
  async function client() {
    if (http) return http;
    const axios = require('axios');
    return {
      get: async (url, config) => (await axios.get(url, config)).data,
      post: async (url, body, config) => (await axios.post(url, body, config)).data,
    };
  }
  function mapError(err) {
    if (err instanceof RouteProviderError) return err;
    if (err && err.code === 'ECONNABORTED') return new RouteProviderError(ROUTE_PROVIDER_ERROR.TIMEOUT, 'ors timeout');
    const status = err && err.response && err.response.status;
    if (status === 429 || status === 403) return new RouteProviderError(ROUTE_PROVIDER_ERROR.RATE_LIMIT, 'ors quota');
    return new RouteProviderError(ROUTE_PROVIDER_ERROR.UPSTREAM_ERROR, `ors status ${status || 'unknown'}`);
  }

  async function geocode(c, key, text) {
    let data;
    try {
      data = await c.get(`${baseUrl()}/geocode/search`, {
        params: { api_key: key, text, 'boundary.country': 'BR', size: 1, lang: 'pt' },
        timeout: LIMITS.PROVIDER_TIMEOUT_MS,
      });
    } catch (err) { throw mapError(err); }
    const feature = data && Array.isArray(data.features) ? data.features[0] : null;
    const coords = feature && feature.geometry && feature.geometry.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) {
      throw new RouteProviderError(ROUTE_PROVIDER_ERROR.NOT_FOUND, `place not found: ${text}`);
    }
    return { lon: Number(coords[0]), lat: Number(coords[1]), label: String((feature.properties && feature.properties.label) || text) };
  }

  async function calculate({ origin, destination }) {
    const key = apiKey();
    if (!key) throw new RouteProviderError(ROUTE_PROVIDER_ERROR.NOT_CONFIGURED, 'missing ORS_API_KEY');
    const c = await client();
    const from = await geocode(c, key, origin);
    const to = await geocode(c, key, destination);
    let data;
    try {
      data = await c.post(`${baseUrl()}/v2/directions/driving-hgv`, {
        coordinates: [[from.lon, from.lat], [to.lon, to.lat]],
      }, {
        headers: { Authorization: key, 'Content-Type': 'application/json' },
        timeout: LIMITS.PROVIDER_TIMEOUT_MS,
      });
    } catch (err) { throw mapError(err); }
    const summary = data && Array.isArray(data.routes) && data.routes[0] && data.routes[0].summary;
    if (!summary || !Number.isFinite(Number(summary.distance)) || !Number.isFinite(Number(summary.duration))) {
      throw new RouteProviderError(ROUTE_PROVIDER_ERROR.NOT_FOUND, 'no hgv route found');
    }
    return {
      provider: 'openrouteservice (caminhão)',
      distance_km: Number(summary.distance) / 1000,
      duration_minutes: Math.round(Number(summary.duration) / 60),
      tolls_amount: null,
      truck_restrictions_status: 'HGV_PROFILE',
      attribution: ATTRIBUTION,
      resolved_origin: from.label,
      resolved_destination: to.label,
    };
  }

  return { name: 'ors', calculate };
}

const openRouteServiceProvider = createOpenRouteServiceProvider();

module.exports = { openRouteServiceProvider, createOpenRouteServiceProvider, hasOrsKey: () => Boolean(apiKey()) };
