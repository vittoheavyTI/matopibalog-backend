'use strict';

// Auditoria global de ações de operador (regra §12 de docs/agents/AGENTS.md).
//
// Toda requisição que altera estado (POST/PUT/PATCH/DELETE) fora de /auth
// gera um registro append-only em public.operator_audit_events com quem,
// quando, empresa, ação, entidade, motivo (quando informado), payload
// sanitizado da requisição, resposta sanitizada, status, IP, user-agent e
// IDs de correlação. Handlers de domínio podem enriquecer com
// req.auditContext = { entityType, entityId, action, reason, before, after }
// para registrar antes/depois reais; sem isso, before_snapshot fica nulo e
// o payload/resposta são a evidência (limite documentado, nunca inventado).
//
// Fail-open por desenho: auditoria nunca derruba nem atrasa a operação.
// Antes da migration 092 ser aplicada, o insert falha, é logado uma vez e
// a operação segue normalmente.

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXCLUDED_PREFIXES = ['/auth', '/health', '/realtime'];
// Inclui também as chaves reais dos payloads: `pass` (SMTP em Integrações),
// `codigo_convite`, `chave` genérica e credenciais — auditoria é evidência
// operacional, não cofre de segredo nem cópia de documento (LGPD).
const SENSITIVE_KEY = /(senha|password|passwd|^pass$|token|secret|authorization|cookie|api[_-]?key|refresh|otp|codigo_verificacao|codigo_convite|chave|credential|credencial|private|certificado|assinatura_eletronica|cpf|cnpj|documento|pix|dados[_-]?bancarios|conta[_-]?bancaria|agencia|iban|cartao|card[_-]?number|cvv|qr|pairing|corpo|whatsapp|jid|telefone|links)/i;
const MAX_JSON_CHARS = 20000;
const MAX_DEPTH = 6;

let warnedMissingTable = false;

function sanitize(value, depth = 0) {
  if (value == null) return value;
  if (depth > MAX_DEPTH) return '[profundidade máxima]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redigido]' : sanitize(val, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value) || /wa\.me\//i.test(value)) return '[redigido]';
    if (value.length > 2000) return `${value.slice(0, 2000)}…[truncado]`;
  }
  return value;
}

function boundedJson(value) {
  if (value === undefined) return null;
  const clean = sanitize(value);
  const text = JSON.stringify(clean);
  if (text && text.length > MAX_JSON_CHARS) {
    return { _truncado: true, preview: text.slice(0, MAX_JSON_CHARS) };
  }
  return clean;
}

function actionFromMethod(method, path) {
  if (method === 'DELETE' || /(cancel|arquiv|encerr|remov|exclu|end$)/i.test(path)) return 'cancel_or_archive';
  if (method === 'POST') return 'create_or_action';
  return 'update';
}

function entityFromPath(path) {
  const parts = String(path || '').split('/').filter(Boolean);
  const moduleName = parts[0] || 'desconhecido';
  const idLike = parts.find((p) => /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(p) || /^\d+$/.test(p));
  return { moduleName, entityId: idLike || null };
}

function reasonFrom(req) {
  const ctx = req.auditContext || {};
  if (ctx.reason) return String(ctx.reason).slice(0, 1000);
  const body = req.body || {};
  const raw = body.motivo || body.reason || body.justificativa || body.motivo_cancelamento;
  return raw ? String(raw).slice(0, 1000) : null;
}

function buildAuditEvent(req, res, responseBody, startedAt) {
  const user = req.user || {};
  const ctx = req.auditContext || {};
  const path = req.originalUrl ? req.originalUrl.split('?')[0] : req.path;
  const { moduleName, entityId } = entityFromPath(path);
  const correlation = req.correlation || {};
  return {
    empresa_id: req.empresa_id || user.empresa_id || ctx.empresaId || null,
    actor_user_id: user.uid || user.id || user.sub || null,
    actor_name: user.nome || user.name || null,
    actor_role: user.role || user.tipo || null,
    is_super_admin: user.is_super_admin === true,
    action: ctx.action || actionFromMethod(req.method, path),
    module: ctx.module || moduleName,
    entity_type: ctx.entityType || moduleName,
    entity_id: ctx.entityId ? String(ctx.entityId) : entityId,
    method: req.method,
    path,
    status_code: res.statusCode,
    success: res.statusCode >= 200 && res.statusCode < 400,
    reason: reasonFrom(req),
    before_snapshot: boundedJson(ctx.before),
    after_snapshot: boundedJson(ctx.after !== undefined ? ctx.after : responseBody),
    request_payload: boundedJson(req.body),
    ip: req.ip || null,
    user_agent: req.headers ? String(req.headers['user-agent'] || '').slice(0, 500) || null : null,
    request_id: correlation.request_id || null,
    correlation_id: correlation.correlation_id || null,
    duration_ms: Math.max(0, Date.now() - startedAt),
  };
}

function shouldAudit(req) {
  if (!MUTATING.has(req.method)) return false;
  const path = req.originalUrl ? req.originalUrl.split('?')[0] : req.path || '';
  return !EXCLUDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function createOperatorAudit({ supabase, logger = console } = {}) {
  return function operatorAudit(req, res, next) {
    if (!shouldAudit(req)) return next();
    const startedAt = Date.now();
    let responseBody;
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      responseBody = body;
      return originalJson(body);
    };
    res.on('finish', () => {
      try {
        const event = buildAuditEvent(req, res, responseBody, startedAt);
        const client = supabase || require('../config/supabase');
        Promise.resolve(client.from('operator_audit_events').insert(event))
          .then(({ error }) => {
            if (error && !warnedMissingTable) {
              warnedMissingTable = true;
              logger.warn('[operator-audit] insert falhou (migration 092 aplicada?):', error.message || error);
            }
          })
          .catch((err) => {
            if (!warnedMissingTable) {
              warnedMissingTable = true;
              logger.warn('[operator-audit] insert falhou:', err && err.message);
            }
          });
      } catch (err) {
        logger.warn('[operator-audit] erro ao montar evento:', err && err.message);
      }
    });
    return next();
  };
}

module.exports = {
  createOperatorAudit,
  buildAuditEvent,
  shouldAudit,
  sanitize,
  boundedJson,
  actionFromMethod,
};
