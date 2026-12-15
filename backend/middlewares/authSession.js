// backend/middlewares/authSession.js — middleware de auth SEC-1 (compatível/estrito).
//
// CLASSIFICAÇÃO IRREVERSÍVEL do token, ANTES da autorização:
//   LEGACY  — sem token_use e sem sid; aceito só quando o modo permite legado.
//   SESSION — token_use=access E sid presente; exige verificação + sessão válida.
//   INVALID — claims de sessão PARCIAIS/incoerentes (sid sem token_use, token_use
//             sem sid, token_use != access) ou assinatura/sessão inválidas.
//
// REGRA ABSOLUTA: um token que APARENTA ser de sessão (tem sid/token_use) NUNCA cai
// para a validação legada. Se falhar como sessão, é INVÁLIDO — sem downgrade.
//
// FAIL-CLOSED: indisponibilidade do lookup de sessão → 503 (nunca "válido" nem legado).
// Consome authConfig (authMode/flags) e o sessionService (validação de sessão).

const jwt = require('jsonwebtoken');
const crypto = require('../services/auth/authCrypto');
const { SessionDependencyUnavailable, SessionInvalid } = require('../services/auth/authErrors');
const { comCacheAutoridade } = require('../services/permissions/authorityCache');

/** Classificação por claims (payload NÃO-verificado — só para roteamento). */
function classificarPorClaims(payload) {
  const p = payload || {};
  const temSid = typeof p.sid === 'string' && p.sid.length > 0;
  const temTokenUse = Object.prototype.hasOwnProperty.call(p, 'token_use');
  const temAccess = p.token_use === 'access';
  // Nenhuma claim nova → candidato a legado.
  if (!temSid && !temTokenUse) return { kind: 'legacy' };
  // Session bem-formado.
  if (temSid && temAccess) return { kind: 'session' };
  // Qualquer combinação parcial/incoerente (sid sem access, token_use sem sid, use!=access).
  return { kind: 'invalid', reason: 'claims de sessão parciais/incoerentes' };
}

function lerToken(req) {
  const auth = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (req.cookies && req.cookies.token) return req.cookies.token;
  return null;
}

function verificarLegacy(token, cfg) {
  // Legado não tem iss/aud; ainda assim fixamos o algoritmo (evita alg confusion).
  return jwt.verify(token, cfg.getJwtSecret(), { algorithms: ['HS256'] });
}

