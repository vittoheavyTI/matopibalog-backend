'use strict';
const crypto = require('crypto');
const CANAIS = ['whatsapp', 'teams', 'email'];
function normalizarTelefoneBR(valor) {
  let d = String(valor || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  if ((d.length === 10 || d.length === 11) && !d.startsWith('55')) d = `55${d}`;
  if (!/^55\d{10,11}$/.test(d)) return null;
  return d;
}
function mascararTelefone(valor) {
  const d = normalizarTelefoneBR(valor); if (!d) return null;
  return `+55 (${d.slice(2, 4)}) *****-${d.slice(-4)}`;
}
function hashTelefone(valor, segredo = process.env.CONVERSAS_TELEFONE_HASH_SECRET || process.env.JWT_SECRET || 'matopiba-conversas-sem-segredo') {
  const d = normalizarTelefoneBR(valor); if (!d) return null;
  return crypto.createHmac('sha256', segredo).update(d).digest('hex');
}
function canalPreferido({ usuario, empresa } = {}) {
  if (CANAIS.includes(usuario?.canal_preferido)) return usuario.canal_preferido;
  if (CANAIS.includes(empresa?.canal_preferido)) return empresa.canal_preferido;
  return 'whatsapp';
}
function linksContatoConversas({ telefone, email, teamsUpn, assunto } = {}) {
  const numero = normalizarTelefoneBR(telefone);
  const teamsId = String(teamsUpn || email || '').trim();
  return {
    whatsapp: numero ? `https://wa.me/${numero}?text=${encodeURIComponent(`Olá! Sou do suporte Matopiba Log sobre o chamado ${assunto || ''}.`)}` : null,
    teams: teamsId ? `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(teamsId)}` : null,
  };
}
function servicoAtivo(servico, agora = new Date()) {
  if (!servico || !['teste', 'ativo'].includes(servico.status)) return false;
  if (servico.vigencia_inicio && new Date(servico.vigencia_inicio) > agora) return false;
  if (servico.vigencia_fim && new Date(servico.vigencia_fim) <= agora) return false;
  return true;
}
function podeEnviar({ escopo, servico, canal } = {}) {
  if (!canal || canal.status !== 'conectado') return { ok: false, codigo: 'canal_desconectado' };
  if (escopo === 'empresa' && !servicoAtivo(servico)) return { ok: false, codigo: 'servico_nao_contratado' };
  return { ok: true };
}
function ehOptout(texto) {
  return /^\s*(sair|parar|cancelar|remover|stop)\s*$/i.test(String(texto || ''));
}
function elegibilidadeCampanha({ usuario, optouts = [] } = {}) {
  if (!usuario?.conversas_consentimento_em) return { ok: false, status: 'bloqueado_sem_consentimento' };
  if (usuario.conversas_optout_em || optouts.some((o) => ['campanhas', 'tudo'].includes(o.escopo))) return { ok: false, status: 'bloqueado_optout' };
  if (!require('../utils/perfilContato').telefoneWhatsApp(usuario)) return { ok: false, status: 'bloqueado_sem_consentimento' };
  return { ok: true, status: 'elegivel' };
}
module.exports = { CANAIS, normalizarTelefoneBR, mascararTelefone, hashTelefone, canalPreferido, linksContatoConversas, servicoAtivo, podeEnviar, ehOptout, elegibilidadeCampanha };
