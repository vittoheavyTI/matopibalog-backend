'use strict';

// assignableTemplates — quais PERFIS DE ACESSO um ator pode atribuir a outra pessoa.
//
// O PROBLEMA QUE ISTO RESOLVE. A arquitetura de permissões (P2, migration 072) já
// tem tudo: templates por empresa, overrides, resolver único. Mas a única forma de
// listar templates era `GET /permissions/templates`, protegida por
// `permissions.manage` — a capability de EDITAR o que um perfil significa. Quem
// tinha apenas `users.manage` (montar a equipe) não conseguia nem ver os perfis
// para escolher um. Na prática, criar usuário virou "criar administrador", e a
// empresa não conseguia montar time.
//
// Ler um perfil para ATRIBUIR e editar o que ele SIGNIFICA são autoridades
// diferentes. Este módulo é a primeira; `permissions.manage` continua sendo a
// segunda, intocada.
//
// A REGRA DE NÃO-ESCALAÇÃO (§14/§15). Separar as autoridades abre uma porta:
// alguém com `users.manage` poderia se promover criando um administrador. A regra
// é de contenção, e é decidida SEMPRE no servidor:
//
//   um ator só pode atribuir um perfil cujas permissões efetivas estejam
//   CONTIDAS nas dele.
//
// Assim um gerente com `users.manage` cria operadores e outros gerentes iguais ou
// menores, e nunca um administrador. Já um administrador de verdade — que tem
// todas as permissões — continua podendo delegar administração (§16), porque o
// conjunto dele contém o do template Administrador.
//
// Super-admin é break-glass da plataforma e não passa por contenção, mas continua
// obrigado a escolher a empresa-alvo explicitamente.

const { loadEffectivePermissions, carregarEntitlements } = require('./permissionResolver');
const { TEMPLATE_META, UI_ENABLED_TEMPLATE_KEYS, TEMPLATE_KEYS, SUPPORT_TEMPLATE_KEYS, SUPPORT_ASSIGNABLE_BY_SENIOR, PERMISSION_BY_KEY, TEMPLATE_BASELINE_ALLOW, LEGACY_TIPO_TO_TEMPLATE, PLATFORM_ONLY_KEYS } = require('./permissionRegistry');
const {
  GRUPO_POR_PERFIL, carregarContextoMatriz, contextoPublico,
  perfilPermitidoNaMatriz, perfilExternoPermitidoNaMatriz, mensagemForaDaMatriz, escopoDoPerfil,
  validarEscopoAtribuicao,
} = require('./perfilPlanoEstrutura');

// Perfis que descrevem gente de FORA da operação interna da transportadora. Não
// aparecem como opção ao montar a equipe: motorista tem fluxo próprio (exige linha
// em `motoristas`), e embarcador é identidade externa do Portal, que nem sequer
// vive em `usuarios`.
// Embarcador passou a ser atribuível na criação de usuários como perfil
// EXTERNO: não cria conta interna; provisiona organização+convite do Portal.
const NAO_ATRIBUIVEIS_NA_EQUIPE = new Set([TEMPLATE_KEYS.MOTORISTA]);

// TEAM-FUNC-02 — POR QUE O ENTITLEMENT ENTRA AQUI.
//
// A contenção comparava as permissões CRUAS do template alvo (lidas de
// `permission_template_permissions`) contra o EFETIVO do ator. São grandezas
// diferentes: o efetivo passa por um gate de entitlement que nega, antes de
// qualquer template, toda chave cuja funcionalidade a empresa não contratou.
//
// O resultado era absurdo e reproduzível. Na Empresa Alfa, cujo plano não inclui
// `operation_campaign` nem `estrutura_operacional`, o efetivo do Administrador não
// tem `campaign.*` — mas o template Administrador, cru, tem. Logo `contido()` dava
// falso e **o administrador não conseguia atribuir nem o próprio perfil**. Sobrava
// só Financeiro, o único baseline sem capacidade gated; numa empresa com plano
// menor, sobrava zero. Quanto menor o plano, menos time a empresa conseguia
// montar — o oposto do que faz sentido.
//
// A correção é comparar efetivo com efetivo. Uma capacidade que a empresa não
// contratou não é "acesso a mais" que o ator estaria concedendo: ela não existe
// para ninguém naquela empresa, e não pode pesar na contenção.
function filtrarPorEntitlement(permissoes, entitlements) {
  const efetivas = new Set();
  for (const key of permissoes) {
    const meta = PERMISSION_BY_KEY[key];
    const exige = meta && meta.entitlementCodigo;
    if (exige && entitlements[exige] !== true) continue;
    efetivas.add(key);
  }
  return efetivas;
}

