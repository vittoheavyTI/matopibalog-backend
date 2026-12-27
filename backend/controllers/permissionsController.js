// permissionsController.js — API admin de Perfis e Permissões V9 (P2).
// Tenant-scoped (req.empresa_id). Enforcement: permissions.manage. Mudanças de
// governança (template/override) passam pelas RPCs guardadas (último admin).

'use strict';

const supabase = require('../config/supabase');
const {
  PERMISSIONS,
  TEMPLATE_META,
  UI_ENABLED_TEMPLATE_KEYS,
  DRIVER_FINANCIAL_VISIBILITY_MODES,
  isValidPermissionKey,
  PLATFORM_ONLY_KEYS,
  SUPPORT_TEMPLATE_KEYS,
} = require('../services/permissions/permissionRegistry');

// Chaves da plataforma (fila de suporte): só super-admin concede/edita/atribui.
const ehSuper = (req) => req.user?.is_super_admin === true;
const MSG_PLATAFORMA = 'Permissões da fila de suporte são da plataforma: só o super-admin concede.';
const { loadEffectivePermissions, carregarEntitlements, FORA_DO_PADRAO_POR_PERFIL } = require('../services/permissions/permissionResolver');
const { PERMISSION_BY_KEY, TEMPLATE_KEYS } = require('../services/permissions/permissionRegistry');
const {
  GRUPO_POR_PERFIL, carregarContextoMatriz, contextoPublico,
  perfilPermitidoNaMatriz, mensagemForaDaMatriz, escopoDoPerfil,
} = require('../services/permissions/perfilPlanoEstrutura');

// Template visível na tela de Perfis do cliente: equipe permitida pela matriz
// + Motorista (política financeira do app, não é equipe). Embarcador é
// identidade externa e suporte é plataforma: fora da tela do cliente.
function templateVisivelCliente(contexto, template) {
  if (SUPPORT_TEMPLATE_KEYS.includes(template.stable_key)) return false;
  if (template.stable_key === TEMPLATE_KEYS.EMBARCADOR) return false;
  if (template.stable_key === TEMPLATE_KEYS.MOTORISTA) return true;
  return perfilPermitidoNaMatriz(contexto, template);
}
const {
  restaurarTemplateAnterior,
} = require('../services/permissions/restaurarTemplateAnterior');
const {
  camposCompensacaoIncompleta,
} = require('../services/compensacaoCadastro');
const {
  idsUsuariosPlataforma,
  usuarioAlvoEhPlataforma,
  idsTemplatesPlataforma,
  templateAlvoEhPlataforma,
} = require('../services/permissions/platformUsers');

// §88: analista_suporte e demais perfis de suporte são da plataforma. Para
// não-super-admin, usuário/perfil interno responde como inexistente.
async function alvoPlataformaParaCliente(req, usuario) {
  return !ehSuper(req) && await usuarioAlvoEhPlataforma(supabase, usuario);
}
async function buscarAlvoVisivel(req, empresaId, usuarioId) {
  const { data: alvo, error } = await supabase
    .from('usuarios')
    .select('id, empresa_id, tipo, is_super_admin, permission_template_id')
    .eq('id', usuarioId).eq('empresa_id', empresaId).maybeSingle();
  if (error) throw error;
  if (!alvo || await alvoPlataformaParaCliente(req, alvo)) return null;
  return alvo;
}

// Contencao no caminho permissions.manage (a mesma regra do users.manage em
// assignableTemplates): ninguem concede chave que nao tem no proprio efetivo.
// Sem isto, permissions.manage delegado estreito se re-promovia a admin total
// editando o proprio template ou via override allow em si mesmo.
async function chavesAlemDoAtor(req, empresaId, chaves) {
  if (ehSuper(req) || !chaves.length) return [];
  const eff = await loadEffectivePermissions(supabase, {
    uid: req.user?.uid || req.user?.id, tipo: req.user?.role || req.user?.tipo,
    is_super_admin: false, empresa_id: empresaId,
  });
  return chaves.filter((k) => !eff?.permissions || eff.permissions[k] !== true);
}
const MSG_CONTENCAO = 'Você não pode conceder permissão que não possui.';

