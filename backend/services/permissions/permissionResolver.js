// permissionResolver.js — Resolver ÚNICO de permissões efetivas V9 (P2).
//
// Precedência (congelada):
//   PLATFORM_SECURITY_INVARIANT → ENTITLEMENT → USER_OVERRIDE → COMPANY_TEMPLATE → DEFAULT_DENY
//   scope é verificado DEPOIS da permissão efetiva (para ações scoped).
//
// - super_admin de plataforma: authority separada (todas as permissões de tenant = allow).
// - entitlement necessário ausente: DENY (mesmo com override/template allow).
// - override explícito (allow/deny): vence template.
// - template: allow se a chave estiver marcada; senão default-deny.
// - dual-read legado (motorista): freight.finish/create e visibilidade financeira
//   caem no legado quando não há override nem allow de template, preservando o
//   comportamento anterior (autônomo faz bypass de finish; pode_finalizar_viagem;
//   pode_criar_frete). Isto garante EFFECTIVE_BEFORE = EFFECTIVE_AFTER na transição.

'use strict';

const {
  PERMISSIONS,
  PERMISSION_KEYS,
  PERMISSION_BY_KEY,
  DRIVER_FINANCIAL_VISIBILITY,
  LEGACY_TIPO_TO_TEMPLATE,
  templateBaselineMap,
  TEMPLATE_DEFAULT_FINANCIAL_VISIBILITY,
  SUPPORT_TEMPLATE_KEYS,
} = require('./permissionRegistry');
const { comCacheAutoridade } = require('./authorityCache');

function legacyTipoToStableKey(tipo) {
  return LEGACY_TIPO_TO_TEMPLATE[tipo] || null;
}

// Template sintético a partir do baseline em código (safety net anti-lockout).
function baselineTemplateFromRegistry(stableKey) {
  const permissions = { ...templateBaselineMap(stableKey) };
  if (Object.keys(permissions).length === 0 && stableKey !== 'motorista' && stableKey !== 'embarcador') return null;
  return {
    id: null,
    stable_key: stableKey,
    display_name: stableKey,
    driver_financial_visibility_mode: TEMPLATE_DEFAULT_FINANCIAL_VISIBILITY[stableKey] || null,
    permissions,
    _fromRegistry: true,
  };
}

/**
 * Computa as permissões efetivas a partir de um contexto JÁ CARREGADO (pura, sem I/O).
 * @param {object} ctx
 *   ctx.user        {id, tipo, is_super_admin, empresa_id, empresa_tipo}
 *   ctx.template    {stable_key, permissions:{key:true}, driver_financial_visibility_mode} | null
 *   ctx.overrides   {key: 'allow'|'deny'}
 *   ctx.entitlements{codigo: boolean}   // para permissões com entitlementCodigo
 *   ctx.legacyDriver{pode_finalizar_viagem, pode_criar_frete, financial_visibility_mode} | null
 * @returns {{permissions:{key:boolean}, driverFinancialVisibility:string|null, isSuperAdmin:boolean,
 *            templateStableKey:string|null, source:{[key]:'super_admin'|'entitlement_denied'|'override'|'template'|'legacy'|'default_deny'}}}
 */
