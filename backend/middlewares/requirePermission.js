// requirePermission.js — enforcement de permissão efetiva V9 (P2).
//
// Uso: router.post('/x', verifyToken, requirePermission('finance.operational.view'), ctrl.x)
//
// - super_admin: authority de plataforma → passa.
// - resolve o efetivo (templates+overrides+entitlement+legado) e nega com 403 se
//   a capability não estiver concedida.
// - Desde RBV9-INV-110 esta é a ÚNICA autoridade de produto. A transição terminou:
//   nenhuma rota usa mais o coarse isAdmin. Autoridade de PLATAFORMA continua
//   separada em isSuperAdmin; classe de conta (usuarios.tipo) não autoriza nada.
//
// scope: a verificação de escopo operacional continua no middleware/serviço próprio
// (verificarEscopoOperacional / canAccessUnit). Permissão NÃO expande scope.

'use strict';

const supabase = require('../config/supabase');
const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');

async function ensureEffective(req) {
  if (req._effectivePermissions) return req._effectivePermissions;
  const user = req.user || {};
  const eff = await loadEffectivePermissions(supabase, {
    uid: user.uid || user.id,
    tipo: user.role || user.tipo,
    is_super_admin: user.is_super_admin === true,
    empresa_id: user.empresa_id,
    empresa_tipo: user._empresa_tipo || user.empresa_tipo,
    perfil_carregado: user._empresa_autoritativa === true,
    permission_template_id: user._permission_template_id || null,
    permissoes: user._permissoes || null,
    portal_governanca: req.portalGovernanca || null,
    cache: true, // cache de autoridade TTL curto (produção)
  });
  req._effectivePermissions = eff;
  return eff;
}

function requirePermission(permissionKey) {
  return async function (req, res, next) {
    try {
      if (req.user && req.user.is_super_admin === true) return next();
      const eff = await ensureEffective(req);
      if (eff && eff.permissions && eff.permissions[permissionKey] === true) return next();
      return res.status(403).json({ message: 'Permissão insuficiente para esta ação.', permission: permissionKey });
    } catch (err) {
      console.error('[requirePermission] erro ao resolver permissão:', err?.message || err);
      return res.status(500).json({ message: 'Erro ao verificar permissão.' });
    }
  };
}

// Qualquer UMA das chaves libera (transição de permissão nova: ex. audit.view
// nasce na migration 106; até ela ser aplicada, quem tinha permissions.manage
// não pode perder o acesso que já tinha). O efetivo fica em
// req._effectivePermissions para o controller recortar escopo por chave.
function requireAnyPermission(permissionKeys) {
  const keys = Array.isArray(permissionKeys) ? permissionKeys : [permissionKeys];
  return async function (req, res, next) {
    try {
      if (req.user && req.user.is_super_admin === true) return next();
      const eff = await ensureEffective(req);
      if (eff && eff.permissions && keys.some((k) => eff.permissions[k] === true)) return next();
      return res.status(403).json({ message: 'Permissão insuficiente para esta ação.', permission: keys[0] });
    } catch (err) {
      console.error('[requireAnyPermission] erro ao resolver permissão:', err?.message || err);
      return res.status(500).json({ message: 'Erro ao verificar permissão.' });
    }
  };
}

module.exports = { requirePermission, requireAnyPermission, ensureEffective };