/**
 * Permissões efetivas de um template, resolvidas do banco.
 * Retorna Set das chaves permitidas.
 */
async function permissoesDoTemplate(supabase, templateId) {
  const { data, error } = await supabase
    .from('permission_template_permissions')
    .select('permission_key, allowed')
    .eq('template_id', templateId);
  if (error) throw error;
  const set = new Set();
  for (const row of data || []) if (row.allowed) set.add(row.permission_key);
  return set;
}

/**
 * O ator pode delegar este conjunto de permissões?
 *
 * Contenção pura: tudo que o template concede precisa existir no efetivo do ator.
 * Nada de lista de exceções — uma regra que dependa de enumerar perfis
 * "perigosos" erra silenciosamente quando alguém cria um perfil novo.
 */

// Chaves baseline AUSENTES no template do ator não são negação: são template
// criado antes de a chave entrar no registry (ex.: Administrador sem
// finance.tax.view/partner_network.view, que o Comercial já tinha — e o
// Comercial sumia da lista). A contenção compara contra o efetivo + as chaves
// baseline que faltam como linha no template do ator. Linha allowed=false
// (edição deliberada da empresa) e override deny continuam barrando.
async function efetivoComBaselineAusente(supabase, actor, empresaId, efetivo) {
  try {
    const uid = actor?.uid || actor?.id;
    if (!uid || !empresaId) return efetivo;
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('id, tipo, permission_template_id')
      .eq('id', uid)
      .eq('empresa_id', empresaId)
      .maybeSingle();
    if (!usuario) return efetivo;
    let template = null;
    if (usuario.permission_template_id) {
      const { data } = await supabase
        .from('permission_templates')
        .select('id, stable_key, is_system_baseline')
        .eq('id', usuario.permission_template_id)
        .eq('empresa_id', empresaId)
        .maybeSingle();
      template = data;
    }
    if (!template) {
      const stableKey = LEGACY_TIPO_TO_TEMPLATE[usuario.tipo] || null;
      if (!stableKey) return efetivo;
      const { data } = await supabase
        .from('permission_templates')
        .select('id, stable_key, is_system_baseline')
        .eq('empresa_id', empresaId)
        .eq('stable_key', stableKey)
        .maybeSingle();
      template = data;
    }
    if (!template || template.is_system_baseline !== true) return efetivo;
    const baseline = TEMPLATE_BASELINE_ALLOW[template.stable_key] || [];
    if (baseline.length === 0) return efetivo;
    const [{ data: linhas }, { data: overrides }] = await Promise.all([
      supabase.from('permission_template_permissions')
        .select('permission_key, allowed').eq('template_id', template.id),
      supabase.from('user_permission_overrides')
        .select('permission_key, effect').eq('usuario_id', uid),
    ]);
    const existentes = new Set((linhas || []).map((l) => l.permission_key));
    const negadas = new Set((overrides || []).filter((o) => o.effect === 'deny').map((o) => o.permission_key));
    const resultado = { ...efetivo };
    for (const key of baseline) {
      if (!existentes.has(key) && !negadas.has(key)) resultado[key] = true;
    }
    return resultado;
  } catch (_) {
    return efetivo; // contenção continua valendo com o efetivo cru
  }
}

function contido(permissoesDoAlvo, efetivoDoAtor) {
  for (const key of permissoesDoAlvo) {
    if (efetivoDoAtor[key] !== true) return false;
  }
  return true;
}

/**
 * Lista os perfis de acesso que ESTE ator pode atribuir dentro DESTA empresa.
 *
 * Devolve já filtrado: o cliente nunca recebe a lista completa para decidir
 * segurança por conta própria (§18). O que não pode ser atribuído simplesmente
 * não chega.
 *
 * @returns {{itens: Array<{id,stable_key,nome,descricao,resumo:string[],editavel:boolean}>}}
 */
