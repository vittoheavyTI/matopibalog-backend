const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');

function criarRefreshLimiter({ windowMs = 15 * 60 * 1000, max = 30 } = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Muitas tentativas de renovacao de sessao. Tente novamente em alguns minutos.' },
  });
}

// Limite dos endpoints públicos que disparam e-mail (esqueceu-senha e
// reenvio de confirmação): anti-spam/enumeração por IP + e-mail NORMALIZADO
// (trim/caixa baixa) — variar caixa/espaço não cria balde novo. O corpo já
// foi parseado (express.json) e validado/normalizado pelo schema quando a
// rota roda; aqui normalizamos de novo porque o limiter monta antes dela.
function chaveEmailPublico(req) {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  return `${ipKeyGenerator(req.ip)}:${email}`;
}

function criarEmailPublicoLimiter({ windowMs = 15 * 60 * 1000, max = 5 } = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: chaveEmailPublico,
    message: { message: 'Muitas solicitações. Aguarde alguns minutos e tente novamente.' },
  });
}

module.exports = { criarRefreshLimiter, criarEmailPublicoLimiter, chaveEmailPublico };