// P2.9 — REPAIR PATH administrativo/idempotente (recovery/manutenção explícita).
// Garante os templates baseline da PRÓPRIA empresa (tenant-scoped). NÃO é GET (não
// repara em leitura); é POST explícito, gated por permissions.manage (router). Atômico
// e idempotente via RPC — reaplicar não duplica.
exports.ensureTemplates = async (req, res) => {
  // Repair ressemeia baseline ausente: com permissions.manage delegado isso
  // desfazia poda deliberada (e ressemeava chaves no template embarcador).
  // Provisionamento de empresa nova e interno; o endpoint fica super-admin.
  if (!ehSuper(req)) return res.status(403).json({ ok: false, message: 'Provisionamento de perfis é da plataforma.' });
  try {
    const { ensurePermissionTemplatesForEmpresa } = require('../services/permissions/permissionProvisioning');
    const r = await ensurePermissionTemplatesForEmpresa(supabase, req.empresa_id);
    if (!r?.ok) return res.status(500).json({ ok: false, message: 'Falha ao provisionar perfis da empresa.' });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[permissions.ensureTemplates]', err?.message || err);
    return res.status(500).json({ ok: false, message: 'Falha ao provisionar perfis da empresa.' });
  }
};

// Catálogo canônico p/ a UI (nunca expõe permissões inexistentes). P2.10 — oculta
// capabilities de MÓDULO FUTURO (futureModule) da UI de templates: elas ainda não
// controlam comportamento, então não devem virar checkbox decorativo. A chave técnica
// permanece no registry (compat/baseline) e será reexibida quando o módulo existir.
exports.getRegistry = async (req, res) => {
  try {
    const contexto = ehSuper(req) ? null
      : await carregarContextoMatriz(supabase, req.empresa_id).catch(() => null);
    const visivel = (k) => ehSuper(req)
      || templateVisivelCliente(contexto, { stable_key: k, is_system_baseline: true });
    res.status(200).json({
      permissions: PERMISSIONS.filter((p) => p.futureModule !== true && (ehSuper(req) || !p.platformOnly)),
      templates_meta: ehSuper(req) ? TEMPLATE_META
        : Object.fromEntries(Object.entries(TEMPLATE_META).filter(([k]) => visivel(k))),
      ui_enabled_templates: ehSuper(req) ? UI_ENABLED_TEMPLATE_KEYS
        : UI_ENABLED_TEMPLATE_KEYS.filter(visivel),
      financial_visibility_modes: DRIVER_FINANCIAL_VISIBILITY_MODES,
      matriz: contextoPublico(contexto),
    });
  } catch (err) {
    console.error('[permissions.getRegistry]', err?.message || err);
    res.status(500).json({ message: 'Erro ao carregar perfis.' });
  }
};

