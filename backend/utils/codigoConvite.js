const crypto = require('crypto');

// Código da empresa (convite do motorista): MATO-XXXXXX.
// É credencial de vínculo — geração com CSPRNG, nunca Math.random.
const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function gerarCodigoConvite() {
  let codigo = 'MATO-';
  for (let i = 0; i < 6; i++) {
    codigo += CHARS.charAt(crypto.randomInt(CHARS.length));
  }
  return codigo;
}

// Comparação tolerante: caixa, espaços e traços não importam.
// 'mato-a1b2c3', ' MATO A1B2C3 ', 'MATOA1B2C3' → 'MATOA1B2C3'.
function normalizarCodigoConvite(valor) {
  return String(valor || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

module.exports = { gerarCodigoConvite, normalizarCodigoConvite };
