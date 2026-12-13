'use strict';

// Route Intelligence — configuração provider-agnostic.
//
//   ROUTE_PROVIDER_MODE = osm (padrão) | ors | http | fake | disabled
//     osm      → OpenStreetMap gratuito (Nominatim + OSRM, sem chave/gasto).
//                Se ORS_API_KEY existir, usa openrouteservice (caminhão).
//     ors      → openrouteservice perfil caminhão; exige ORS_API_KEY gratuita.
//     http     → adapter HTTP genérico; exige ROUTE_PROVIDER_URL.
//     fake     → determinístico (testes/dev), sem rede.
//     disabled → nenhum provedor externo; entrada MANUAL continua funcionando.
//
// Pedágio não tem fonte gratuita confiável no Brasil: em todos os modos é
// manual (null = desconhecido, nunca zero). Ver ROUTE_INTELLIGENCE_V1.md.

const MODES = Object.freeze({ DISABLED: 'disabled', FAKE: 'fake', HTTP: 'http', OSM: 'osm', ORS: 'ors' });

const LIMITS = Object.freeze({
  MAX_TEXT: 240,           // origem/destino texto
  MAX_DISTANCE_KM: 100000, // teto sanidade
  MAX_CONSUMPTION: 100,    // km/L
  MAX_FUEL_PRICE: 100,     // R$/L
  PROVIDER_TIMEOUT_MS: 8000,
});

function resolveMode() {
  const raw = String(process.env.ROUTE_PROVIDER_MODE || '').trim().toLowerCase();
  if (raw === MODES.DISABLED) return MODES.DISABLED;
  if (raw === MODES.FAKE) return MODES.FAKE;
  if (raw === MODES.HTTP) return MODES.HTTP;
  if (raw === MODES.ORS) return MODES.ORS;
  return MODES.OSM; // padrão: estimativa automática gratuita ligada
}

function providerAvailable(mode = resolveMode()) {
  if (mode === MODES.OSM || mode === MODES.FAKE) return true;
  if (mode === MODES.ORS) return Boolean(process.env.ORS_API_KEY || process.env.OPENROUTESERVICE_API_KEY);
  if (mode === MODES.HTTP) return Boolean(process.env.ROUTE_PROVIDER_URL);
  return false;
}

module.exports = { MODES, LIMITS, resolveMode, providerAvailable };