// Lista templates da empresa + mapa de permissões + contagem de usuários.
exports.listTemplates = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    // READ-ONLY: este GET NÃO provisiona templates (sem write-on-read). O baseline é
    // semeado no fluxo de CRIAÇÃO da empresa (empresaService.criarEmpresaCompleta →
    // provisionTemplatesForEmpresa) e pela migration 072 nas empresas existentes. Se
    // uma empresa legada estiver sem templates, o resolver tem safety net em código
    // (baselineTemplateFromRegistry) que evita lockout — mas a lista fica vazia aqui
    // até o provisionamento persistente rodar, o que é o comportamento correto para
    // um endpoint de leitura.
    const { data: templates, error } = await supabase
      .from('permission_templates')
      .select('id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode')
      .eq('empresa_id', empresaId)
      .order('stable_key');
    if (error) throw error;

    const ids = (templates || []).map((t) => t.id);
    let permissoes = [];
    let usuarios = [];
    if (ids.length) {
      const [permsRes, usuariosRes] = await Promise.all([
        supabase.from('permission_template_permissions').select('template_id, permission_key, allowed').in('template_id', ids),
        supabase.from('usuarios')
          .select('id, empresa_id, is_super_admin, permission_template_id')
          .eq('empresa_id', empresaId),
      ]);
      if (permsRes.error) throw permsRes.error;
      if (usuariosRes.error) throw usuariosRes.error;
      permissoes = permsRes.data || [];
      usuarios = usuariosRes.data || [];
    }
    let visiveis = templates || [];
    let usuariosContaveis = usuarios;
    if (!ehSuper(req)) {
      const idsTemplatesOcultos = idsTemplatesPlataforma(templates || [], permissoes || []);
      visiveis = visiveis.filter((t) => !idsTemplatesOcultos.has(t.id));
      const idsUsuariosOcultos = await idsUsuariosPlataforma(supabase, usuarios);
      usuariosContaveis = usuarios.filter((u) => !idsUsuariosOcultos.has(u.id));
    }
    const permByTpl = {};
    for (const row of permissoes) {
      if (!ehSuper(req) && PLATFORM_ONLY_KEYS.includes(row.permission_key)) continue;
      if (!permByTpl[row.template_id]) permByTpl[row.template_id] = {};
      if (row.allowed === true) permByTpl[row.template_id][row.permission_key] = true;
    }
    const countByTpl = {};
    for (const row of usuariosContaveis) {
      if (row.permission_template_id) {
        countByTpl[row.permission_template_id] = (countByTpl[row.permission_template_id] || 0) + 1;
      }
    }

    const contexto = await carregarContextoMatriz(supabase, empresaId).catch(() => null);
    // Entitlements da empresa-alvo (não do ator): permissão de funcionalidade
    // não contratada aparece inativa, nunca como acesso real.
    const entitlements = await carregarEntitlements(supabase, {
      empresaId, user: { id: null, is_super_admin: false, empresa_id: empresaId, tipo: 'admin' },
    }).catch(() => ({}));
    if (!ehSuper(req)) {
      visiveis = visiveis.filter((t) => templateVisivelCliente(contexto, t)
        // Downgrade: perfil fora da matriz com gente dentro continua visível
        // como legado congelado (ninguém é apagado/rebaixado), sem novas
        // atribuições — a atribuição é barrada em autorizarAtribuicao.
        || (t.stable_key !== TEMPLATE_KEYS.EMBARCADOR
          && (countByTpl[t.id] || 0) > 0));
    }
    res.status(200).json({
      matriz: contextoPublico(contexto),
      templates: visiveis.map((t) => {
        const permissions = permByTpl[t.id] || {};
        const permissoesInativas = Object.keys(permissions).filter((k) => {
          const exige = PERMISSION_BY_KEY[k]?.entitlementCodigo;
          return exige && entitlements[exige] !== true;
        });
        const naMatriz = templateVisivelCliente(contexto, t);
        return {
          ...t,
          permissions,
          permissoes_inativas: permissoesInativas,
          user_count: countByTpl[t.id] || 0,
          grupo: GRUPO_POR_PERFIL[t.stable_key] || 'Personalizados',
          escopo: escopoDoPerfil(contexto, t.stable_key),
          matriz_status: naMatriz ? 'disponivel' : 'legado_congelado',
          editable: naMatriz ? t.editable : false,
        };
      }),
    });
  } catch (err) {
    console.error('[permissions.listTemplates]', err?.message || err);
    res.status(500).json({ message: 'Erro ao listar perfis.' });
  }
};

