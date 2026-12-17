'use strict';

// Usuários e perfis da PLATAFORMA (super-admin e suporte Matopiba Log) podem
// estar ancorados tecnicamente numa empresa, mas nunca pertencem ao cliente.
// Para qualquer ator que não seja super-admin eles são invisíveis e
// intocáveis nas superfícies de gestão de usuários/permissões.
//
// A classificação é deliberadamente conservadora (fail-closed): basta uma
// destas evidências para tratar a conta/perfil como da plataforma:
//   1. usuarios.is_super_admin = true;
//   2. template de suporte (legado, Júnior, Pleno ou Sênior);
//   3. template que concede qualquer chave PLATFORM_ONLY_KEYS;
//   4. override allow de qualquer chave PLATFORM_ONLY_KEYS.
// Não cria hierarquia nova nem altera o efetivo de ninguém: só decide
// visibilidade/autorização de gestão. Erro ao classificar lança exceção —
// o chamador responde erro, nunca lista/edita sem saber (sem vazamento).

const { PLATFORM_ONLY_KEYS, TEMPLATE_KEYS, SUPPORT_TEMPLATE_KEYS } = require('./permissionRegistry');

const PLATFORM_KEYS = new Set(PLATFORM_ONLY_KEYS || []);
const ANALISTA_KEY = (TEMPLATE_KEYS && TEMPLATE_KEYS.ANALISTA_SUPORTE) || 'analista_suporte';
const SUPPORT_KEYS = new Set(SUPPORT_TEMPLATE_KEYS || [ANALISTA_KEY]);

function templateEhPlataforma(template, permissionKeys = []) {
  if (template && SUPPORT_KEYS.has(template.stable_key)) return true;
  return (permissionKeys || []).some((key) => PLATFORM_KEYS.has(key));
}

function usuarioEhPlataforma({ usuario, template = null, templatePermissionKeys = [], overrides = [] } = {}) {
  if (!usuario) return false;
  if (usuario.is_super_admin === true) return true;
  if (templateEhPlataforma(template, templatePermissionKeys)) return true;
  return (overrides || []).some((override) => (
    override
    && override.effect === 'allow'
    && PLATFORM_KEYS.has(override.permission_key)
    && (!override.empresa_id || !usuario.empresa_id || override.empresa_id === usuario.empresa_id)
  ));
}

function idsUnicos(valores) {
  return [...new Set((valores || []).filter(Boolean))];
}

async function consultar(supabase, tabela, colunas, aplicar) {
  let query = supabase.from(tabela).select(colunas);
  query = aplicar(query);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

// Classifica em lote os usuários já carregados. Cada item precisa de
// id/empresa_id/is_super_admin/permission_template_id (campos ausentes são
// tratados como null, mas os chamadores devem selecioná-los).
async function idsUsuariosPlataforma(supabase, usuarios = []) {
  const lista = (usuarios || []).filter((u) => u && u.id);
  const resultado = new Set();
  if (!lista.length) return resultado;

  const templateIds = idsUnicos(lista.map((u) => u.permission_template_id));
  const [templates, templatePerms, overrides] = await Promise.all([
    templateIds.length
      ? consultar(supabase, 'permission_templates', 'id, stable_key', (q) => q.in('id', templateIds))
      : Promise.resolve([]),
    templateIds.length
      ? consultar(
        supabase,
        'permission_template_permissions',
        'template_id, permission_key',
        (q) => q.in('template_id', templateIds).eq('allowed', true).in('permission_key', [...PLATFORM_KEYS]),
      )
      : Promise.resolve([]),
    consultar(
      supabase,
      'user_permission_overrides',
      'usuario_id, empresa_id, permission_key, effect',
      (q) => q.in('usuario_id', lista.map((u) => u.id)).eq('effect', 'allow').in('permission_key', [...PLATFORM_KEYS]),
    ),
  ]);

  const templatePorId = new Map(templates.map((t) => [t.id, t]));
  const chavesPorTemplate = new Map();
  for (const row of templatePerms) {
    if (!chavesPorTemplate.has(row.template_id)) chavesPorTemplate.set(row.template_id, []);
    chavesPorTemplate.get(row.template_id).push(row.permission_key);
  }
  const overridesPorUsuario = new Map();
  for (const row of overrides) {
    if (!overridesPorUsuario.has(row.usuario_id)) overridesPorUsuario.set(row.usuario_id, []);
    overridesPorUsuario.get(row.usuario_id).push(row);
  }

  for (const usuario of lista) {
    if (usuarioEhPlataforma({
      usuario,
      template: usuario.permission_template_id ? templatePorId.get(usuario.permission_template_id) : null,
      templatePermissionKeys: usuario.permission_template_id
        ? (chavesPorTemplate.get(usuario.permission_template_id) || [])
        : [],
      overrides: overridesPorUsuario.get(usuario.id) || [],
    })) {
      resultado.add(usuario.id);
    }
  }
  return resultado;
}

async function usuarioAlvoEhPlataforma(supabase, usuario) {
  if (!usuario || !usuario.id) return false;
  const ids = await idsUsuariosPlataforma(supabase, [usuario]);
  return ids.has(usuario.id);
}

// Quando só temos IDs (memberships, aceites), carrega as linhas mínimas e
// classifica. ID sem linha em usuarios não é da plataforma.
async function idsPlataformaEntre(supabase, usuarioIds = []) {
  const ids = idsUnicos(usuarioIds);
  if (!ids.length) return new Set();
  const usuarios = await consultar(
    supabase,
    'usuarios',
    'id, empresa_id, is_super_admin, permission_template_id',
    (q) => q.in('id', ids),
  );
  return idsUsuariosPlataforma(supabase, usuarios);
}

// Templates da plataforma entre os já carregados, usando as linhas de
// permissão concedidas já buscadas pelo chamador quando disponíveis.
function idsTemplatesPlataforma(templates = [], permissoesConcedidas = []) {
  const chavesPorTemplate = new Map();
  for (const row of permissoesConcedidas || []) {
    if (!row || row.allowed === false) continue;
    if (!chavesPorTemplate.has(row.template_id)) chavesPorTemplate.set(row.template_id, []);
    chavesPorTemplate.get(row.template_id).push(row.permission_key);
  }
  const resultado = new Set();
  for (const template of templates || []) {
    if (template && template.id
      && templateEhPlataforma(template, chavesPorTemplate.get(template.id) || [])) {
      resultado.add(template.id);
    }
  }
  return resultado;
}

async function templateAlvoEhPlataforma(supabase, template) {
  if (!template || !template.id) return false;
  if (SUPPORT_KEYS.has(template.stable_key)) return true;
  const rows = await consultar(
    supabase,
    'permission_template_permissions',
    'template_id, permission_key',
    (q) => q.eq('template_id', template.id).eq('allowed', true).in('permission_key', [...PLATFORM_KEYS]),
  );
  return rows.length > 0;
}

module.exports = {
  ANALISTA_KEY,
  SUPPORT_KEYS,
  PLATFORM_KEYS,
  templateEhPlataforma,
  usuarioEhPlataforma,
  idsUsuariosPlataforma,
  usuarioAlvoEhPlataforma,
  idsPlataformaEntre,
  idsTemplatesPlataforma,
  templateAlvoEhPlataforma,
};