async function listarPerfisAtribuiveis(supabase, { actor, empresaId }) {
  if (!empresaId) return { itens: [], matriz: null };
  const contexto = await carregarContextoMatriz(supabase, empresaId);

  const { data: templates, error } = await supabase
    .from('permission_templates')
    .select('id, stable_key, display_name, descricao, is_system_baseline, editable')
    .eq('empresa_id', empresaId)
    .order('stable_key');
  if (error) throw error;

  const isSuperAdmin = actor?.is_super_admin === true;
  const efetivoDoAtor = isSuperAdmin ? null : await efetivoComBaselineAusente(
    supabase, actor, empresaId,
    (await loadEffectivePermissions(supabase, actor))?.permissions || {},
  );
  // Os entitlements da EMPRESA-ALVO, não os do ator: é a empresa que contrata
  // funcionalidade, e é nela que o perfil vai valer.
  const entitlements = isSuperAdmin ? null : await carregarEntitlements(supabase, { empresaId, user: actor });

  const itens = [];
  for (const t of templates || []) {
    if (NAO_ATRIBUIVEIS_NA_EQUIPE.has(t.stable_key)) continue;

    // Baselines "preparados" mas ainda não habilitados na UI ficam de fora, a menos
    // que a empresa os tenha customizado (aí são perfis reais que ela usa).
    const baselineOculto = t.is_system_baseline
      && !UI_ENABLED_TEMPLATE_KEYS.includes(t.stable_key);
    if (baselineOculto) continue;

    // Matriz plano/estrutura: perfil de equipe fora do plano não é oferecido
    // nem ao super-admin (capacidade é da empresa-alvo). Suporte é plataforma,
    // não equipe do cliente, e segue a regra própria abaixo.
    const ehEmbarcador = t.stable_key === TEMPLATE_KEYS.EMBARCADOR;
    if (ehEmbarcador) {
      if (!perfilExternoPermitidoNaMatriz(contexto, t)) continue;
      // Só quem gerencia o portal (ou super-admin) convida embarcador.
      if (!isSuperAdmin && efetivoDoAtor?.['shipper_portal.manage'] !== true) continue;
    } else if (!SUPPORT_TEMPLATE_KEYS.includes(t.stable_key)
      && !perfilPermitidoNaMatriz(contexto, t)) continue;

    const permissoes = await permissoesDoTemplate(supabase, t.id);
    // Fila de suporte é da plataforma: cliente/gestor não atribui analista.
    // Exceção estreita: Sênior (support.team.manage) só lista Júnior/Pleno.
    const ehSeniorSuporte = !isSuperAdmin && efetivoDoAtor?.['support.team.manage'] === true
      && efetivoDoAtor?.['users.manage'] !== true;
    if (ehSeniorSuporte && !SUPPORT_ASSIGNABLE_BY_SENIOR.includes(t.stable_key)) continue;
    if (!isSuperAdmin && (SUPPORT_TEMPLATE_KEYS.includes(t.stable_key)
      || PLATFORM_ONLY_KEYS.some((k) => permissoes.has(k)))) {
      if (!(ehSeniorSuporte && SUPPORT_ASSIGNABLE_BY_SENIOR.includes(t.stable_key))) continue;
    }
    const efetivasDoPerfil = isSuperAdmin
      ? permissoes
      : filtrarPorEntitlement(permissoes, entitlements);
    if (!isSuperAdmin && !contido(efetivasDoPerfil, efetivoDoAtor)) continue;

    const meta = TEMPLATE_META[t.stable_key] || {};
    itens.push({
      id: t.id,
      stable_key: t.stable_key,
      nome: t.display_name || meta.display_name || t.stable_key,
      descricao: t.descricao || meta.descricao || null,
      // O resumo descreve o que a pessoa VAI conseguir fazer nesta empresa —
      // prometer uma capacidade não contratada seria mentir na tela.
      resumo: ehEmbarcador ? ['Portal do Embarcador: solicita e acompanha os próprios transportes'] : resumirCapacidades(isSuperAdmin ? permissoes : efetivasDoPerfil),
      editavel: t.editable !== false,
      grupo: GRUPO_POR_PERFIL[t.stable_key] || 'Personalizados',
      externo: ehEmbarcador,
      escopo: escopoDoPerfil(contexto, t.stable_key),
    });
  }

  return { itens, matriz: contextoPublico(contexto) };
}

