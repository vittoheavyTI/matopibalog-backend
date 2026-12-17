// permissionProvisioning.js — Provisionamento de templates baseline por EMPRESA.
//
// AUTORIDADE (P2.9): o provisionamento é PERSISTENTE e ATÔMICO via a RPC
// `ensure_permission_templates_for_empresa` (migration 072): uma transação da função,
// idempotente (ON CONFLICT DO NOTHING), stable_key como identidade. É o ÚNICO caminho
// de provisionamento (criação de empresa, recovery/manutenção, backfill). NUNCA via GET.
//
// permission_template_id do usuário é uma DENORMALIZAÇÃO/CACHE não-autoritativa: o
// resolver resolve por empresa+stable_key (dual-read) quando o ponteiro é null, e a
// ATRIBUIÇÃO DELIBERADA de template é feita pela RPC guardada
// `atribuir_template_guardando_ultimo_admin` (atômica, com invariante de governança).
// Por isso o set inicial do ponteiro em createUsuario/createMotorista é best-effort:
// se falhar, o efetivo do usuário é idêntico (resolver cai no template por stable_key).

'use strict';

/**
 * Provisiona (idempotente, ATÔMICO) os templates baseline da empresa via RPC.
 * Repair path canônico: criação, recovery e backfill. Reaplicar não duplica.
 * @returns {{ok:boolean, reason?:string}}
 */
async function ensurePermissionTemplatesForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  const { error } = await supabase.rpc('ensure_permission_templates_for_empresa', {
    p_empresa_id: empresaId,
  });
  if (error) {
    console.error('[permissionProvisioning.ensure]', error.message || error);
    return { ok: false, reason: 'rpc_error', message: error.message || String(error) };
  }
  await ensureOperationCampaignTemplatePermissionsForEmpresa(supabase, empresaId);
  await ensureDispatchV1TemplatePermissionsForEmpresa(supabase, empresaId);
  await ensureGestorTemplateForEmpresa(supabase, empresaId);
  await ensureComercialTemplateForEmpresa(supabase, empresaId);
  await ensureShipperPortalTemplatePermissionsForEmpresa(supabase, empresaId);
  await ensureSupportHierarchyTemplatesForEmpresa(supabase, empresaId);
  const baseline = await ensureBaselineTemplatePermissionsForEmpresa(supabase, empresaId);
  // Baseline incompleto esconde perfis na atribuição (contenção): o template
  // Comercial tinha finance.tax.view/partner_network.view e o Administrador
  // não, então o Comercial sumia de /admin/perfis-acesso. Falha real do
  // backfill NÃO vira sucesso silencioso; RPC ausente (pré-099) cai no
  // backfill via JS a partir do registry, com a mesma semântica.
  if (!baseline.ok && baseline.reason === 'baseline_rpc_error') {
    return { ok: false, reason: baseline.reason, message: baseline.message };
  }
  return { ok: true };
}

// Backfill das chaves baseline ausentes nos templates da empresa (migration
// 099). Templates criados antes de uma chave nova entrar no registry nunca a
// recebiam, e a contenção da atribuição escondia perfis inteiros. Só insere o
// que falta (ON CONFLICT DO NOTHING na RPC): edição da empresa é preservada.
async function ensureBaselineTemplatePermissionsForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_baseline_template_permissions_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return backfillBaselineViaJs(supabase, empresaId);
    console.error('[permissionProvisioning.ensureBaseline]', error.message || error);
    return { ok: false, reason: 'baseline_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (/ensure_baseline_template_permissions_for_empresa/i.test(err?.message || '')) {
      return backfillBaselineViaJs(supabase, empresaId);
    }
    console.error('[permissionProvisioning.ensureBaseline]', err?.message || err);
    return { ok: false, reason: 'baseline_rpc_error', message: err?.message || String(err) };
  }
}

