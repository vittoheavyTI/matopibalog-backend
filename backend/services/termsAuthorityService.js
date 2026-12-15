// backend/services/termsAuthorityService.js
//
// Serviço centralizado de autoridade de termos obrigatórios (R1B-A).
// Determina de forma autoritativa e fail-closed se um usuário interno possui termos
// ativos obrigatórios pendentes de aceite.
//
// Invariantes:
// - Super-admin é isento de termos obrigatórios (sempre retorna { temPendentes: false, count: 0 }).
// - Carrega apenas 'id' de termos e 'termo_id' de termos_aceites (sem payload textual desnecessário).
// - Fail-closed: qualquer exceção, erro de query do Supabase ou cliente indisponível lança erro.

const { comCacheAutoridade } = require('./permissions/authorityCache');

// Timeout fail-fast (mesmo racional do sessionService): termos são
// fail-closed; abortar em 3s antecipa o 503 em vez de pendurar o login.
function comTimeoutAuth(query) {
  const bruto = Number(process.env.AUTH_DB_TIMEOUT_MS);
  const ms = Number.isFinite(bruto) && bruto > 0
    ? Math.min(10000, Math.max(1000, bruto)) : 3000;
  if (query && typeof query.abortSignal === 'function' && typeof AbortSignal !== 'undefined'
    && typeof AbortSignal.timeout === 'function') {
    return query.abortSignal(AbortSignal.timeout(ms));
  }
  return query;
}

function getSupabase(injected) {
  if (injected !== undefined) return injected;
  if (process.env.SUPABASE_SERVICE_KEY && process.env.SUPABASE_URL) {
    try {
      return require('../config/supabase');
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Verifica se um usuário possui termos obrigatórios pendentes.
 *
 * @param {Object} params
 * @param {string} params.usuarioId
 * @param {string} params.role
 * @param {boolean} [params.isSuperAdmin=false]
 * @param {Object} [params.supabaseClient]
 * @returns {Promise<{ temPendentes: boolean, count: number }>}
 */
async function verificarTermosObrigatoriosPendentesSemCache({
  usuarioId,
  role,
  isSuperAdmin = false,
  supabaseClient,
}) {
  if (isSuperAdmin === true) {
    return { temPendentes: false, count: 0 };
  }

  if (!usuarioId || typeof usuarioId !== 'string' || usuarioId.trim() === '') {
    throw new Error('usuarioId inválido ou ausente para verificação de termos');
  }
  if (!role || typeof role !== 'string' || role.trim() === '') {
    throw new Error('role inválido ou ausente para verificação de termos');
  }

  const client = getSupabase(supabaseClient);
  if (!client) {
    throw new Error('Cliente de autoridade indisponível para verificação de termos');
  }

  // Termos ativos e aceites do usuário são independentes: buscar em paralelo
  // (latência de login 2026-12-14 — cada round-trip ao Supabase custa centenas
  // de ms; em série, somavam). Seleciona APENAS ids (sem payload textual).
  const [resAtivos, resAceites] = await Promise.all([
    comTimeoutAuth(client
      .from('termos')
      .select('id')
      .eq('ativo', true)
      .contains('obrigatorio_para', [role])),
    comTimeoutAuth(client
      .from('termos_aceites')
      .select('termo_id')
      .eq('usuario_id', usuarioId)),
  ]);

  if (resAtivos.error) {
    throw new Error(resAtivos.error.message || 'Erro ao consultar termos ativos');
  }
  if (resAceites.error) {
    throw new Error(resAceites.error.message || 'Erro ao consultar aceites de termos');
  }

  const ativos = resAtivos.data;
  const aceites = resAceites.data;
  if (!ativos || ativos.length === 0) {
    return { temPendentes: false, count: 0 };
  }

  const idsAtivos = ativos.map((t) => t.id);

  const aceitosSet = new Set((aceites || []).map((a) => a.termo_id));
  const pendentesCount = idsAtivos.filter((id) => !aceitosSet.has(id)).length;

  return {
    temPendentes: pendentesCount > 0,
    count: pendentesCount,
  };
}

/**
 * Cache de autoridade (TTL curto) só quando o chamador de produção pede
 * (`cache: true`); testes e clientes injetados seguem sem cache. Erro
 * nunca é cacheado — fail-closed preservado.
 */
async function verificarTermosObrigatoriosPendentes(params = {}) {
  const { cache, ...resto } = params;
  if (cache !== true || resto.isSuperAdmin === true) {
    return verificarTermosObrigatoriosPendentesSemCache(resto);
  }
  return comCacheAutoridade(
    `termos:${resto.usuarioId}:${resto.role}`,
    () => verificarTermosObrigatoriosPendentesSemCache(resto)
  );
}

module.exports = {
  verificarTermosObrigatoriosPendentes,
};