// Atualiza um template da empresa (display_name / permissões / visibility policy).
exports.updateTemplate = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const templateId = req.params.id;
    const { display_name, permissions, driver_financial_visibility_mode } = req.body || {};

    const { data: tpl, error: tplErr } = await supabase
      .from('permission_templates')
      .select('id, editable, driver_financial_visibility_mode, stable_key, is_system_baseline')
      .eq('id', templateId).eq('empresa_id', empresaId).maybeSingle();
    if (tplErr) throw tplErr;
    if (!tpl || (!ehSuper(req) && await templateAlvoEhPlataforma(supabase, tpl))) {
      return res.status(404).json({ message: 'Perfil não encontrado.' });
    }
    if (tpl.editable === false) return res.status(409).json({ message: 'Perfil não editável.' });
    // Matriz plano/estrutura também na edição: perfil fora do plano (legado
    // de downgrade) fica congelado para o cliente; Motorista segue editável
    // pela política financeira do app. Personalizado só em plano de empresa.
    if (!ehSuper(req) && tpl.stable_key !== TEMPLATE_KEYS.MOTORISTA) {
      const contexto = await carregarContextoMatriz(supabase, empresaId).catch(() => null);
      if (!perfilPermitidoNaMatriz(contexto, tpl)) {
        return res.status(403).json({ message: mensagemForaDaMatriz(contexto) });
      }
    }

    if (!ehSuper(req) && permissions && typeof permissions === 'object'
      && PLATFORM_ONLY_KEYS.some((k) => Object.prototype.hasOwnProperty.call(permissions, k))) {
      return res.status(403).json({ message: MSG_PLATAFORMA });
    }

    // permissions: objeto { key: boolean }. Valida contra o registry e aplica via
    // RPC GUARDADA (concurrency-safe + preserva governança da empresa).
    if (permissions && typeof permissions === 'object') {
      const invalidas = Object.keys(permissions).filter((k) => !isValidPermissionKey(k));
      if (invalidas.length) return res.status(400).json({ message: 'Permissões inválidas.', invalidas });
      const allowKeys = Object.entries(permissions).filter(([, v]) => v === true).map(([k]) => k);
      // Flexibilidade por empresa: liberar além do padrão seguro é decisão
      // explícita DESTA empresa (ou do super-admin ajudando esta empresa,
      // sempre escopado por empresa_id). Só chave NOVA vira liberação
      // registrada; herança antiga ampla não se converte em decisão.
      const { data: atuais } = await supabase.from('permission_template_permissions')
        .select('permission_key').eq('template_id', templateId).eq('allowed', true);
      const jaTem = new Set((atuais || []).map((r) => r.permission_key));
      const novas = allowKeys.filter((k) => !jaTem.has(k));
      if (!ehSuper(req)) {
        const alem = await chavesAlemDoAtor(req, empresaId, novas);
        if (alem.length) return res.status(403).json({ message: MSG_CONTENCAO, permissoes: alem });
      }
      const removeKeys = Object.entries(permissions).filter(([, v]) => v !== true).map(([k]) => k);
      const { error: rpcErr } = await supabase.rpc('atualizar_template_permissions_guardando_governanca', {
        p_template_id: templateId, p_empresa_id: empresaId,
        p_allow_keys: allowKeys, p_remove_keys: removeKeys, p_actor_user_id: req.user?.uid || null,
      });
      if (rpcErr) return mapGuardError(res, rpcErr);
      req._permAudit = {
        stable_key: tpl.stable_key,
        allow_keys: allowKeys, remove_keys: removeKeys, novas_keys: novas,
        liberadas_fora_do_padrao: novas.filter(
          (k) => (FORA_DO_PADRAO_POR_PERFIL[tpl.stable_key] || []).includes(k)),
        actor_is_super_admin: ehSuper(req),
      };
      if (novas.length) {
        const { error: markErr } = await supabase.from('permission_template_permissions')
          .update({
            origem: ehSuper(req) ? 'super_admin' : 'empresa',
            liberado_por: req.user?.uid || null,
            liberado_em: new Date().toISOString(),
          })
          .eq('template_id', templateId).in('permission_key', novas);
        // Pré-migration 138 a marca não existe: padrão seguro continua valendo
        // na leitura (fail-safe) e a auditoria abaixo registra a decisão.
        if (markErr) console.error('[permissions.updateTemplate] marca de liberação falhou:', markErr.message);
        req._permAudit.marca_liberacao_ok = !markErr;
      }
    }

    const patch = {};
    if (typeof display_name === 'string' && display_name.trim()) patch.display_name = display_name.trim();
    if (driver_financial_visibility_mode !== undefined) {
      if (driver_financial_visibility_mode !== null && !DRIVER_FINANCIAL_VISIBILITY_MODES.includes(driver_financial_visibility_mode)) {
        return res.status(400).json({ message: 'Modo de visibilidade financeira inválido.' });
      }
      patch.driver_financial_visibility_mode = driver_financial_visibility_mode;
    }
    if (Object.keys(patch).length) {
      patch.updated_at = new Date().toISOString();
      await supabase.from('permission_templates').update(patch).eq('id', templateId).eq('empresa_id', empresaId);
    }

    await supabase.from('permission_change_events').insert({
      empresa_id: empresaId, action: 'template.updated', actor_user_id: req.user?.uid || null,
      target_type: 'template', target_id: templateId,
      metadata: {
        permissions_changed: !!permissions, meta_changed: Object.keys(patch).length > 0,
        ...(req._permAudit || {}),
      },
    }).then(() => {}, () => {});

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[permissions.updateTemplate]', err?.message || err);
    res.status(500).json({ message: 'Erro ao atualizar perfil.' });
  }
};

