'use strict';

// Matriz de perfis por plano e estrutura (2026-12-17).
//
// Plano controla capacidade; perfil controla função; vínculo controla escopo.
// - Autônomo Solo: nenhum perfil de painel (só Motorista no app).
// - Autônomo + Admin: somente Administrador no painel.
// - Empresa: perfis básicos, especialistas, hierárquicos e personalizados.
// - Isolamento por filial/região só com entitlement efetivo
//   `estrutura_operacional` (plano, add-on, cortesia ou negociação). Sem ele,
//   Gerente de Filial/Regional/Nacional é hierarquia interna com escopo
//   honesto "empresa inteira" — nunca promessa de isolamento inexistente.
// - Downgrade/perda de add-on não apaga nem rebaixa ninguém: congela novas
//   atribuições isoladas e mantém o acesso legado até ajuste do administrador.

const { TEMPLATE_KEYS, SUPPORT_TEMPLATE_KEYS } = require('./permissionRegistry');
const { resolverEntitlement } = require('../entitlementDomainService');

const PERFIS_EQUIPE_EMPRESA = Object.freeze([
  TEMPLATE_KEYS.ADMINISTRADOR,
  TEMPLATE_KEYS.GESTOR,
  TEMPLATE_KEYS.OPERADOR,
  TEMPLATE_KEYS.GERENTE_FROTA,
  TEMPLATE_KEYS.GERENTE_FILIAL,
  TEMPLATE_KEYS.GERENTE_REGIONAL,
  TEMPLATE_KEYS.GERENTE_NACIONAL,
  TEMPLATE_KEYS.FINANCEIRO,
  TEMPLATE_KEYS.COMERCIAL,
]);

const GRUPO_POR_PERFIL = Object.freeze({
  [TEMPLATE_KEYS.ADMINISTRADOR]: 'Essenciais',
  [TEMPLATE_KEYS.GESTOR]: 'Essenciais',
  [TEMPLATE_KEYS.OPERADOR]: 'Essenciais',
  [TEMPLATE_KEYS.GERENTE_FROTA]: 'Gestão e hierarquia',
  [TEMPLATE_KEYS.GERENTE_FILIAL]: 'Gestão e hierarquia',
  [TEMPLATE_KEYS.GERENTE_REGIONAL]: 'Gestão e hierarquia',
  [TEMPLATE_KEYS.GERENTE_NACIONAL]: 'Gestão e hierarquia',
  [TEMPLATE_KEYS.FINANCEIRO]: 'Especialistas',
  [TEMPLATE_KEYS.COMERCIAL]: 'Especialistas',
  [TEMPLATE_KEYS.MOTORISTA]: 'Aplicativo',
  [TEMPLATE_KEYS.EMBARCADOR]: 'Externo',
});

const ESCOPO_POR_PERFIL = Object.freeze({
  [TEMPLATE_KEYS.GERENTE_FILIAL]: 'LOCAL',
  [TEMPLATE_KEYS.GERENTE_REGIONAL]: 'REGIONAL',
  [TEMPLATE_KEYS.GERENTE_NACIONAL]: 'GLOBAL',
});

