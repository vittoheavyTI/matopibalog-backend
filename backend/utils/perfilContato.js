'use strict';
// Perfil do usuario: telefone e celular sao campos distintos na tela.
// A coluna `celular` nao existia em `usuarios` (so `telefone`), e o PATCH
// /auth/me inteiro falhava no PostgREST. Migration 119 cria a coluna; este
// modulo valida/normaliza e define o numero de WhatsApp (celular valido
// tem preferencia sobre telefone).
function digitos(valor) { return String(valor || '').replace(/\D/g, '').replace(/^0+/, ''); }
function numeroBR(valor) {
  let d = digitos(valor);
  if ((d.length === 10 || d.length === 11) && !d.startsWith('55')) d = `55${d}`;
  if (!/^55[1-9]\d\d{8,9}$/.test(d)) return null;
  const assinante = d.slice(4);
  return (assinante.length === 8 || assinante.startsWith('9')) ? d : null;
}
function telefoneWhatsApp(usuario = {}) {
  return numeroBR(usuario.celular) || numeroBR(usuario.telefone);
}
const LIMITES = { telefone: 30, celular: 30, cep: 12, endereco: 240, bairro: 120, cidade: 120 };
function sanitizarPerfil(body = {}) {
  const update = {}; const erros = [];
  for (const campo of Object.keys(LIMITES)) {
    if (body[campo] === undefined) continue;
    if (body[campo] !== null && typeof body[campo] !== 'string') { erros.push(`Campo ${campo} invalido.`); continue; }
    const valor = String(body[campo] || '').trim().slice(0, LIMITES[campo]);
    if ((campo === 'telefone' || campo === 'celular') && valor && !numeroBR(valor)) {
      erros.push(campo === 'celular' ? 'Informe um celular valido com DDD.' : 'Informe um telefone valido com DDD.');
      continue;
    }
    if (campo === 'cep' && valor && digitos(valor).length !== 8) { erros.push('Informe um CEP valido com 8 digitos.'); continue; }
    update[campo] = valor || null;
  }
  return { update, erros };
}
module.exports = { numeroBR, telefoneWhatsApp, sanitizarPerfil };
