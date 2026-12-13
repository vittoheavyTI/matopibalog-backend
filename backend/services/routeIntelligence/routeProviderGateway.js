'use strict';

// RouteProviderGateway — ponto único de acesso ao provedor de rotas. Seleciona pelo
// modo e expõe contrato estável e provider-agnostic. Não importa supabase.
// calculate({ origin, destination }) → resultado normalizado ou RouteProviderError.

const { MODES, resolveMode } = require('./config');
const { disabledRouteProvider } = require('./providers/disabledRouteProvider');
const { fakeRouteProvider } = require('./providers/fakeRouteProvider');
const { httpRouteProvider } = require('./providers/httpRouteProvider');
const { osmRouteProvider } = require('./providers/osmRouteProvider');
const { openRouteServiceProvider, hasOrsKey } = require('./providers/openRouteServiceProvider');

function selectProvider(mode = resolveMode()) {
  switch (mode) {
    case MODES.FAKE: return fakeRouteProvider;
    case MODES.HTTP: return httpRouteProvider;
    case MODES.ORS: return openRouteServiceProvider;
    case MODES.OSM:
      // Upgrade automático sem mudar a tela: chave gratuita do
      // openrouteservice presente → perfil caminhão; senão OSM público.
      return hasOrsKey() ? openRouteServiceProvider : osmRouteProvider;
    default: return disabledRouteProvider;
  }
}

async function calculate(input, { mode } = {}) {
  return selectProvider(mode || resolveMode()).calculate(input);
}

module.exports = { selectProvider, calculate, fakeRouteProvider };
