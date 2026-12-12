// Diferenças de aparência do login por aparelho (tablet/celular) sobre a
// base do Computador. Vive no blob JSON de configurações — sem migration.
// Campos que um aparelho menor pode sobrescrever. Imagens (loginLogo/loginBg)
// ficam fora: são globais e pesadas (data URL) — por aparelho mudam só
// escala/posição. Só primitivos, para o endpoint público nunca vazar objeto
// arbitrário gravado no blob.
const LOGIN_DISPOSITIVO_CAMPOS = [
  'loginLogoScale', 'loginLogoY', 'loginLogoX', 'loginBgScale', 'loginBgY',
  'loginTemplate', 'footerText', 'contactPhone', 'contactEmail', 'footerColor',
  'footerOpacity', 'footerFontSize', 'footerBold', 'footerFontFamily', 'footerWidth',
  'footerHeight', 'inputBgColor', 'inputBorderColor', 'cardOpacity',
  'loginTitulo', 'loginSubtitulo', 'loginUsarTema', 'cardOffsetX', 'cardOffsetY'
];

function sanitizarLoginDispositivos(bruto) {
  const saida = {};
  if (!bruto || typeof bruto !== 'object') return saida;
  for (const aparelho of ['tablet', 'celular']) {
    const dif = bruto[aparelho];
    if (!dif || typeof dif !== 'object') continue;
    const parcial = {};
    for (const campo of LOGIN_DISPOSITIVO_CAMPOS) {
      const valor = dif[campo];
      if (['string', 'number', 'boolean'].includes(typeof valor)) {
        parcial[campo] = typeof valor === 'string' ? valor.slice(0, 500) : valor;
      }
    }
    if (Object.keys(parcial).length > 0) saida[aparelho] = parcial;
  }
  return saida;
}


module.exports = { sanitizarLoginDispositivos, LOGIN_DISPOSITIVO_CAMPOS };