// Efetivo + template + overrides de um usuário-alvo da empresa.
exports.getUserPermissions = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const usuarioId = req.params.id;
    const { data: alvo, error } = await supabase
      .from('usuarios')
      .select('id, nome, tipo, status, is_super_admin, permission_template_id, empresa_id, empresas!usuarios_empresa_id_fkey(tipo)')
      .eq('id', usuarioId).eq('empresa_id', empresaId).maybeSingle();
    if (error) throw error;
    if (!alvo || await alvoPlataformaParaCliente(req, alvo)) {
      return res.status(404).json({ message: 'Usuário não encontrado.' });
    }

    const { data: ovs, error: ovsError } = await supabase
      .from('user_permission_overrides')
      .select('permission_key, effect')
      .eq('usuario_id', usuarioId)
      .eq('empresa_id', empresaId);
    if (ovsError) throw ovsError;

    const eff = await loadEffectivePermissions(supabase, {
      uid: alvo.id, tipo: alvo.tipo, is_super_admin: alvo.is_super_admin === true,
      empresa_id: alvo.empresa_id, empresa_tipo: alvo.empresas?.tipo ?? null,
    });
    const overridesVisiveis = (ovs || []).filter(
      (o) => ehSuper(req) || !PLATFORM_ONLY_KEYS.includes(o.permission_key),
    );
    const effectiveVisivel = Object.fromEntries(
      Object.entries(eff.permissions || {}).filter(
        ([key]) => ehSuper(req) || !PLATFORM_ONLY_KEYS.includes(key),
      ),
    );

    res.status(200).json({
      usuario: { id: alvo.id, nome: alvo.nome, tipo: alvo.tipo, status: alvo.status },
      permission_template_id: alvo.permission_template_id,
      overrides: Object.fromEntries(overridesVisiveis.map((o) => [o.permission_key, o.effect])),
      effective: effectiveVisivel,
      driver_financial_visibility: eff.driverFinancialVisibility,
    });
  } catch (err) {
    console.error('[permissions.getUserPermissions]', err?.message || err);
    res.status(500).json({ message: 'Erro ao carregar permissões do usuário.' });
  }
};

