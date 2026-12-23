'use strict';

// Id de rota/query que não é UUID ('None', 'null', 'undefined', texto livre)
// nunca deve chegar a uma coluna uuid do Postgres: lá vira 22P02 e, sem
// mapeamento, 500. Validação na borda devolve 400 acionável; UUID válido
// porém inexistente/fora da fronteira continua 404 nos serviços.
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function idUuidValido(v) {
  return typeof v === 'string' && UUID_RE.test(v.trim());
}

// Middleware de router.param: uso router.param('id', validarParamId).
function validarParamId(req, res, next, valor) {
  if (idUuidValido(valor)) return next();
  return res.status(400).json({
    message: 'Identificador inválido.',
    code: 'identificador_invalido',
  });
}

module.exports = { idUuidValido, validarParamId };