function normalizarTexto(valor) {
  return String(valor || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

// Fallback anterior à migration 121 (funcionalidade painel_administrador) e
// para plano novo ainda sem linha no catálogo. Nome só decide no autônomo;
// empresa sempre tem painel. Autônomo desconhecido é fail-closed (Solo)
// até o entitlement ser concedido — usuário existente não é rebaixado.
function painelAdministradorPorNome({ empresaTipo, planoNome } = {}) {
  if (empresaTipo !== 'autonomo') return true;
  const nome = normalizarTexto(planoNome);
  if (nome.includes('solo')) return false;
  if (nome.includes('+ admin') || nome.includes('mais admin') || nome.includes('com admin')) return true;
  return false;
}

function classificarConta({ empresaTipo, planoNome, painelAdministrador } = {}) {
  if (empresaTipo !== 'autonomo') return 'empresa';
  const painel = typeof painelAdministrador === 'boolean'
    ? painelAdministrador
    : painelAdministradorPorNome({ empresaTipo, planoNome });
  return painel ? 'autonomo_admin' : 'autonomo_solo';
}

function ehPerfilPersonalizado(template) {
  return !!template && template.is_system_baseline !== true
    && !SUPPORT_TEMPLATE_KEYS.includes(template.stable_key)
    && template.stable_key !== TEMPLATE_KEYS.MOTORISTA
    && template.stable_key !== TEMPLATE_KEYS.EMBARCADOR;
}

// Perfil de EQUIPE DO CLIENTE permitido para novas atribuições nesta conta.
// Motorista/Embarcador/suporte nunca são equipe do cliente (fluxos próprios).
function perfilPermitidoNaMatriz(contexto, template) {
  if (!contexto || !template) return false;
  const key = template.stable_key;
  if (!key || SUPPORT_TEMPLATE_KEYS.includes(key)) return false;
  if (key === TEMPLATE_KEYS.MOTORISTA || key === TEMPLATE_KEYS.EMBARCADOR) return false;
  if (contexto.conta === 'autonomo_solo') return false;
  if (contexto.conta === 'autonomo_admin') return key === TEMPLATE_KEYS.ADMINISTRADOR;
  // Empresa: básicos/hierárquicos/especialistas + personalizados.
  return PERFIS_EQUIPE_EMPRESA.includes(key) || ehPerfilPersonalizado(template);
}

// Embarcador é perfil EXTERNO (Portal), não equipe: disponível para empresa
// e Autônomo + Admin; Solo não tem painel nem portal de cliente.
function perfilExternoPermitidoNaMatriz(contexto, template) {
  if (!contexto || template?.stable_key !== TEMPLATE_KEYS.EMBARCADOR) return false;
  return contexto.conta === 'empresa' || contexto.conta === 'autonomo_admin';
}

function mensagemForaDaMatriz(contexto) {
  if (contexto?.conta === 'autonomo_solo') {
    return 'O plano Autônomo Solo não inclui usuários do painel. Faça upgrade para Autônomo + Admin ou um plano de empresa.';
  }
  if (contexto?.conta === 'autonomo_admin') {
    return 'O plano Autônomo + Admin inclui somente o perfil Administrador no painel. Perfis de equipe exigem um plano de empresa.';
  }
  return 'Este perfil não está disponível para o plano contratado.';
}

function estruturaAplicada(contexto) {
  return contexto?.estruturaOperacional === true
    && contexto?.operationalScopeMode === 'enforced';
}

// Metadados honestos de escopo para um perfil nesta conta.
function escopoDoPerfil(contexto, stableKey) {
  const nivel = ESCOPO_POR_PERFIL[stableKey] || null;
  if (!nivel) {
    return {
      nivel: null, isolamento: false, requer_vinculo: false,
      rotulo: 'Escopo: empresa inteira',
    };
  }
  if (contexto?.estruturaOperacional !== true) {
    return {
      nivel, isolamento: false, requer_vinculo: false,
      rotulo: 'Escopo: empresa inteira (sem Estrutura Operacional contratada)',
      oferta_estrutura: true,
    };
  }
  if (nivel === 'GLOBAL') {
    return {
      nivel, isolamento: true, requer_vinculo: true,
      rotulo: 'Escopo: Nacional (empresa inteira)',
    };
  }
  const aplicado = estruturaAplicada(contexto);
  return {
    nivel,
    isolamento: aplicado,
    // Com entitlement, o vínculo nasce junto da atribuição (prepara o
    // enforcement e evita gerente regional sem região). Sem enforcement
    // ainda, o rótulo continua honesto: empresa inteira até aplicar.
    requer_vinculo: true,
    rotulo: aplicado
      ? (nivel === 'LOCAL' ? 'Escopo: filial vinculada' : 'Escopo: região vinculada')
      : 'Escopo: empresa inteira até a Estrutura Operacional ser aplicada',
  };
}

// Valida o escopo pedido numa atribuição. `escopo` = { unidade_operacional_id,
// regiao_operacional_id } opcional. Retorna membership a criar (ou null).
function validarEscopoAtribuicao(contexto, template, escopo = {}, membershipsExistentes = []) {
  const key = template?.stable_key;
  const nivel = ESCOPO_POR_PERFIL[key] || null;
  const unidadeId = escopo?.unidade_operacional_id || null;
  const regiaoId = escopo?.regiao_operacional_id || null;

  if (!nivel) {
    if (unidadeId || regiaoId) {
      return { ok: false, status: 400, message: 'Este perfil não usa vínculo de filial/região.' };
    }
    return { ok: true, membership: null, rotulo: 'Escopo: empresa inteira' };
  }

  if (contexto?.estruturaOperacional !== true) {
    // Downgrade/sem add-on: novas atribuições isoladas congeladas. O título
    // hierárquico continua, com escopo empresa inteira explícito.
    if (unidadeId || regiaoId) {
      return {
        ok: false, status: 403,
        message: 'Isolamento por filial/região exige a Estrutura Operacional contratada. Sem ela, o escopo é a empresa inteira.',
      };
    }
    return { ok: true, membership: null, rotulo: 'Escopo: empresa inteira' };
  }

  if (nivel === 'GLOBAL') {
    if (unidadeId || regiaoId) {
      return { ok: false, status: 400, message: 'Gerente Nacional recebe escopo nacional da empresa, sem filial/região.' };
    }
    const jaTem = (membershipsExistentes || []).some((m) => m.status === 'ativo' && m.scope_level === 'GLOBAL' && !m.grupo_id);
    return {
      ok: true,
      membership: jaTem ? null : { scope_level: 'GLOBAL', unidade_operacional_id: null, regiao_operacional_id: null },
      rotulo: 'Escopo: Nacional',
    };
  }

  if (nivel === 'LOCAL') {
    const existente = (membershipsExistentes || []).find((m) => m.status === 'ativo' && m.scope_level === 'LOCAL'
      && (!unidadeId || m.unidade_operacional_id === unidadeId));
    if (!unidadeId && !existente) {
      return { ok: false, status: 400, message: 'Escolha a filial (unidade) do Gerente de Filial.' };
    }
    if (unidadeId && !(contexto.unidades || []).some((u) => u.id === unidadeId)) {
      return { ok: false, status: 400, message: 'Filial não encontrada nesta empresa.' };
    }
    const unidade = (contexto.unidades || []).find((u) => u.id === (unidadeId || existente?.unidade_operacional_id));
    return {
      ok: true,
      membership: existente && !unidadeId ? null
        : { scope_level: 'LOCAL', unidade_operacional_id: unidadeId, regiao_operacional_id: null },
      rotulo: unidade ? `Escopo: Filial ${unidade.nome}` : 'Escopo: filial vinculada',
    };
  }

  // REGIONAL
  const existente = (membershipsExistentes || []).find((m) => m.status === 'ativo' && m.scope_level === 'REGIONAL'
    && (!regiaoId || m.regiao_operacional_id === regiaoId));
  if (!regiaoId && !existente) {
    return { ok: false, status: 400, message: 'Escolha a região do Gerente Regional.' };
  }
  if (regiaoId && !(contexto.regioes || []).some((r) => r.id === regiaoId)) {
    return { ok: false, status: 400, message: 'Região não encontrada nesta empresa.' };
  }
  const regiao = (contexto.regioes || []).find((r) => r.id === (regiaoId || existente?.regiao_operacional_id));
  return {
    ok: true,
    membership: existente && !regiaoId ? null
      : { scope_level: 'REGIONAL', unidade_operacional_id: null, regiao_operacional_id: regiaoId },
    rotulo: regiao ? `Escopo: Região ${regiao.nome}` : 'Escopo: região vinculada',
  };
}

async function aplicarMembershipEscopo(supabase, { empresaId, usuarioId, actorId, membership }) {
  if (!membership) return { ok: true, membership: null };
  const { data, error } = await supabase.rpc('p1_criar_membership', {
    p_usuario_id: usuarioId,
    p_empresa_id: empresaId,
    p_grupo_id: null,
    p_scope_level: membership.scope_level,
    p_unidade_id: membership.unidade_operacional_id || null,
    p_regiao_id: membership.regiao_operacional_id || null,
    p_papel: 'gestor',
    p_is_primary: true,
    p_actor_user_id: actorId || null,
    p_motivo: 'Vínculo de escopo criado junto da atribuição do perfil (matriz plano/estrutura).',
  });
  if (error) throw error;
  return { ok: true, membership: data || membership };
}

// Rótulo honesto do escopo atual de um usuário (lista de usuários).
function rotuloEscopoUsuario(contexto, stableKey, memberships = []) {
  const ativos = (memberships || []).filter((m) => m.status === 'ativo' && !m.grupo_id);
  const congelado = contexto && contexto.estruturaOperacional !== true && ativos.length > 0;
  const sufixo = congelado ? ' · isolamento congelado (acesso legado mantido)' : '';
  const global = ativos.find((m) => m.scope_level === 'GLOBAL');
  if (global) return `Escopo: Nacional${sufixo}`;
  const regional = ativos.find((m) => m.scope_level === 'REGIONAL');
  if (regional) {
    const nome = (contexto?.regioes || []).find((r) => r.id === regional.regiao_operacional_id)?.nome;
    return `Escopo: Região ${nome || 'vinculada'}${sufixo}`;
  }
  const local = ativos.find((m) => m.scope_level === 'LOCAL');
  if (local) {
    const nome = (contexto?.unidades || []).find((u) => u.id === local.unidade_operacional_id)?.nome;
    return `Escopo: Filial ${nome || 'vinculada'}${sufixo}`;
  }
  if (ESCOPO_POR_PERFIL[stableKey] && estruturaAplicada(contexto)) {
    return 'Escopo: sem vínculo (vincular filial/região)';
  }
  return 'Escopo: empresa inteira';
}

function tabelaAusente(error) {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || error.code === '42703'
    || /does not exist|could not find|schema cache/i.test(error.message || ''));
}

// Contexto da matriz da EMPRESA-ALVO (nunca do ator: super-admin não concede
// capacidade que a empresa não contratou).
async function carregarContextoMatriz(supabase, empresaId) {
  // Frente M (latência): o catálogo de funcionalidades não depende da
  // empresa — as duas consultas vão em paralelo (uma camada a menos em
  // toda tela que carrega o contexto). Semântica de erro preservada:
  // empresa ausente continua null e erro do catálogo só lança com empresa.
  const codigos = ['painel_administrador', 'estrutura_operacional'];
  const [{ data: empresa, error }, { data: funcionalidades, error: fErr }] = await Promise.all([
    supabase
      .from('empresas')
      .select('id, tipo, plano_id, operational_scope_mode, planos!empresas_plano_id_fkey(nome, categoria)')
      .eq('id', empresaId)
      .maybeSingle(),
    supabase
      .from('funcionalidades')
      .select('id, codigo, ativo, status_ciclo_vida')
      .in('codigo', codigos),
  ]);
  if (error) throw error;
  if (!empresa) return null;

  const plano = Array.isArray(empresa.planos) ? empresa.planos[0] : empresa.planos;
  const planoNome = plano?.nome || null;

  if (fErr && !tabelaAusente(fErr)) throw fErr;
  const porCodigo = new Map((funcionalidades || []).map((f) => [f.codigo, f]));
  const ids = (funcionalidades || []).map((f) => f.id).filter(Boolean);

  const [resPlano, resEmpresa] = await Promise.all([
    empresa.plano_id && ids.length
      ? supabase.from('plano_funcionalidades')
        .select('funcionalidade_id, disponibilidade, limite_incluso')
        .eq('plano_id', empresa.plano_id).in('funcionalidade_id', ids)
      : Promise.resolve({ data: [], error: null }),
    ids.length
      ? supabase.from('empresa_funcionalidades')
        .select('funcionalidade_id, status, vigencia_inicio, vigencia_fim, origem, quantidade')
        .eq('empresa_id', empresaId).in('funcionalidade_id', ids)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (resPlano.error && !tabelaAusente(resPlano.error)) throw resPlano.error;
  if (resEmpresa.error && !tabelaAusente(resEmpresa.error)) throw resEmpresa.error;
  const pfPor = new Map((resPlano.data || []).map((r) => [r.funcionalidade_id, r]));
  const efPor = new Map((resEmpresa.data || []).map((r) => [r.funcionalidade_id, r]));

  const permitido = (codigo) => {
    const func = porCodigo.get(codigo) || null;
    if (!func) return null; // catálogo ainda sem a funcionalidade (pré-migration)
    const planoFunc = pfPor.get(func.id) || null;
    const empresaFunc = efPor.get(func.id) || null;
    if (!planoFunc && !empresaFunc) return null; // plano novo sem linha: fallback
    return resolverEntitlement({
      codigo, funcionalidade: func, planoFunc, empresaFunc, papelPermitido: true,
    }).permitido === true;
  };

  const painelEntitlement = permitido('painel_administrador');
  const painelAdministrador = painelEntitlement === null
    ? painelAdministradorPorNome({ empresaTipo: empresa.tipo, planoNome })
    : painelEntitlement;
  const estruturaEntitlement = permitido('estrutura_operacional');
  const estruturaOperacional = estruturaEntitlement === true;

  let unidades = [];
  let regioes = [];
  if (estruturaOperacional) {
    const [resU, resR] = await Promise.all([
      supabase.from('unidades_operacionais').select('id, nome, status')
        .eq('empresa_id', empresaId).order('nome', { ascending: true }),
      supabase.from('regioes_operacionais').select('id, nome, status')
        .eq('empresa_id', empresaId).order('nome', { ascending: true }),
    ]);
    if (resU.error && !tabelaAusente(resU.error)) throw resU.error;
    if (resR.error && !tabelaAusente(resR.error)) throw resR.error;
    unidades = (resU.data || []).filter((u) => !u.status || u.status === 'ativo' || u.status === 'ativa');
    regioes = (resR.data || []).filter((r) => !r.status || r.status === 'ativo' || r.status === 'ativa');
  }

  const conta = classificarConta({ empresaTipo: empresa.tipo, planoNome, painelAdministrador });
  return {
    empresaId,
    empresaTipo: empresa.tipo || null,
    planoNome,
    conta,
    painelAdministrador,
    estruturaOperacional,
    operationalScopeMode: empresa.operational_scope_mode || 'legacy',
    unidades,
    regioes,
  };
}

function contextoPublico(contexto) {
  if (!contexto) return null;
  return {
    conta: contexto.conta,
    plano_nome: contexto.planoNome,
    painel_administrador: contexto.painelAdministrador,
    estrutura_operacional: contexto.estruturaOperacional,
    operational_scope_mode: contexto.operationalScopeMode,
    estrutura_aplicada: estruturaAplicada(contexto),
    unidades: contexto.unidades || [],
    regioes: contexto.regioes || [],
  };
}

module.exports = {
  PERFIS_EQUIPE_EMPRESA,
  GRUPO_POR_PERFIL,
  ESCOPO_POR_PERFIL,
  painelAdministradorPorNome,
  classificarConta,
  ehPerfilPersonalizado,
  perfilPermitidoNaMatriz,
  perfilExternoPermitidoNaMatriz,
  mensagemForaDaMatriz,
  estruturaAplicada,
  escopoDoPerfil,
  validarEscopoAtribuicao,
  aplicarMembershipEscopo,
  rotuloEscopoUsuario,
  carregarContextoMatriz,
  contextoPublico,
};