// Atribui template (guardado contra último admin).
exports.assignTemplate = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const usuarioId = req.params.id;
    const { template_id, escopo } = req.body || {};
    if (!template_id) return res.status(400).json({ message: 'template_id obrigatório.' });
    const alvo = await buscarAlvoVisivel(req, empresaId, usuarioId);
    if (!alvo) return res.status(404).json({ message: 'Usuário não encontrado.' });
    const { data: tplAlvo, error: tplError } = await supabase.from('permission_templates')
      .select('id, stable_key, is_system_baseline').eq('id', template_id).eq('empresa_id', empresaId).maybeSingle();
    if (tplError) throw tplError;
    if (!tplAlvo || (!ehSuper(req) && await templateAlvoEhPlataforma(supabase, tplAlvo))) {
      return res.status(404).json({ message: 'Perfil não encontrado.' });
    }
    if (!ehSuper(req)) {
      const { data: chaves } = await supabase.from('permission_template_permissions')
        .select('permission_key').eq('template_id', template_id)
        .in('permission_key', PLATFORM_ONLY_KEYS).eq('allowed', true);
      if ((chaves || []).length) return res.status(403).json({ message: MSG_PLATAFORMA });
    }

    // Embarcador e identidade externa (portal): nunca atribuivel na equipe.
    // Motorista so para conta tipo motorista — atribuir a usuario interno
    // pulava matriz/contencao/escopo e concedia freight.view etc.
    if (!ehSuper(req) && tplAlvo.stable_key === TEMPLATE_KEYS.EMBARCADOR) {
      return res.status(403).json({ message: 'Embarcador é identidade externa do portal, não perfil da equipe.' });
    }
    if (!ehSuper(req) && tplAlvo.stable_key === TEMPLATE_KEYS.MOTORISTA && alvo.tipo !== 'motorista') {
      return res.status(403).json({ message: 'Perfil Motorista só pode ser atribuído a conta de motorista.' });
    }

    // Matriz plano/estrutura + contenção + escopo, mesma autoridade da tela
    // de Usuários. Motorista (conta motorista) tem fluxo próprio e fica fora.
    let autorizacao = { membership: null, escopo_rotulo: null };
    if (tplAlvo.stable_key !== TEMPLATE_KEYS.MOTORISTA
      && tplAlvo.stable_key !== TEMPLATE_KEYS.EMBARCADOR) {
      const { autorizarAtribuicao } = require('../services/permissions/assignableTemplates');
      autorizacao = await autorizarAtribuicao(supabase, {
        actor: { ...req.user, empresa_id: empresaId },
        empresaId, templateId: template_id, escopo: escopo || {}, usuarioId,
      });
      if (!autorizacao.ok) return res.status(autorizacao.status).json({ message: autorizacao.message });
    }

    // Snapshot anterior é a base da restauração compensatória: se a
    // leitura falhar, NÃO gravar o template novo — restaurar a partir de
    // um snapshot presumido (null) destruiria o estado real.
    const { data: alvoAntes, error: erroAlvoAntes } = await supabase.from('usuarios')
      .select('permission_template_id, tipo').eq('id', usuarioId).eq('empresa_id', empresaId).maybeSingle();
    if (erroAlvoAntes) throw erroAlvoAntes;
    if (!alvoAntes) return res.status(404).json({ message: 'Usuário não encontrado.' });
    const { data, error } = await supabase.rpc('atribuir_template_guardando_ultimo_admin', {
      p_usuario_id: usuarioId, p_empresa_id: empresaId, p_template_id: template_id, p_actor_user_id: req.user?.uid || null,
    });
    if (error) return mapGuardError(res, error);
    if (autorizacao.membership) {
      try {
        const { aplicarMembershipEscopo } = require('../services/permissions/perfilPlanoEstrutura');
        await aplicarMembershipEscopo(supabase, {
          empresaId, usuarioId, actorId: req.user?.uid || null, membership: autorizacao.membership,
        });
      } catch (membershipError) {
        console.error('[permissions.assignTemplate] vínculo de escopo falhou:', membershipError?.message || membershipError);
        // M1 (gêmeo do adminController): restaura o estado anterior
        // REAL — inclusive template null e o tipo sobrescrito pela RPC
        // — pelo helper único (RPC 154 sob advisory lock; fallback
        // pré-154). Antes: anterior null não restaurava, o { error } da
        // restauração era engolido pelo .catch e a resposta declarava
        // "perfil anterior foi mantido" sem prova. Agora recusa/falha
        // vira compensacao_incompleta nomeando a etapa.
        const restauracao = await restaurarTemplateAnterior(supabase, {
          empresaId,
          usuarioId,
          actorId: req.user?.uid || null,
          templateAnterior: alvoAntes?.permission_template_id ?? null,
          tipoAnterior: alvoAntes?.tipo ?? null,
          templateGravado: template_id,
          motivo: 'vinculo_escopo_falhou',
        });
        if (!restauracao.ok) {
          console.error(`[permissions.assignTemplate] restauração do perfil anterior falhou id=${usuarioId} via=${restauracao.via} etapa=${restauracao.etapa}:`,
            restauracao.erro?.message || restauracao.erro, '— preservar para recuperação');
          const comp = {
            completa: false,
            falhas: [{ etapa: restauracao.etapa, id: usuarioId }],
          };
          return res.status(500).json({
            message: restauracao.etapa === 'perfil_anterior_auditoria'
              ? 'Não foi possível vincular o escopo. O perfil anterior foi restaurado, mas o registro de auditoria da restauração falhou.'
              : 'Não foi possível vincular o escopo nem restaurar o perfil anterior automaticamente.',
            ...camposCompensacaoIncompleta(comp, { incluirIds: true }),
          });
        }
        return res.status(500).json({ message: 'Não foi possível vincular o escopo. O perfil anterior foi mantido.' });
      }
    }
    await supabase.from('permission_change_events').insert({
      empresa_id: empresaId, action: 'user.template_changed',
      actor_user_id: req.user?.uid || null, target_type: 'user', target_id: usuarioId,
      metadata: { stable_key: tplAlvo.stable_key, actor_is_super_admin: ehSuper(req) },
    }).then(() => {}, (e) => console.error('[permissions.assignTemplate] auditoria falhou:', e?.message));
    res.status(200).json({ ok: true, usuario: data, escopo_rotulo: autorizacao.escopo_rotulo || null });
  } catch (err) {
    console.error('[permissions.assignTemplate]', err?.message || err);
    res.status(500).json({ message: 'Erro ao atribuir perfil.' });
  }
};