function legadoAlemDoCutoff(cfg) {
  if (!cfg.legacyCutoff) return false;
  const t = Date.parse(cfg.legacyCutoff);
  return !Number.isNaN(t) && Date.now() > t;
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

function rotaIsentaSenhaTemporaria(req) {
  const method = req.method ? req.method.toUpperCase() : '';
  const rawPath = (req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const urlPath = rawPath || '/';

  // C2: Isenções mínimas explícitas estritas (contrato exato de rotas montadas em produção).
  // Sem aliases genéricos de raiz (/me, /logout, etc.) e sem wildcards em 'aceitar'.
  // 1. GET /auth/me
  if (method === 'GET' && urlPath === '/auth/me') return true;
  // 2. POST /auth/trocar-senha
  if (method === 'POST' && urlPath === '/auth/trocar-senha') return true;
  // 3. POST /auth/logout
  if (method === 'POST' && urlPath === '/auth/logout') return true;
  // 4. POST /auth/logout-all
  if (method === 'POST' && urlPath === '/auth/logout-all') return true;
  // 5. GET /auth/sessions
  if (method === 'GET' && urlPath === '/auth/sessions') return true;
  // 6. DELETE /auth/sessions/:id
  if (method === 'DELETE' && /^\/auth\/sessions\/[^/]+$/.test(urlPath)) return true;
  // 7. GET /termos/pendentes
  if (method === 'GET' && urlPath === '/termos/pendentes') return true;
  // 8. POST /termos/:id/aceitar
  if (method === 'POST' && /^\/termos\/[^/]+\/aceitar$/.test(urlPath)) return true;

  return false;
}

function aplicarGateSenhaTemporaria(req, res, next) {
  if (req.user && req.user.senha_temporaria === true && !rotaIsentaSenhaTemporaria(req)) {
    return res.status(403).json({
      error: 'PasswordChangeRequired',
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Troca de senha obrigatória pendente.',
    });
  }
  return next();
}

/**
 * R1B-A: Isenções estritas do gate de termos obrigatórios.
 * Compartilha o contrato exato das 8 rotas de recuperação montadas em produção.
 */
function rotaIsentaTermosObrigatorios(req) {
  const method = req.method ? req.method.toUpperCase() : '';
  const rawPath = (req.originalUrl || req.url || req.path || '').split('?')[0].replace(/\/+$/, '');
  const urlPath = rawPath || '/';

  // 1. GET /auth/me
  if (method === 'GET' && urlPath === '/auth/me') return true;
  // 2. POST /auth/trocar-senha
  if (method === 'POST' && urlPath === '/auth/trocar-senha') return true;
  // 3. POST /auth/logout
  if (method === 'POST' && urlPath === '/auth/logout') return true;
  // 4. POST /auth/logout-all
  if (method === 'POST' && urlPath === '/auth/logout-all') return true;
  // 5. GET /auth/sessions
  if (method === 'GET' && urlPath === '/auth/sessions') return true;
  // 6. DELETE /auth/sessions/:id (posição exata de parâmetro)
  if (method === 'DELETE' && /^\/auth\/sessions\/[^/]+$/.test(urlPath)) return true;
  // 7. GET /termos/pendentes
  if (method === 'GET' && urlPath === '/termos/pendentes') return true;
  // 8. POST /termos/:id/aceitar (posição exata de parâmetro)
  if (method === 'POST' && /^\/termos\/[^/]+\/aceitar$/.test(urlPath)) return true;

  return false;
}

/**
 * R1B-A: Gate autoritativo de termos obrigatórios pendentes.
 * Bloqueia usuários com termos obrigatórios ativos não aceitos em rotas de negócio.
 * Fail-closed: se a consulta de autoridade falhar/der erro → 503.
 */
async function aplicarGateTermosObrigatorios(req, res, next, { termsAuthorityService: injectedTermsService, supabase: supabaseParam, authorityCache = false } = {}) {
  if (!req.user) return next();

  // Super-admin é isento de termos obrigatórios de negócio
  if (req.user.is_super_admin === true) {
    return next();
  }

  // Rotas estritamente isentas para recuperação / autenticação / aceite
  if (rotaIsentaTermosObrigatorios(req)) {
    return next();
  }

  const termsService = injectedTermsService || require('../services/termsAuthorityService');
  const usuarioId = req.user.uid || req.user.id || req.user.sub;
  const role = req.user.role || req.user.tipo;

  let resultado;
  try {
    resultado = await termsService.verificarTermosObrigatoriosPendentes({
      usuarioId,
      role,
      isSuperAdmin: req.user.is_super_admin === true,
      supabaseClient: supabaseParam,
      // Cache só na fiação de produção e sem serviço injetado (testes).
      cache: authorityCache === true && !injectedTermsService,
    });
  } catch (err) {
    return res.status(503).json({
      error: 'SessionDependencyUnavailable',
      code: 'AUTH_DEPENDENCY_UNAVAILABLE',
      message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.',
    });
  }

  if (resultado && resultado.temPendentes === true) {
    return res.status(403).json({
      error: 'TermsAcceptanceRequired',
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      message: 'Aceite dos termos obrigatórios pendente.',
    });
  }

  return next();
}

/**
 * Factory do middleware. deps: { cfg (authConfig), sessionService, supabase, termsAuthorityService }.
 * Retorna um middleware Express assíncrono que popula req.user (fonte confiável) e
 * req.authKind ('legacy'|'session').
 */
function criarVerifyTokenSec1({ cfg, sessionService, supabase: supabaseParam, termsAuthorityService: injectedTermsService, authorityCache = false }) {
  if (!cfg) throw new Error('cfg obrigatório');
  return async function verifyTokenSec1(req, res, next) {
    const token = lerToken(req);
    if (!token) return res.status(401).json({ message: 'Token não fornecido.' });

    const decoded = crypto.decodificarSemVerificar(token);
    const { kind } = classificarPorClaims(decoded && decoded.payload);

    // ── SESSION ────────────────────────────────────────────────────────────
    if (kind === 'session') {
      // Sessões desligadas: token de sessão não é validável → INVÁLIDO, sem downgrade,
      // sem consultar tabelas 062 (preserva o modo legado puro).
      if (!cfg.sessionsEnabled || !sessionService) {
        return res.status(401).json({ error: 'Token inválido ou expirado.' });
      }
      let verificado;
      try {
        verificado = crypto.verificarAccessTokenAssinatura(token, cfg);
      } catch {
        return res.status(401).json({ error: 'Token inválido ou expirado.' }); // NÃO tenta legado
      }
      try {
        req.user = await sessionService.validarSessaoParaAcesso({ sid: verificado.sid, uid: verificado.uid || verificado.sub });
        req.authKind = 'session';
        return aplicarGateSenhaTemporaria(req, res, () =>
          aplicarGateTermosObrigatorios(req, res, next, {
            termsAuthorityService: injectedTermsService,
            supabase: supabaseParam,
            authorityCache,
          })
        );
      } catch (e) {
        const status = (e && e.httpStatus) || 401;
        const corpo = (e && typeof e.toPublic === 'function') ? e.toPublic() : { error: 'Token inválido ou expirado.' };
        return res.status(status).json(corpo);
      }
    }

    // ── LEGACY ─────────────────────────────────────────────────────────────
    if (kind === 'legacy') {
      if (!cfg.allowLegacy || legadoAlemDoCutoff(cfg)) {
        return res.status(401).json({ error: 'Token inválido ou expirado.' }); // modo estrito / pós-cutoff
      }
      try {
        req.user = verificarLegacy(token, cfg);
        req.authKind = 'legacy';
      } catch {
        // Mantém o 403 do comportamento legado atual (o cliente trata como sessão expirada).
        return res.status(403).json({ error: 'Token inválido ou expirado.' });
      }

      // R1A/R1B-A: Para tokens legados no modo compatível, a autoridade de
      // usuarios (role, is_super_admin, senha_temporaria) DEVE ser resolvida fail-closed
      // do banco de dados antes de autorizar qualquer acesso comum de negócio.
      const uid = req.user && (req.user.uid || req.user.id || req.user.sub);
      if (!uid || typeof uid !== 'string' || uid.trim() === '') {
        const err = new SessionInvalid('uid ausente ou incoerente no token legado');
        return res.status(err.httpStatus).json(err.toPublic());
      }

      const client = getSupabase(supabaseParam);
      if (!client) {
        const err = new SessionDependencyUnavailable('cliente de autoridade indisponível para validação de legado');
        return res.status(err.httpStatus).json(err.toPublic());
      }

      let uDb;
      try {
        const carregarUsuarioLegado = async () => {
          const resposta = await client
            .from('usuarios')
            .select('id, tipo, status, is_super_admin, empresa_id, senha_temporaria, permission_template_id, permissoes, empresas!usuarios_empresa_id_fkey(tipo)')
            .eq('id', uid)
            .maybeSingle();
          if (resposta && resposta.error) throw resposta.error;
          if (!resposta || !resposta.data) throw new SessionInvalid('usuario não encontrado na base de dados');
          return resposta.data;
        };
        // Cache de autoridade (TTL curto) só na fiação de produção e sem
        // cliente injetado; erro/ausência nunca entra no cache.
        uDb = authorityCache === true && supabaseParam === undefined
          ? await comCacheAutoridade(`legado:${uid}`, carregarUsuarioLegado)
          : await carregarUsuarioLegado();
      } catch (errQuery) {
        if (errQuery instanceof SessionInvalid) {
          return res.status(errQuery.httpStatus).json(errQuery.toPublic());
        }
        const err = new SessionDependencyUnavailable(errQuery && errQuery.message);
        return res.status(err.httpStatus).json(err.toPublic());
      }

      req.user.role = uDb.tipo || req.user.role;
      req.user.is_super_admin = uDb.is_super_admin === true;
      req.user.senha_temporaria = uDb.senha_temporaria === true;
      req.user.empresa_id = uDb.empresa_id || null;
      req.user._empresa_autoritativa = true;
      req.user._status = uDb.status;
      req.user._permission_template_id = uDb.permission_template_id || null;
      req.user._permissoes = uDb.permissoes || null;
      req.user._empresa_tipo = (Array.isArray(uDb.empresas) ? uDb.empresas[0]?.tipo : uDb.empresas?.tipo) || null;
      return aplicarGateSenhaTemporaria(req, res, () =>
        aplicarGateTermosObrigatorios(req, res, next, {
          termsAuthorityService: injectedTermsService,
          supabase: supabaseParam,
          authorityCache,
        })
      );
    }

    // ── INVALID ────────────────────────────────────────────────────────────
    return res.status(401).json({ error: 'Token inválido ou expirado.' });
  };
}

module.exports = {
  criarVerifyTokenSec1,
  classificarPorClaims,
  rotaIsentaSenhaTemporaria,
  aplicarGateSenhaTemporaria,
  rotaIsentaTermosObrigatorios,
  aplicarGateTermosObrigatorios,
};
