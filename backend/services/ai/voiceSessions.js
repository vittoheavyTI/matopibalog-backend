'use strict';

// Sessões de voz em memória (estrutura, sem migration).
//
// Limites honestos desta etapa: o registro vive no processo do backend —
// reinicia no deploy e não é compartilhado entre instâncias. Serve para o
// contrato app/plataforma e para a quota diária de sessões enquanto a voz
// está fechada/em piloto; antes de abrir para valer, persistir (tabela ou
// Redis) junto com duração/custo/transcrição resumida e auditoria.
// Nenhum token de provedor é criado ou guardado aqui.

const crypto = require('crypto');

const sessoes = new Map(); // session_id -> registro

function chaveDia(data) {
  return data.toISOString().slice(0, 10); // dia UTC
}

function limparExpiradas(agora) {
  for (const [id, s] of sessoes) {
    // Mantém encerradas por 1h para o encerramento repetido ser idempotente.
    const limite = s.encerrada_em ? s.encerrada_em.getTime() + 60 * 60 * 1000 : s.expira_em.getTime();
    if (agora.getTime() > limite) sessoes.delete(id);
  }
}

function contarSessoesHoje(empresaId, agora = new Date()) {
  limparExpiradas(agora);
  const dia = chaveDia(agora);
  let total = 0;
  for (const s of sessoes.values()) {
    if (String(s.empresa_id) === String(empresaId) && chaveDia(s.criada_em) === dia) total += 1;
  }
  return total;
}

function criarSessaoVoz({ empresaId, userId, duracaoMaxMinutos, agora = new Date() }) {
  limparExpiradas(agora);
  const duracao = Math.max(1, Math.floor(Number(duracaoMaxMinutos) || 10));
  const registro = {
    session_id: crypto.randomUUID(),
    empresa_id: empresaId ?? null,
    user_id: userId ?? null,
    criada_em: agora,
    expira_em: new Date(agora.getTime() + duracao * 60 * 1000),
    encerrada_em: null,
    motivo_encerramento: null,
  };
  sessoes.set(registro.session_id, registro);
  return registro;
}

// Idempotente: encerrar de novo (ou uma sessão já limpa/expirada) não é erro.
// Sessão de outra empresa não é confirmada (retorna encontrada=false e a rota
// responde 404, sem vazar existência entre tenants).
function encerrarSessaoVoz({ sessionId, empresaId, motivo = null, agora = new Date() }) {
  limparExpiradas(agora);
  const registro = sessoes.get(String(sessionId || ''));
  if (!registro) return { encontrada: false, ja_encerrada: true, registro: null };
  if (empresaId !== null && empresaId !== undefined && String(registro.empresa_id) !== String(empresaId)) {
    return { encontrada: false, ja_encerrada: false, registro: null, outro_tenant: true };
  }
  if (registro.encerrada_em) return { encontrada: true, ja_encerrada: true, registro };
  registro.encerrada_em = agora;
  registro.motivo_encerramento = typeof motivo === 'string' && motivo.trim() ? motivo.trim().slice(0, 80) : 'usuario';
  return { encontrada: true, ja_encerrada: false, registro };
}

module.exports = { criarSessaoVoz, encerrarSessaoVoz, contarSessoesHoje };