// Define/remove override (allow|deny|inherit), guardado contra último admin.
exports.setOverride = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const usuarioId = req.params.id;
    const { permission_key, effect } = req.body || {};
    if (!permission_key || !isValidPermissionKey(permission_key)) return res.status(400).json({ message: 'permission_key inválida.' });
    if (!['allow', 'deny', 'inherit'].includes(effect)) return res.status(400).json({ message: 'effect inválido (allow|deny|inherit).' });
    const alvo = await buscarAlvoVisivel(req, empresaId, usuarioId);
    if (!alvo) return res.status(404).json({ message: 'Usuário não encontrado.' });
    if (!ehSuper(req) && PLATFORM_ONLY_KEYS.includes(permission_key)) {
      return res.status(403).json({ message: MSG_PLATAFORMA });
    }
    if (effect === 'allow' && (await chavesAlemDoAtor(req, empresaId, [permission_key])).length) {
      return res.status(403).json({ message: MSG_CONTENCAO, permissoes: [permission_key] });
    }

    const { error } = await supabase.rpc('set_user_override_guardando_governanca', {
      p_usuario_id: usuarioId, p_empresa_id: empresaId, p_permission_key: permission_key, p_effect: effect, p_actor_user_id: req.user?.uid || null,
    });
    if (error) return mapGuardError(res, error);
    // Exceção individual é a via fina da flexibilidade: libera além do padrão
    // só para este profissional, nesta empresa, com auditoria.
    const { data: tplAlvo } = alvo.permission_template_id
      ? await supabase.from('permission_templates').select('stable_key')
        .eq('id', alvo.permission_template_id).eq('empresa_id', empresaId).maybeSingle()
      : { data: null };
    await supabase.from('permission_change_events').insert({
      empresa_id: empresaId,
      action: effect === 'inherit' ? 'user.override_removed' : 'user.override_set',
      actor_user_id: req.user?.uid || null,
      target_type: 'user', target_id: usuarioId,
      permission_key, after_value: effect,
      metadata: {
        stable_key: tplAlvo?.stable_key || null,
        fora_do_padrao: (FORA_DO_PADRAO_POR_PERFIL[tplAlvo?.stable_key] || []).includes(permission_key),
        actor_is_super_admin: ehSuper(req),
      },
    }).then(() => {}, (e) => console.error('[permissions.setOverride] auditoria falhou:', e?.message));
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[permissions.setOverride]', err?.message || err);
    res.status(500).json({ message: 'Erro ao definir override.' });
  }
};

