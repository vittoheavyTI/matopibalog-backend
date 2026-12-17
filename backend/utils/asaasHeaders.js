// backend/utils/asaasHeaders.js
// Headers canônicos de toda chamada HTTP ao Asaas (legado sandbox e teste de
// conexão). O runbook de go-live exige User-Agent explícito em todo provider
// Asaas; o motor 3A-2 já o enviava via asaasProviderSafety, mas as rotas e
// serviços legados montavam headers sem ele. Centralizar aqui evita divergência.

const { userAgentFor } = require('../services/billing/asaasProviderSafety');

function headersAsaas(apiKey, environment = 'sandbox') {
  return {
    access_token: apiKey,
    'Content-Type': 'application/json',
    'User-Agent': userAgentFor(environment),
  };
}

module.exports = { headersAsaas };
