'use strict';

// Captura de incidentes (Observabilidade Fase 1): resposta 5xx ou lenta
// (acima de OBS_SLOW_MS, padrão 3000 ms) gera incidente sem bloquear a
// operação. Rotas de observabilidade/health ficam fora para não gerar ruído
// sobre si mesmas.

const { registrarIncidente } = require('../services/observabilidadeService');

const EXCLUDED_PREFIXES = ['/health', '/observabilidade', '/realtime'];

function limiarLentidaoMs(env = process.env) {
  const v = Number(env.OBS_SLOW_MS);
  return Number.isFinite(v) && v >= 100 ? v : 3000;
}

function deveCapturar(req, statusCode, durationMs, env = process.env) {
  const path = req.originalUrl ? req.originalUrl.split('?')[0] : req.path || '';
  if (EXCLUDED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return null;
  if (statusCode >= 500) return 'erro_5xx';
  if (durationMs >= limiarLentidaoMs(env)) return 'lentidao';
  return null;
}

function createIncidentCapture({ registrar = registrarIncidente, env = process.env } = {}) {
  return function incidentCapture(req, res, next) {
    const startedAt = Date.now();
    let responseBody;
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      responseBody = body;
      return originalJson(body);
    };
    res.on('finish', () => {
      try {
        const durationMs = Date.now() - startedAt;
        const kind = deveCapturar(req, res.statusCode, durationMs, env);
        if (!kind) return;
        const user = req.user || {};
        const correlation = req.correlation || {};
        const mensagem = kind === 'lentidao'
          ? `Resposta lenta: ${durationMs} ms (limiar ${limiarLentidaoMs(env)} ms).`
          : (responseBody && (responseBody.message || responseBody.error)) || `Erro ${res.statusCode} sem mensagem.`;
        Promise.resolve(registrar({
          kind,
          method: req.method,
          // Sem query string: pode carregar termo de busca/token e não é necessária ao diagnóstico.
          path: (req.originalUrl || req.path || '').split('?')[0],
          statusCode: res.statusCode,
          empresaId: req.empresa_id || user.empresa_id || null,
          actorUserId: user.uid || user.id || null,
          correlationId: correlation.correlation_id || correlation.request_id || null,
          message: mensagem,
          durationMs,
        })).catch(() => {});
      } catch (_) {
        // Fail-open: observabilidade nunca quebra a operação.
      }
    });
    return next();
  };
}

module.exports = { createIncidentCapture, deveCapturar, limiarLentidaoMs };