// Ajustes do motorista: pode_criar_frete / pode_finalizar_viagem / visibilidade financeira.
exports.updateMotorista = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const motoristaId = req.params.id;
    const { pode_criar_frete, pode_finalizar_viagem, financial_visibility_mode } = req.body || {};

    const { data: mot, error: motErr } = await supabase
      .from('motoristas').select('id, empresa_id').eq('id', motoristaId).eq('empresa_id', empresaId).maybeSingle();
    if (motErr) throw motErr;
    if (!mot) return res.status(404).json({ message: 'Motorista não encontrado.' });
    const { data: motorista, error: motoristaError } = await supabase
      .from('usuarios')
      .select('id, empresa_id, is_super_admin, permission_template_id')
      .eq('id', motoristaId).eq('empresa_id', empresaId).maybeSingle();
    if (motoristaError) throw motoristaError;
    if (!motorista || await alvoPlataformaParaCliente(req, motorista)) {
      return res.status(404).json({ message: 'Motorista não encontrado.' });
    }

    const patch = {};
    if (pode_criar_frete !== undefined) patch.pode_criar_frete = Boolean(pode_criar_frete);
    if (pode_finalizar_viagem !== undefined) patch.pode_finalizar_viagem = Boolean(pode_finalizar_viagem);
    if (financial_visibility_mode !== undefined) {
      if (financial_visibility_mode !== null && !DRIVER_FINANCIAL_VISIBILITY_MODES.includes(financial_visibility_mode)) {
        return res.status(400).json({ message: 'Modo de visibilidade financeira inválido.' });
      }
      patch.financial_visibility_mode = financial_visibility_mode;
    }
    if (!Object.keys(patch).length) return res.status(400).json({ message: 'Nada para atualizar.' });

    const { error: updErr } = await supabase.from('motoristas').update(patch).eq('id', motoristaId).eq('empresa_id', empresaId);
    if (updErr) throw updErr;

    if (patch.financial_visibility_mode !== undefined) {
      await supabase.from('permission_change_events').insert({
        empresa_id: empresaId, action: 'user.financial_visibility_changed', actor_user_id: req.user?.uid || null,
        target_type: 'user', target_id: motoristaId, after_value: String(patch.financial_visibility_mode),
      }).then(() => {}, () => {});
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[permissions.updateMotorista]', err?.message || err);
    res.status(500).json({ message: 'Erro ao atualizar motorista.' });
  }
};

function mapGuardError(res, error) {
  const msg = String(error.message || '');
  if (/ultimo_admin_da_empresa/.test(msg)) {
    return res.status(409).json({ message: 'A empresa ficaria sem administrador válido. Promova outro administrador antes.' });
  }
  if (/usuario_nao_encontrado|template_nao_encontrado/.test(msg)) {
    return res.status(404).json({ message: 'Registro não encontrado.' });
  }
  if (/template_nao_editavel/.test(msg)) {
    return res.status(409).json({ message: 'Perfil não editável.' });
  }
  if (/override_effect_invalido|guarda_admin_payload_invalido/.test(msg)) {
    return res.status(400).json({ message: 'Requisição inválida.' });
  }
  console.error('[permissions.guard]', msg);
  return res.status(500).json({ message: 'Erro ao aplicar mudança de permissão.' });
}