// Fallback pré-migration 099: a RPC de backfill ainda não existe no banco, mas
// o baseline vive no registry em código. Insere SÓ as chaves ausentes
// (ignoreDuplicates = ON CONFLICT DO NOTHING): edição da empresa, inclusive
// allowed=false, é preservada. Sem isto, empresa nova/existente fica com o
// Administrador sem finance.tax.*/partner_network.* e o perfil Comercial
// some da lista de atribuíveis pela regra de contenção.
async function backfillBaselineViaJs(supabase, empresaId) {
  try {
    const { TEMPLATE_BASELINE_ALLOW } = require('./permissionRegistry');
    const { data: templates, error: tplError } = await supabase
      .from('permission_templates')
      .select('id, stable_key')
      .eq('empresa_id', empresaId)
      .eq('is_system_baseline', true);
    if (tplError) throw tplError;
    const linhas = [];
    for (const t of templates || []) {
      for (const key of TEMPLATE_BASELINE_ALLOW[t.stable_key] || []) {
        linhas.push({ template_id: t.id, permission_key: key, allowed: true });
      }
    }
    if (linhas.length === 0) return { ok: true, via: 'js' };
    const { error } = await supabase
      .from('permission_template_permissions')
      .upsert(linhas, { onConflict: 'template_id,permission_key', ignoreDuplicates: true });
    if (error) throw error;
    return { ok: true, via: 'js' };
  } catch (err) {
    console.error('[permissionProvisioning.ensureBaseline.js]', err?.message || err);
    return { ok: false, reason: 'baseline_rpc_error', message: err?.message || String(err) };
  }
}

async function ensureOperationCampaignTemplatePermissionsForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_operation_campaign_template_permissions_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return { ok: false, reason: 'campaign_rpc_absent' };
    console.error('[permissionProvisioning.ensureCampaign]', error.message || error);
    return { ok: false, reason: 'campaign_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (/ensure_permission_templates_for_empresa|ensure_operation_campaign_template_permissions_for_empresa|assert/i.test(err?.message || '')) {
      return { ok: false, reason: 'campaign_rpc_absent' };
    }
    console.error('[permissionProvisioning.ensureCampaign]', err?.message || err);
    return { ok: false, reason: 'campaign_rpc_error', message: err?.message || String(err) };
  }
}

// Mesmo idioma de ensureOperationCampaignTemplatePermissionsForEmpresa, para as chaves do
// Dispatch V1 (migration 079: campaign.dispatch / campaign.dispatch_respond). Tolerante a
// RPC ausente (empresa provisionada antes da 079 existir/aplicar em produção).
async function ensureDispatchV1TemplatePermissionsForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_dispatch_v1_template_permissions_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return { ok: false, reason: 'dispatch_rpc_absent' };
    console.error('[permissionProvisioning.ensureDispatch]', error.message || error);
    return { ok: false, reason: 'dispatch_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (/ensure_dispatch_v1_template_permissions_for_empresa|assert/i.test(err?.message || '')) {
      return { ok: false, reason: 'dispatch_rpc_absent' };
    }
    console.error('[permissionProvisioning.ensureDispatch]', err?.message || err);
    return { ok: false, reason: 'dispatch_rpc_error', message: err?.message || String(err) };
  }
}

function isMissingRpc(error) {
  return error && (
    error.code === '42883' ||
    error.code === 'PGRST202' ||
    /function .* does not exist|could not find .* function|schema cache/i.test(error.message || '')
  );
}

// Perfil Gestor da Empresa (migration 093): todas as permissões da empresa,
// sem autoridade de super-admin (flag de plataforma, fora dos templates).
// Tolerante a RPC ausente enquanto a 093 não é aplicada em produção.
async function ensureGestorTemplateForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_gestor_template_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return { ok: false, reason: 'gestor_rpc_absent' };
    console.error('[permissionProvisioning.ensureGestor]', error.message || error);
    return { ok: false, reason: 'gestor_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (/ensure_gestor_template_for_empresa/i.test(err?.message || '')) {
      return { ok: false, reason: 'gestor_rpc_absent' };
    }
    console.error('[permissionProvisioning.ensureGestor]', err?.message || err);
    return { ok: false, reason: 'gestor_rpc_error', message: err?.message || String(err) };
  }
}

// Perfil Comercial/Mesa de Frete (migration 094). Tolerante a RPC ausente
// enquanto a 094 não é aplicada em produção (gate de migration).
async function ensureComercialTemplateForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_comercial_template_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return { ok: false, reason: 'comercial_rpc_absent' };
    console.error('[permissionProvisioning.ensureComercial]', error.message || error);
    return { ok: false, reason: 'comercial_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (/ensure_comercial_template_for_empresa/i.test(err?.message || '')) {
      return { ok: false, reason: 'comercial_rpc_absent' };
    }
    console.error('[permissionProvisioning.ensureComercial]', err?.message || err);
    return { ok: false, reason: 'comercial_rpc_error', message: err?.message || String(err) };
  }
}