// Padrão seguro por profissão: chaves fora do padrão de cada perfil (auditoria de menus 2026-12-22).
// NÃO é teto rígido: a empresa pode liberar conforme sua particularidade —
// por exceção individual (override allow) ou marcando no perfil da empresa
// (origem 'empresa'/'super_admin', gravada com autor e auditoria). O que não
// vale é herança do seed antigo amplo (Gestor = Administrador) sem decisão
// explícita registrada da empresa.
const FORA_DO_PADRAO_POR_PERFIL = {
  gestor: [
    'company.settings.manage', 'users.manage', 'permissions.manage',
    'fleet.delete', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view',
    'finance.tax.manage', 'finance.saas.view', 'shipper_portal.manage',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar',
    'acesso_corporativo_sso.gerenciar',
  ],
  comercial: [
    'company.settings.view', 'company.settings.manage', 'documents.manage',
    'reports.operational.view', 'users.view', 'users.manage',
    'permissions.manage', 'launch.approve', 'launch.reject', 'launch.cancel',
    'drivers.manage', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'finance.operational.view', 'finance.operational.manage',
    'finance.tax.view', 'finance.tax.manage', 'finance.saas.view',
    'reports.financial.view', 'audit.view', 'shipper_portal.manage',
    'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'conversations.view', 'conversations.manage',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar',
    'acesso_corporativo_sso.gerenciar',
  , 'compliance.view', 'compliance.decide'],
  operador: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.financial.view', 'audit.view', 'shipper_portal.manage', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  gerente_frota: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.financial.view', 'shipper_portal.manage', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  gerente_filial: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.financial.view', 'shipper_portal.manage', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  gerente_regional: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.financial.view', 'shipper_portal.manage', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  gerente_nacional: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.financial.view', 'shipper_portal.manage', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  financeiro: ['company.settings.view', 'company.settings.manage', 'documents.manage', 'users.view', 'users.manage', 'permissions.manage', 'freight.create', 'freight.manage', 'freight.finish', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage', 'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'reports.operational.view', 'audit.view', 'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'conversations.view', 'conversations.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'compliance.view', 'compliance.decide'],
  analista_suporte: ['company.settings.view', 'company.settings.manage', 'documents.view', 'documents.manage', 'freight.view', 'freight.create', 'freight.manage', 'freight.finish', 'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.view', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.operational.view', 'reports.financial.view', 'audit.view', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share', 'conversations.view', 'conversations.manage', 'permissions.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'users.view', 'users.manage', 'compliance.view', 'compliance.decide'],
  analista_junior_suporte_ti: ['company.settings.view', 'company.settings.manage', 'documents.view', 'documents.manage', 'freight.view', 'freight.create', 'freight.manage', 'freight.finish', 'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.view', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.operational.view', 'reports.financial.view', 'audit.view', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share', 'conversations.view', 'conversations.manage', 'permissions.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'users.view', 'users.manage', 'compliance.view', 'compliance.decide'],
  analista_pleno_suporte_ti: ['company.settings.view', 'company.settings.manage', 'documents.view', 'documents.manage', 'freight.view', 'freight.create', 'freight.manage', 'freight.finish', 'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.view', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.operational.view', 'reports.financial.view', 'audit.view', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share', 'conversations.view', 'conversations.manage', 'permissions.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'users.view', 'users.manage', 'compliance.view', 'compliance.decide'],
  analista_senior_gerente_suporte_ti: ['company.settings.view', 'company.settings.manage', 'documents.view', 'documents.manage', 'freight.view', 'freight.create', 'freight.manage', 'freight.finish', 'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel', 'drivers.view', 'drivers.manage', 'fleet.view', 'fleet.manage', 'fleet.delete', 'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch', 'finance.operational.view', 'finance.operational.manage', 'finance.tax.view', 'finance.tax.manage', 'finance.saas.view', 'reports.operational.view', 'reports.financial.view', 'audit.view', 'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond', 'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share', 'conversations.view', 'conversations.manage', 'permissions.manage', 'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar', 'users.manage', 'compliance.view', 'compliance.decide'],
};

function computeEffectivePermissions(ctx = {}) {
  const user = ctx.user || {};
  const template = ctx.template || null;
  const overrides = ctx.overrides || {};
  const entitlements = ctx.entitlements || {};
  const legacyDriver = ctx.legacyDriver || null;
  const isSuperAdmin = user.is_super_admin === true;
  const isDriver = (user.tipo === 'motorista');
  const isAutonomo = (user.empresa_tipo === 'autonomo');

  const permissions = {};
  const source = {};

  for (const perm of PERMISSIONS) {
    const key = perm.key;

    if (isSuperAdmin) {
      permissions[key] = true;
      source[key] = 'super_admin';
      continue;
    }

    // 0) FRONTEIRA EXTERNA (invariante de plataforma, antes de tudo): o
    // template 'embarcador' é identidade EXTERNA do Portal do Embarcador
    // (shipper_portal_users + relacionamento ativo com a transportadora),
    // não equipe interna — não é atribuível na equipe nem vive em
    // `usuarios` por desenho. Um vínculo legado/de teste em `usuarios`
    // com esse template herdava freight.view e, como a classe da conta é
    // 'admin', o Gerenciamento de Fretes listava TODOS os fretes da
    // empresa vinculada (frete não tem vínculo com embarcador para
    // recortar "a própria demanda"). Sem recorte possível, fail-closed:
    // nenhuma permissão interna efetiva, nem por override/template do
    // banco; a demanda própria continua acessível só pelo portal, onde
    // a fronteira é o relacionamento ativo (shipperBoundaryService).
    if (template && template.stable_key === 'embarcador') {
      permissions[key] = false;
      source[key] = 'external_boundary';
      continue;
    }

    // 0b) FRONTEIRA DE PLATAFORMA: chave platformOnly (fila de suporte,
    // conversas de suporte/campanhas) so e efetiva em template de suporte
    // (ou super-admin, acima). Template customizado/override legado de
    // cliente com a chave gravada nao concede — a escrita ja barra, isto
    // fecha a leitura de contaminacao pre-existente.
    if (perm.platformOnly
      && !(template && SUPPORT_TEMPLATE_KEYS.includes(template.stable_key))) {
      permissions[key] = false;
      source[key] = 'platform_boundary';
      continue;
    }

    // 0c) PADRÃO SEGURO POR PROFISSÃO (flexível por empresa): chave fora do
    // padrão só vale com liberação explícita registrada — exceção individual
    // do profissional (override allow) ou liberação no perfil da empresa
    // (template.liberadas, origem empresa/super_admin com autor). Seed antigo
    // amplo sem essa marca não concede. Deny individual sempre vence.
    const stableKey = template && template.stable_key;
    const foraDoPadrao = (FORA_DO_PADRAO_POR_PERFIL[stableKey] || []).includes(key);
    if (foraDoPadrao) {
      if (overrides[key] === 'deny') {
        permissions[key] = false; source[key] = 'override'; continue;
      }
      const liberada = overrides[key] === 'allow'
        || (template && template.liberadas && template.liberadas[key] === true);
      if (!liberada) {
        permissions[key] = false; source[key] = 'role_ceiling'; continue;
      }
      if (perm.entitlementCodigo && entitlements[perm.entitlementCodigo] !== true) {
        permissions[key] = false; source[key] = 'entitlement_denied'; continue;
      }
      permissions[key] = true;
      source[key] = overrides[key] === 'allow' ? 'override' : 'company_release';
      continue;
    }

    // 1) ENTITLEMENT (antes de override/template): se exige e não tem → DENY.
    if (perm.entitlementCodigo && entitlements[perm.entitlementCodigo] !== true) {
      permissions[key] = false;
      source[key] = 'entitlement_denied';
      continue;
    }

    // 2) USER OVERRIDE explícito.
    const ov = overrides[key];
    if (ov === 'deny') { permissions[key] = false; source[key] = 'override'; continue; }
    if (ov === 'allow') { permissions[key] = true; source[key] = 'override'; continue; }

    // 3) COMPANY TEMPLATE.
    if (template && template.permissions && template.permissions[key] === true) {
      permissions[key] = true;
      source[key] = 'template';
      continue;
    }

    // 4) DUAL-READ LEGADO (só motorista, chaves específicas) — preserva efetivo.
    if (isDriver && legacyDriver) {
      if (key === 'freight.finish') {
        const legacyFinish = isAutonomo || legacyDriver.pode_finalizar_viagem === true;
        if (legacyFinish) { permissions[key] = true; source[key] = 'legacy'; continue; }
      } else if (key === 'freight.create') {
        if (legacyDriver.pode_criar_frete === true) { permissions[key] = true; source[key] = 'legacy'; continue; }
      }
    }

    // 4b) AUTÔNOMO = dono do próprio negócio: enxerga as faturas SaaS da PRÓPRIA
    // empresa (Minhas Faturas / Regularização). Preserva o efetivo legado (a rota
    // /me/faturas era tenant-aberta e o autônomo owner é tipo='motorista', que não
    // tem finance.saas.view por template). Escopo continua a própria empresa (tenant).
    if (isAutonomo && key === 'finance.saas.view') {
      permissions[key] = true; source[key] = 'legacy'; continue;
    }

    // 5) DEFAULT_DENY.
    permissions[key] = false;
    source[key] = 'default_deny';
  }

  // VISIBILITY POLICY (motorista): override individual > (autônomo=full, preserva
  // o efetivo — o autônomo é o próprio dono e sempre viu o financeiro completo) >
  // template > default commission_only.
  let driverFinancialVisibility = null;
  if (isDriver) {
    driverFinancialVisibility =
      (legacyDriver && legacyDriver.financial_visibility_mode) ||
      (isAutonomo ? DRIVER_FINANCIAL_VISIBILITY.FULL_FREIGHT_FINANCIAL : null) ||
      (template && template.driver_financial_visibility_mode) ||
      DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY;
  }

  return {
    permissions,
    // Entitlements resolvidos expostos para a segunda barreira de quem
    // consome o efetivo (ex.: tools da IA com requiredEntitlement).
    entitlements: { ...entitlements },
    driverFinancialVisibility,
    isSuperAdmin,
    templateStableKey: template ? template.stable_key || null : null,
    source,
  };
}

/** Conveniência: um usuário TEM a permissão efetiva? (sem scope) */
function hasPermission(effective, key) {
  return Boolean(effective && effective.permissions && effective.permissions[key] === true);
}

/**
 * Carrega o contexto de permissões de um usuário a partir do Supabase (I/O) e computa
 * o efetivo. Interno sem template atribuído NÃO cai em Administrador
 * (default-deny); motorista sem template mantém baseline 'motorista'.
 * Template/overrides são conferidos contra a empresa do usuário.
 * NUNCA lança por tabela ausente (fail-safe legado).
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object} user  {uid|id, tipo|role, is_super_admin, empresa_id, empresa_tipo}
 */
async function loadEffectivePermissionsSemCache(supabase, user = {}) {
  const uid = user.uid || user.id || null;
  const tipo = user.tipo || user.role || null;
  const isSuperAdmin = user.is_super_admin === true;
  const empresaId = user.empresa_id || null;

  const base = {
    user: { id: uid, tipo, is_super_admin: isSuperAdmin, empresa_id: empresaId, empresa_tipo: user.empresa_tipo || null },
    template: null,
    overrides: {},
    entitlements: {},
    legacyDriver: null,
  };

  if (isSuperAdmin) return computeEffectivePermissions(base);

  try {
    // Perfil canônico + template atribuído. perfil_carregado: o chamador
    // (/auth/me) já leu usuarios com permission_template_id — reler era um
    // round-trip duplicado no caminho do login (latência 2026-12-14).
    let templateId = user.perfil_carregado === true ? (user.permission_template_id || null) : null;
    let empresaTipo = user.empresa_tipo || null;
    if (uid && user.perfil_carregado !== true) {
      const { data: u } = await supabase
        .from('usuarios')
        .select('id, tipo, empresa_id, permission_template_id, empresas!usuarios_empresa_id_fkey(tipo)')
        .eq('id', uid)
        .maybeSingle();
      if (u) {
        base.user.tipo = u.tipo || base.user.tipo;
        base.user.empresa_id = u.empresa_id || base.user.empresa_id;
        templateId = u.permission_template_id || null;
        empresaTipo = u.empresas?.tipo || empresaTipo;
      }
    }
    base.user.empresa_tipo = empresaTipo;
    const resolvedEmpresaId = base.user.empresa_id;

    // Template: SOMENTE o atribuído ao usuário e pertencente à empresa dele
    // (Frente B). Antes, interno sem template caía no baseline 'administrador'
    // pela classe tipo='admin' — um Operador sem perfil virava administrador
    // em silêncio — e um template_id de OUTRA empresa era aceito sem conferir
    // o tenant. Motorista sem template mantém o baseline 'motorista' (contexto
    // próprio, dual-read legado); interno sem template = default-deny
    // (overrides explícitos continuam valendo).
    // Template, overrides, legado do motorista e entitlements são
    // independentes entre si (todos já têm empresa/tipo resolvidos): buscar
    // em paralelo. Em série eram 6+ round-trips no caminho do login.
    const carregarTemplateEfetivo = async () => {
      if (templateId) {
        return carregarTemplate(supabase, { id: templateId, empresaId: resolvedEmpresaId });
      }
      if (base.user.tipo === 'motorista' && resolvedEmpresaId) {
        return (await carregarTemplate(supabase, { empresaId: resolvedEmpresaId, stableKey: 'motorista' }))
          || baselineTemplateFromRegistry('motorista');
      }
      return null;
    };
    const carregarOverrides = async () => {
      if (!uid) return [];
      let ovQuery = supabase
        .from('user_permission_overrides')
        .select('permission_key, effect, empresa_id')
        .eq('usuario_id', uid);
      if (resolvedEmpresaId) ovQuery = ovQuery.eq('empresa_id', resolvedEmpresaId);
      const { data: ovs } = await ovQuery;
      return ovs || [];
    };
    const carregarLegadoMotorista = async () => {
      if (base.user.tipo !== 'motorista' || !uid) return null;
      // getMe já embute motoristas(*) na linha do usuário: reaproveitar.
      if (user.motorista_carregado) return user.motorista_carregado;
      const { data: m } = await supabase
        .from('motoristas')
        .select('pode_finalizar_viagem, pode_criar_frete, financial_visibility_mode')
        .eq('id', uid)
        .maybeSingle();
      return m || null;
    };
    const [template, ovs, legacyDriver, entitlements] = await Promise.all([
      carregarTemplateEfetivo(),
      carregarOverrides(),
      carregarLegadoMotorista(),
      carregarEntitlements(supabase, {
        empresaId: resolvedEmpresaId,
        user: { ...base.user, permissoes: user.permissoes || null, usuario_carregado: user.perfil_carregado === true },
        portalGovernanca: user.portal_governanca || null,
      }),
    ]);
    base.template = template;
    for (const o of ovs) {
      if (resolvedEmpresaId && o.empresa_id && o.empresa_id !== resolvedEmpresaId) continue;
      base.overrides[o.permission_key] = o.effect;
    }
    if (legacyDriver) base.legacyDriver = legacyDriver;
    base.entitlements = entitlements;
  } catch (err) {
    // fail-safe: se algo do V9 ainda não existe, retorna o efetivo com o que carregou
    // em vez de falhar a request inteira. Atenção ao ler isto depois de RBV9-INV-110:
    // NÃO existe mais autoridade coarse legada por trás — se o efetivo vier vazio, o
    // gate nega. É fail-closed, e é essa a intenção.
    if (!tabelaAusente(err)) throw err;
  }

  return computeEffectivePermissions(base);
}

/**
 * Cache de autoridade (TTL curto) só quando o chamador de produção pede
 * (`user.cache === true`, via ensureEffective/getMe). A chave inclui todos
 * os insumos que mudam o resultado; escrita HTTP bem-sucedida invalida
 * tudo e erro nunca é cacheado. Super-admin não consulta banco: sem cache.
 */
async function loadEffectivePermissions(supabase, user = {}) {
  if (user.cache !== true || user.is_super_admin === true || !(user.uid || user.id)) {
    return loadEffectivePermissionsSemCache(supabase, user);
  }
  const entPortal = user.portal_governanca?.entitlements || null;
  const chave = [
    'efetivo',
    user.uid || user.id,
    user.empresa_id || '',
    user.tipo || user.role || '',
    user.empresa_tipo || '',
    user.perfil_carregado === true ? 'perfil' : 'sem-perfil',
    user.permission_template_id || '',
    JSON.stringify(user.permissoes || null),
    JSON.stringify(user.motorista_carregado || null),
    entPortal ? JSON.stringify(Object.fromEntries(
      Object.entries(entPortal).map(([k, v]) => [k, v?.permitido === true])
    )) : '',
  ].join(':');
  return comCacheAutoridade(chave, () => loadEffectivePermissionsSemCache(supabase, user));
}

async function carregarTemplate(supabase, { id, empresaId, stableKey } = {}) {
  let q = supabase.from('permission_templates')
    .select('id, empresa_id, stable_key, display_name, driver_financial_visibility_mode');
  if (id) {
    q = q.eq('id', id);
    // Template atribuído precisa ser da empresa do usuário (sem empresa
    // resolvida, não há como conferir → não concede).
    if (!empresaId) return null;
    q = q.eq('empresa_id', empresaId);
  } else if (empresaId && stableKey) q = q.eq('empresa_id', empresaId).eq('stable_key', stableKey);
  else return null;
  const { data: tpl } = await q.maybeSingle();
  if (!tpl) return null;
  if (empresaId && tpl.empresa_id && tpl.empresa_id !== empresaId) return null;
  // origem (migration 138): 'empresa'/'super_admin' = liberação explícita
  // registrada daquela empresa; ausência da coluna = só padrão seguro.
  let permsRes = await supabase
    .from('permission_template_permissions')
    .select('permission_key, allowed, origem')
    .eq('template_id', tpl.id);
  if (permsRes.error) {
    permsRes = await supabase
      .from('permission_template_permissions')
      .select('permission_key, allowed')
      .eq('template_id', tpl.id);
  }
  const permissions = {};
  const liberadas = {};
  for (const p of permsRes.data || []) {
    if (p.allowed === true) {
      permissions[p.permission_key] = true;
      if (p.origem === 'empresa' || p.origem === 'super_admin') liberadas[p.permission_key] = true;
    }
  }
  return {
    id: tpl.id,
    stable_key: tpl.stable_key,
    display_name: tpl.display_name,
    driver_financial_visibility_mode: tpl.driver_financial_visibility_mode || null,
    permissions,
    liberadas,
  };
}

async function carregarEntitlements(supabase, { empresaId, user, portalGovernanca } = {}) {
  // Mapeia os códigos governance para permitido/negado usando o portal já existente.
  try {
    // A rota operacional já resolveu a governança nesta requisição para o
    // gate detalhado; recarregar tudo aqui duplicava 3 camadas de consultas.
    const portal = portalGovernanca || await require('../portalGovernanceService')
      .carregarPortalGovernanca(supabase, { empresaId, usuarioId: user?.id, user });
    const ent = portal?.entitlements || {};
    return {
      painel_administrador: ent.painel_administrador?.permitido === true,
      estrutura_operacional: ent.estrutura_operacional?.permitido === true,
      integracoes_erp: ent.integracoes_erp?.permitido === true,
      acesso_corporativo_sso: ent.acesso_corporativo_sso?.permitido === true,
      fleet: ent.fleet?.permitido === true,
      operation_campaign: ent.operation_campaign?.permitido === true,
      partner_network: ent.partner_network?.permitido === true,
    };
  } catch (_) {
    return {};
  }
}

function tabelaAusente(error) {
  return error && (
    error.code === '42P01' || error.code === 'PGRST205' || error.code === '42703' ||
    /does not exist|could not find|schema cache/i.test(error.message || '')
  );
}

module.exports = {
  FORA_DO_PADRAO_POR_PERFIL,
  computeEffectivePermissions,
  carregarEntitlements,
  loadEffectivePermissions,
  hasPermission,
  PERMISSION_KEYS,
  PERMISSION_BY_KEY,
};
