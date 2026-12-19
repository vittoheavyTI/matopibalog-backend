// Client padrão capturado na importação (controllers/testes podem injetar
// outro via options.supabase). Capturar aqui preserva o mock de
// '../config/supabase' dos testes que carregam controllers via Module._load.
const supabasePadrao = require('../config/supabase');
function clientPadrao() { return supabasePadrao; }
const {
  resolveOperationalScopeState,
  canAccessUnit,
  escopoPleno,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
  membershipAlcancaUnidade,
  usuarioAlcancavelNoRecorte,
  canDelegateScope,
  deriveUnitForWrite,
} = require('./operationalScopeDomainService');
const { comCacheAutoridade } = require('./permissions/authorityCache');

async function loadUser(supabase, userId) {
  if (!userId) return null;
  const query = supabase
    .from('usuarios')
    .select('id, empresa_id, tipo, status, is_super_admin')
    .eq('id', userId);
  const { data, error } = typeof query.maybeSingle === 'function'
    ? await query.maybeSingle()
    : await query.single();
  if (error) throw error;
  return data || null;
}

async function loadCompany(supabase, empresaId) {
  if (!empresaId) return null;
  const query = supabase
    .from('empresas')
    .select('id, operational_scope_mode')
    .eq('id', empresaId);
  const { data, error } = typeof query.maybeSingle === 'function'
    ? await query.maybeSingle()
    : await query.single();
  if (error) throw error;
  return data || null;
}

async function loadGroupCompanies(supabase, grupoId) {
  if (!grupoId) return [];
  const { data, error } = await supabase
    .from('grupo_empresarial_empresas')
    .select('grupo_id, empresa_id, status')
    .eq('grupo_id', grupoId);
  if (error) throw error;
  return data || [];
}