/**
 * Autoriza (ou nega) a atribuição de UM template específico.
 *
 * Chamado antes de gravar. Não confia no que a tela mandou: reconfere a empresa do
 * template e a contenção. Um `template_id` de outra empresa é tratado como
 * inexistente — enumerar UUID não deve revelar nada.
 *
 * @returns {{ok:true, template:object} | {ok:false, status:number, message:string}}
 */
async function autorizarAtribuicao(supabase, { actor, empresaId, templateId, escopo = {}, usuarioId = null }) {
  if (!templateId) {
    return { ok: false, status: 400, message: 'Escolha o perfil de acesso do usuário.' };
  }

  const { data: template, error } = await supabase
    .from('permission_templates')
    .select('id, stable_key, display_name, empresa_id, is_system_baseline')
    .eq('id', templateId)
    .eq('empresa_id', empresaId)
    .maybeSingle();
  if (error) throw error;
  if (!template) {
    return { ok: false, status: 404, message: 'Perfil de acesso não encontrado.' };
  }

  if (NAO_ATRIBUIVEIS_NA_EQUIPE.has(template.stable_key)) {
    return { ok: false, status: 400, message: 'Motoristas são cadastrados pela tela de Motoristas.' };
  }
  if (template.stable_key === TEMPLATE_KEYS.EMBARCADOR) {
    if (usuarioId) return { ok: false, status: 400, message: 'Embarcador é perfil externo: crie um novo usuário com esse perfil para enviar o convite do Portal.' };
    const contextoExterno = await carregarContextoMatriz(supabase, empresaId);
    if (!perfilExternoPermitidoNaMatriz(contextoExterno, template)) return { ok: false, status: 403, message: mensagemForaDaMatriz(contextoExterno) };
    if (actor?.is_super_admin !== true) {
      const efetivo = (await loadEffectivePermissions(supabase, actor))?.permissions || {};
      if (efetivo['shipper_portal.manage'] !== true) return { ok: false, status: 403, message: 'Convidar embarcador exige permissão para gerenciar o Portal do Embarcador.' };
    }
    return { ok: true, template, contexto: contextoExterno, membership: null, escopo_rotulo: 'Portal do Embarcador (externo)', externo: true };
  }

  // Matriz plano/estrutura + vínculo de escopo, reconferidos na gravação.
  // Suporte (plataforma) não é equipe do cliente e não passa pela matriz.
  let contexto = null;
  let escopoValidado = { ok: true, membership: null, rotulo: null };
  if (!SUPPORT_TEMPLATE_KEYS.includes(template.stable_key)) {
    contexto = await carregarContextoMatriz(supabase, empresaId);
    if (!perfilPermitidoNaMatriz(contexto, template)) {
      return { ok: false, status: 403, message: mensagemForaDaMatriz(contexto) };
    }
    let membershipsExistentes = [];
    if (usuarioId) {
      const { data } = await supabase
        .from('usuario_operacional_memberships')
        .select('id, scope_level, unidade_operacional_id, regiao_operacional_id, grupo_id, status')
        .eq('usuario_id', usuarioId).eq('empresa_id', empresaId).eq('status', 'ativo');
      membershipsExistentes = data || [];
    }
    escopoValidado = validarEscopoAtribuicao(contexto, template, escopo || {}, membershipsExistentes);
    if (!escopoValidado.ok) return escopoValidado;
    if (escopoValidado.membership && actor?.is_super_admin !== true) {
      // Criar vínculo isolado é delegação de escopo: exige gerenciar a
      // estrutura e delegar só dentro do próprio escopo.
      const efetivo = (await loadEffectivePermissions(supabase, actor))?.permissions || {};
      if (efetivo['estrutura_operacional.gerenciar'] !== true) {
        return {
          ok: false, status: 403,
          message: 'Vincular filial/região exige permissão para gerenciar a Estrutura Operacional. Peça a um administrador.',
        };
      }
      const { resolverEscopoOperacional, canDelegateScope } = require('../operationalScopeService');
      const actorScope = await resolverEscopoOperacional(
        { user: actor, empresa_id: empresaId, query: {}, body: {} },
        { supabase, empresaId, cache: false },
      );
      let regionRows = [];
      if (escopoValidado.membership.scope_level === 'REGIONAL') {
        const { data } = await supabase
          .from('regiao_operacional_unidades')
          .select('regiao_id, unidade_operacional_id, status')
          .eq('regiao_id', escopoValidado.membership.regiao_operacional_id);
        regionRows = data || [];
      }
      const delegacao = canDelegateScope(actorScope, escopoValidado.membership, regionRows);
      if (!delegacao.ok) {
        return { ok: false, status: 403, message: 'Você só pode vincular filial/região dentro do seu próprio escopo.' };
      }
    }
  }

  if (actor?.is_super_admin === true) {
    return { ok: true, template, contexto, membership: escopoValidado.membership, escopo_rotulo: escopoValidado.rotulo };
  }
  // Sênior só concede Júnior/Pleno; Sênior e legado só super-admin.
  const efetivoPrevio = (await loadEffectivePermissions(supabase, actor))?.permissions || {};
  const ehSeniorSuporte = efetivoPrevio['support.team.manage'] === true
    && efetivoPrevio['users.manage'] !== true;
  if (ehSeniorSuporte && !SUPPORT_ASSIGNABLE_BY_SENIOR.includes(template.stable_key)) {
    return { ok: false, status: 403, message: 'Analista Sênior só cria ou promove Analista Júnior e Pleno de Suporte TI.' };
  }
  if (SUPPORT_TEMPLATE_KEYS.includes(template.stable_key)
    && !(ehSeniorSuporte && SUPPORT_ASSIGNABLE_BY_SENIOR.includes(template.stable_key))) {
    return { ok: false, status: 403, message: 'Permissões da fila de suporte são da plataforma: só o super-admin concede, exceto Júnior/Pleno pelo Analista Sênior.' };
  }

  const [permissoes, efetivoResolvido, entitlements] = await Promise.all([
    permissoesDoTemplate(supabase, template.id),
    loadEffectivePermissions(supabase, actor),
    carregarEntitlements(supabase, { empresaId, user: actor }),
  ]);
  const efetivoDoAtor = await efetivoComBaselineAusente(
    supabase, actor, empresaId, efetivoResolvido?.permissions || {},
  );

  if (PLATFORM_ONLY_KEYS.some((k) => permissoes.has(k))
    && !(ehSeniorSuporte && SUPPORT_ASSIGNABLE_BY_SENIOR.includes(template.stable_key))) {
    return { ok: false, status: 403, message: 'Permissões da fila de suporte são da plataforma: só o super-admin concede, exceto Júnior/Pleno pelo Analista Sênior.' };
  }
  // Mesmo critério da listagem — filtro de tela e regra de gravação não podem
  // divergir, senão a lista oferece o que a gravação recusa.
  if (!contido(filtrarPorEntitlement(permissoes, entitlements), efetivoDoAtor)) {
    // Deliberadamente explica o motivo sem listar as permissões que faltam: a
    // pessoa precisa saber que o caminho é pedir a um administrador, não
    // descobrir quais chaves tentar.
    return {
      ok: false,
      status: 403,
      message: 'Você não pode conceder um perfil com mais acesso do que o seu. '
        + 'Peça a um administrador para criar este usuário.',
    };
  }

  return { ok: true, template, contexto, membership: escopoValidado.membership, escopo_rotulo: escopoValidado.rotulo };
}