// Portal do Embarcador (migrations 080/081, ampliado na 097): sem isto, empresa
// NOVA nasce sem shipper_portal.* nos templates e ninguém consegue convidar
// embarcador (403), embora empresas antigas tenham recebido o seed da migration.
async function ensureShipperPortalTemplatePermissionsForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  for (const rpc of [
    'ensure_shipper_portal_template_permissions_for_empresa',
    'ensure_shipper_portal_b_permissions_for_empresa',
  ]) {
    try {
      const { error } = await supabase.rpc(rpc, { p_empresa_id: empresaId });
      if (error && !isMissingRpc(error)) {
        console.error('[permissionProvisioning.ensureShipper]', rpc, error.message || error);
        return { ok: false, reason: 'shipper_rpc_error', message: error.message || String(error) };
      }
    } catch (err) {
      if (!/ensure_shipper_portal/i.test(err?.message || '')) {
        console.error('[permissionProvisioning.ensureShipper]', rpc, err?.message || err);
        return { ok: false, reason: 'shipper_rpc_error', message: err?.message || String(err) };
      }
    }
  }
  return { ok: true };
}

// Hierarquia de suporte (migration 120): Júnior/Pleno/Sênior por empresa.
// Tolerante a RPC ausente enquanto a 120 não é aplicada.
async function ensureSupportHierarchyTemplatesForEmpresa(supabase, empresaId) {
  if (!empresaId) return { ok: false, reason: 'no_empresa' };
  try {
    const { error } = await supabase.rpc('ensure_support_hierarchy_templates_for_empresa', {
      p_empresa_id: empresaId,
    });
    if (!error) return { ok: true };
    if (isMissingRpc(error)) return { ok: false, reason: 'support_hierarchy_rpc_absent' };
    console.error('[permissionProvisioning.ensureSupportHierarchy]', error.message || error);
    return { ok: false, reason: 'support_hierarchy_rpc_error', message: error.message || String(error) };
  } catch (err) {
    if (isMissingRpc(err)) return { ok: false, reason: 'support_hierarchy_rpc_absent' };
    console.error('[permissionProvisioning.ensureSupportHierarchy]', err?.message || err);
    return { ok: false, reason: 'support_hierarchy_rpc_error', message: err?.message || String(err) };
  }
}

// Alias histórico (mesma semântica estrita/atômica).
const provisionTemplatesForEmpresa = ensurePermissionTemplatesForEmpresa;

/**
 * Atribui (CACHE) o template baseline por tipo legado ao usuário. Best-effort: o
 * ponteiro é não-autoritativo (resolver dual-read por stable_key). Se o template
 * ainda não existir (empresa nova em recovery), garante o provisionamento e re-consulta.
 */
async function assignTemplateByTipo(supabase, usuarioId, empresaId, tipo) {
  const { LEGACY_TIPO_TO_TEMPLATE } = require('./permissionRegistry');
  const stableKey = LEGACY_TIPO_TO_TEMPLATE[tipo] || null;
  if (!usuarioId || !empresaId || !stableKey) return { ok: false, reason: 'no_mapping' };
  try {
    let { data: tpl } = await supabase.from('permission_templates')
      .select('id').eq('empresa_id', empresaId).eq('stable_key', stableKey).maybeSingle();
    if (!tpl) {
      await ensurePermissionTemplatesForEmpresa(supabase, empresaId);
      ({ data: tpl } = await supabase.from('permission_templates')
        .select('id').eq('empresa_id', empresaId).eq('stable_key', stableKey).maybeSingle());
    }
    if (!tpl) return { ok: false, reason: 'template_ausente' };
    await supabase.from('usuarios').update({ permission_template_id: tpl.id }).eq('id', usuarioId);
    return { ok: true, template_id: tpl.id };
  } catch (err) {
    console.error('[permissionProvisioning.assignTemplateByTipo]', err?.message || err);
    return { ok: false, reason: 'error' };
  }
}

module.exports = {
  ensurePermissionTemplatesForEmpresa,
  ensureOperationCampaignTemplatePermissionsForEmpresa,
  ensureDispatchV1TemplatePermissionsForEmpresa,
  ensureGestorTemplateForEmpresa,
  ensureComercialTemplateForEmpresa,
  ensureShipperPortalTemplatePermissionsForEmpresa,
  ensureBaselineTemplatePermissionsForEmpresa,
  provisionTemplatesForEmpresa,
  assignTemplateByTipo,
};