async function loadScopeData(supabase, { empresaId, userId, grupoId }) {
  if (!empresaId && !grupoId) {
    return { units: [], memberships: [], regionalUnitRows: [] };
  }
  const emptyUuid = '00000000-0000-0000-0000-000000000000';
  // Memberships do usuário não dependem das empresas do grupo: buscar junto.
  const [groupCompanyRows, membershipsRes] = await Promise.all([
    loadGroupCompanies(supabase, grupoId),
    userId
      ? supabase
        .from('usuario_operacional_memberships')
        .select('id, usuario_id, empresa_id, grupo_id, unidade_operacional_id, regiao_operacional_id, scope_level, papel, status')
        .eq('usuario_id', userId)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const empresaIds = grupoId ? groupCompanyRows.map((row) => row.empresa_id).filter(Boolean) : [empresaId].filter(Boolean);
  const [unitsRes, regionalRes] = await Promise.all([
    supabase
      .from('unidades_operacionais')
      .select('id, empresa_id, grupo_id, nome, codigo, tipo, status, is_default')
      .in('empresa_id', empresaIds.length ? empresaIds : [emptyUuid]),
    supabase
      .from('regiao_operacional_unidades')
      .select('regiao_id, empresa_id, unidade_operacional_id, status')
      .in('empresa_id', empresaIds.length ? empresaIds : [emptyUuid]),
  ]);

  if (unitsRes.error) throw unitsRes.error;
  if (membershipsRes.error) throw membershipsRes.error;
  if (regionalRes.error) throw regionalRes.error;
  return {
    units: unitsRes.data || [],
    memberships: membershipsRes.data || [],
    regionalUnitRows: regionalRes.data || [],
    groupCompanyRows,
  };
}

async function resolverEscopoOperacional(req, options = {}) {
  const supabase = options.supabase || clientPadrao();
  const isSuperAdmin = req.user?.is_super_admin === true;
  const requestedEmpresaId = options.empresaId || req.query?.empresa_id || req.body?.empresa_id || null;
  // verifyToken já leu o usuário no banco nesta requisição (sessão/legado):
  // reusar em vez de reler `usuarios` só para o escopo.
  const userCarregado = !isSuperAdmin && req.user?._empresa_autoritativa === true
    ? {
      id: req.user.uid || req.user.id,
      empresa_id: req.user.empresa_id || null,
      tipo: req.user.role || req.user.tipo,
      status: req.user._status,
      is_super_admin: false,
    }
    : null;
  const empresaConhecida = isSuperAdmin
    ? (requestedEmpresaId || req.empresa_id || null)
    : (req.empresa_id || options.empresaId || userCarregado?.empresa_id || null);
  // Usuário e empresa são independentes quando a empresa já é conhecida
  // (tenant resolvido): em paralelo, não em série.
  // Controllers de produção injetam o client padrão explicitamente: isso
  // não pode desligar o cache. Só client injetado diferente (mock/teste)
  // fica fora, para não vazar dado entre cenários.
  const usarCache = (!options.supabase || options.supabase === supabasePadrao) && options.cache !== false;
  const carregarEmpresa = (id) => (usarCache && id
    ? comCacheAutoridade(`escopo-empresa:${id}`, () => loadCompany(supabase, id))
    : loadCompany(supabase, id));
  const [user, companyParalela] = await Promise.all([
    isSuperAdmin || userCarregado ? Promise.resolve(userCarregado) : loadUser(supabase, req.user?.uid),
    empresaConhecida ? carregarEmpresa(empresaConhecida) : Promise.resolve(null),
  ]);
  const empresaId = empresaConhecida || user?.empresa_id || null;
  const requestedGroupHeader = req.headers?.['x-operational-group-id'];
  const requestedGroupId = req.query?.grupo_id
    || req.body?.grupo_id
    || (Array.isArray(requestedGroupHeader) ? requestedGroupHeader[0] : requestedGroupHeader)
    || null;
  const grupoId = options.grupoId || requestedGroupId;
  const requestedUnitHeader = req.headers?.['x-operational-unit-id'];
  const requestedUnitId = options.unidadeOperacionalId
    || req.query?.unidade_operacional_id
    || (Array.isArray(requestedUnitHeader) ? requestedUnitHeader[0] : requestedUnitHeader)
    || null;
  const company = companyParalela || await carregarEmpresa(empresaId);
  if (!grupoId && !requestedUnitId && (company?.operational_scope_mode || 'legacy') === 'legacy') {
    return resolveOperationalScopeState({
      user: {
        ...user,
        role: req.user?.role,
        is_super_admin: req.user?.is_super_admin === true || user?.is_super_admin === true,
      },
      empresaId,
      empresaMode: 'legacy',
      requestedEmpresaId,
      isSuperAdmin: isSuperAdmin || user?.is_super_admin === true,
      units: [],
      memberships: [],
      regionalUnitRows: [],
      groupCompanyRows: [],
    });
  }
  // Dados de escopo (unidades/memberships/regiões) cacheados por TTL curto;
  // a resolução do estado (seleção pedida, modo, super-admin) roda a cada
  // requisição sobre os dados, sem expandir acesso.
  const dadosEscopo = { empresaId, userId: user?.id || req.user?.uid, grupoId };
  const data = usarCache
    ? await comCacheAutoridade(
      `escopo-dados:${empresaId || ''}:${dadosEscopo.userId || ''}:${grupoId || ''}`,
      () => loadScopeData(supabase, dadosEscopo)
    )
    : await loadScopeData(supabase, dadosEscopo);
  return resolveOperationalScopeState({
    user: {
      ...user,
      role: req.user?.role,
      is_super_admin: req.user?.is_super_admin === true || user?.is_super_admin === true,
    },
    empresaId,
    grupoId,
    empresaMode: company?.operational_scope_mode || 'legacy',
    requestedEmpresaId,
    requestedUnitId,
    isSuperAdmin: isSuperAdmin || user?.is_super_admin === true,
    ...data,
  });
}

function aplicarEscopoOperacionalQuery(query, scope) {
  if (!scope) return query;
  const empresaIds = scope.authorized_empresa_ids || [];
  if (empresaIds.length > 1) query = query.in('empresa_id', empresaIds);
  else if (empresaIds.length === 1) query = query.eq('empresa_id', empresaIds[0]);
  else if (scope.empresa_id) query = query.eq('empresa_id', scope.empresa_id);

  const filterIds = scope.effective_filter_unit_ids || [];
  if (filterIds.length) {
    return query.in('unidade_operacional_id', filterIds);
  }
  // SUPER_ALL = Torre do super-admin em "todas as empresas": o recorte já é
  // authorized_empresa_ids; sem entrar aqui, caía no filtro de unidade
  // impossível (allowed_unit_ids vazio) e a Torre zerava (2026-12-17).
  if (scope.mode === 'SUPER_ADMIN' || scope.mode === 'SUPER_ALL' || scope.mode === 'LEGACY_COMPANY' || scope.mode === 'GLOBAL' || scope.mode === 'GLOBAL_CORPORATE') {
    return query;
  }
  const ids = scope.allowed_unit_ids || [];
  if (!ids.length) return query.in('unidade_operacional_id', ['00000000-0000-0000-0000-000000000000']);
  if (scope.include_legacy_unscoped) {
    const unitFilter = ids.length === 1
      ? `unidade_operacional_id.eq.${ids[0]}`
      : `unidade_operacional_id.in.(${ids.join(',')})`;
    return query.or(`unidade_operacional_id.is.null,${unitFilter}`);
  }
  return query.in('unidade_operacional_id', ids);
}

function escopoTemSelecaoInvalida(scope) {
  return Boolean(scope?.invalid_selected_unit_id);
}

async function unidadePertenceAoEscopo(req, unidadeId) {
  const scope = req.operationalScope || await resolverEscopoOperacional(req);
  return canAccessUnit(scope, unidadeId);
}

module.exports = {
  resolverEscopoOperacional,
  aplicarEscopoOperacionalQuery,
  unidadePertenceAoEscopo,
  escopoTemSelecaoInvalida,
  canAccessUnit,
  escopoPleno,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
  membershipAlcancaUnidade,
  usuarioAlcancavelNoRecorte,
  canDelegateScope,
  deriveUnitForWrite,
};