// Resumo curto e humano do que o perfil permite (§51). Não é a matriz de
// permissões — é a frase que responde "o que essa pessoa vai poder fazer?".
const RESUMO_POR_AREA = [
  { rotulo: 'Gerenciar usuários e permissões', chaves: ['users.manage', 'permissions.manage'] },
  { rotulo: 'Financeiro', chaves: ['finance.operational.view', 'reports.financial.view'] },
  { rotulo: 'Fretes e operação', chaves: ['freight.manage', 'campaign.create'] },
  { rotulo: 'Motoristas', chaves: ['drivers.manage'] },
  { rotulo: 'Frota', chaves: ['fleet.manage', 'fleet.view'] },
  { rotulo: 'Relatórios', chaves: ['reports.view', 'reports.financial.view'] },
  { rotulo: 'Pedidos de embarcadores', chaves: ['shipper_portal.requests.review'] },
];

function resumirCapacidades(permissoes) {
  const resumo = [];
  for (const area of RESUMO_POR_AREA) {
    if (area.chaves.some((k) => permissoes.has(k))) resumo.push(area.rotulo);
  }
  return resumo;
}

module.exports = {
  listarPerfisAtribuiveis,
  autorizarAtribuicao,
  permissoesDoTemplate,
  NAO_ATRIBUIVEIS_NA_EQUIPE,
};
