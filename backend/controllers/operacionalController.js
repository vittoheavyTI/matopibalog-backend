const supabase = require('../config/supabase');
const {
  resolverEscopoOperacional,
  canAccessUnit,
  canDelegateScope,
  escopoTemSelecaoInvalida,
} = require('../services/operationalScopeService');

const { validarCamposUnidade, validarCentroCusto, progressoSetup } = require('../services/estruturaOperacionalDomainService');
const notificacaoService = require('../services/notificacaoService');
const { idsPlataformaEntre } = require('../services/permissions/platformUsers');

// §87: membership/responsável de conta da plataforma não aparece nem pode ser
// alterado por não-super-admin, mesmo ancorado na mesma empresa.
async function alvoPlataformaParaCliente(req, usuarioId) {
  if (isSuper(req) || !usuarioId) return false;
  const ids = await idsPlataformaEntre(supabase, [usuarioId]);
  return ids.has(usuarioId);
}

async function ocultarResponsavelPlataforma(req, unidades) {
  const lista = Array.isArray(unidades) ? unidades : [unidades].filter(Boolean);
  if (isSuper(req) || !lista.length) return unidades;
  const ids = await idsPlataformaEntre(
    supabase,
    lista.map((u) => u?.responsavel_usuario_id).filter(Boolean),
  );
  const ocultas = lista.map((u) => (
    u && ids.has(u.responsavel_usuario_id)
      ? { ...u, responsavel_usuario_id: null, responsavel_nome: null }
      : u
  ));
  return Array.isArray(unidades) ? ocultas : ocultas[0];
}

const EMPTY_UUID = '00000000-0000-0000-0000-000000000000';

function actorId(req) {
  return req.user?.uid || null;
}

function isSuper(req) {
  return req.user?.is_super_admin === true;
}

function sanitizeText(value) {
  const text = String(value || '').trim();
  return text || null;
}

function targetEmpresaId(req) {
  return isSuper(req)
    ? (req.body?.empresa_id || req.query?.empresa_id || req.empresa_id || null)
    : req.empresa_id;
}

const PAPEIS_MEMBERSHIP = ['operador', 'gestor', 'admin'];
function papelMembershipValido(papel) { return PAPEIS_MEMBERSHIP.includes(papel); }
function rpcErrorResponse(res, error, fallback) {
  const msg = String(error?.message || error || '');
  const code = String(error?.code || '');
  if (code === '23505') return res.status(409).json({ message: 'Este acesso já existe para o usuário neste escopo.', codigo: 'membership_duplicada' });
  if (code === '23503') return res.status(422).json({ message: 'Usuário, unidade ou região não existe nesta empresa.', codigo: 'referencia_invalida' });
  if (code === '23514') return res.status(400).json({ message: 'Dados do acesso inválidos. Papel deve ser operador, gestor ou admin.', codigo: 'membership_invalida' });
  if (code === '22P02') return res.status(400).json({ message: 'Identificador inválido.', codigo: 'identificador_invalido' });
  if (msg.includes('not_found')) return res.status(404).json({ message: 'Registro não encontrado.' });
  if (msg.includes('cross_company') || msg.includes('outside') || msg.includes('archived')) return res.status(422).json({ message: msg });
  const semEscopo = msg.match(/admins_without_operational_membership:(\d+)/);
  if (semEscopo) return res.status(409).json({ message: `Faltam ${semEscopo[1]} administrador(es) sem escopo. Conceda o escopo de cada um no passo 5 (Pessoas e escopos) antes de ativar o controle.`, codigo: 'admins_sem_escopo', faltantes: Number(semEscopo[1]) });
  if (msg.includes('cannot_archive_only_default_unit')) return res.status(409).json({ message: 'Não é possível arquivar a única unidade padrão ativa.' });
  return res.status(500).json({ message: fallback });
}

async function callRpc(name, payload) {
  const { data, error } = await supabase.rpc(name, payload);
  if (error) throw error;
  return data;
}

// Colunas da migration 101 podem ainda não existir em produção: leitura e
// escrita dos campos novos degradam sem derrubar a página (available=false).
function erroColunaAusente(error) {
  const msg = String(error?.message || error || '');
  return error?.code === '42703' || error?.code === '42P01' || /does not exist|schema cache/i.test(msg);
}

async function aplicarCamposUnidade(unidadeId, dados) {
  const { documento, ...extras } = dados;
  const payload = { ...extras, updated_at: new Date().toISOString() };
  const { data, error } = await supabase
    .from('unidades_operacionais').update(payload).eq('id', unidadeId).select('*').maybeSingle();
  if (error) {
    if (erroColunaAusente(error)) return null;
    throw error;
  }
  return data;
}

function notificarEstrutura(req, empresaId, titulo, mensagem, entidadeId) {
  // §14: responsáveis notificados, autor excluído, dedupe por entidade+versão.
  notificacaoService.notificarEventoOperacional({
    empresa_id: empresaId, actor_id: actorId(req), tipo: 'estrutura_operacional',
    titulo, mensagem, entidade_tipo: 'estrutura_operacional', entidade_id: entidadeId,
    event_key: `estrutura:${entidadeId}:${Date.now()}`, link: '/operacional',
  }).catch((e) => console.error('[operacional:notificacao]', e?.message || e));
}

async function ensureCanManage(req, empresaId, { requireCompanyAdmin = false } = {}) {
  if (!empresaId) return { ok: false, status: 400, message: 'Informe a empresa.' };
  if (!isSuper(req) && empresaId !== req.empresa_id) {
    return { ok: false, status: 403, message: 'Empresa fora do seu escopo.' };
  }
  const scope = await resolverEscopoOperacional(req, { empresaId });
  if (escopoTemSelecaoInvalida(scope)) {
    return { ok: false, status: 403, message: 'Unidade operacional selecionada fora do seu escopo.' };
  }
  if (isSuper(req)) return { ok: true, scope };
  if (!scope.can_manage_operational_structure) {
    return { ok: false, status: 403, message: 'Você não pode administrar escopos operacionais.' };
  }
  if (requireCompanyAdmin && !scope.can_enforce_operational_scope && scope.rollout_mode === 'enforced') {
    return { ok: false, status: 403, message: 'Acao restrita ao administrador global da empresa.' };
  }
  return { ok: true, scope };
}

async function fetchRegiao(regiaoId) {
  const query = supabase
    .from('regioes_operacionais')
    .select('id, empresa_id, grupo_id, status')
    .eq('id', regiaoId);
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return data || null;
}

async function fetchUnidade(unidadeId) {
  const query = supabase
    .from('unidades_operacionais')
    .select('id, empresa_id, grupo_id, status, is_default')
    .eq('id', unidadeId);
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return data || null;
}

async function fetchMembership(id) {
  const query = supabase
    .from('usuario_operacional_memberships')
    .select('*')
    .eq('id', id);
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return data || null;
}

async function fetchUsuario(id) {
  const query = supabase
    .from('usuarios')
    .select('id, empresa_id, tipo, status')
    .eq('id', id);
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return data || null;
}

async function fetchGrupo(id) {
  const query = supabase
    .from('grupos_empresariais')
    .select('id, nome, status')
    .eq('id', id);
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return data || null;
}

async function grupoEmpresaAtivo(grupoId, empresaId) {
  if (!grupoId || !empresaId) return false;
  const query = supabase
    .from('grupo_empresarial_empresas')
    .select('id')
    .eq('grupo_id', grupoId)
    .eq('empresa_id', empresaId)
    .eq('status', 'ativo');
  const { data, error } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query.single();
  if (error) throw error;
  return Boolean(data);
}

async function listarGruposContexto(req) {
  if (isSuper(req)) {
    const { data, error } = await supabase
      .from('grupos_empresariais')
      .select('id, nome, status')
      .eq('status', 'ativo')
      .order('nome', { ascending: true });
    if (error) throw error;
    return data || [];
  }
  const { data: memberships, error: membershipsError } = await supabase
    .from('usuario_operacional_memberships')
    .select('grupo_id')
    .eq('usuario_id', actorId(req))
    .is('empresa_id', null)
    .eq('scope_level', 'GLOBAL')
    .eq('status', 'ativo');
  if (membershipsError) throw membershipsError;
  const membershipGroupIds = [...new Set((memberships || []).map((row) => row.grupo_id).filter(Boolean))];
  if (!membershipGroupIds.length || !req.empresa_id) return [];
  const { data: links, error: linksError } = await supabase
    .from('grupo_empresarial_empresas')
    .select('grupo_id')
    .in('grupo_id', membershipGroupIds)
    .eq('empresa_id', req.empresa_id)
    .eq('status', 'ativo');
  if (linksError) throw linksError;
  const allowedGroupIds = [...new Set((links || []).map((row) => row.grupo_id).filter(Boolean))];
  if (!allowedGroupIds.length) return [];
  const { data: grupos, error: gruposError } = await supabase
    .from('grupos_empresariais')
    .select('id, nome, status')
    .in('id', allowedGroupIds)
    .eq('status', 'ativo')
    .order('nome', { ascending: true });
  if (gruposError) throw gruposError;
  return grupos || [];
}

async function loadRegionUnits(regiaoId) {
  if (!regiaoId) return [];
  const { data, error } = await supabase
    .from('regiao_operacional_unidades')
    .select('regiao_id, regiao_operacional_id:regiao_id, empresa_id, unidade_operacional_id, status')
    .eq('regiao_id', regiaoId);
  if (error) throw error;
  return data || [];
}

exports.getContexto = async (req, res) => {
  try {
    const scope = await resolverEscopoOperacional(req);
    if (scope.mode === 'NO_ACCESS') {
      return res.status(403).json({ message: 'Escopo operacional não autorizado.', scope });
    }
    if (escopoTemSelecaoInvalida(scope)) {
      return res.status(403).json({ message: 'Unidade operacional selecionada fora do seu escopo.', scope });
    }
    const empresaIds = scope.authorized_empresa_ids || [];
    // Unidades e grupos são independentes depois do escopo: em paralelo.
    const [unidades, grupos] = await Promise.all([
      empresaIds.length
        ? supabase
          .from('unidades_operacionais')
          .select('id, empresa_id, grupo_id, nome, codigo, tipo, cidade, uf, timezone, status, is_default')
          .in('empresa_id', empresaIds)
          .order('is_default', { ascending: false })
          .order('nome', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      listarGruposContexto(req),
    ]);
    if (unidades.error) throw unidades.error;
    return res.json({
      scope,
      unidades: (unidades.data || []).filter((u) => isSuper(req) || canAccessUnit(scope, u.id)),
      grupos,
    });
  } catch (error) {
    console.error('[operacional:getContexto]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao carregar contexto operacional.' });
  }
};

exports.listarGrupos = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const { data, error } = await supabase
      .from('grupos_empresariais')
      .select('id, nome, status, created_at, updated_at')
      .order('nome', { ascending: true });
    if (error) throw error;
    return res.json(data || []);
  } catch (error) {
    console.error('[operacional:listarGrupos]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar grupos empresariais.' });
  }
};

exports.criarGrupo = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const nome = sanitizeText(req.body?.nome);
    if (!nome) return res.status(400).json({ message: 'Informe o nome do grupo.' });
    const data = await callRpc('p1_criar_grupo', {
      p_nome: nome,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.status(201).json(data);
  } catch (error) {
    console.error('[operacional:criarGrupo]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao criar grupo empresarial.');
  }
};

exports.atualizarGrupo = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const status = sanitizeText(req.body?.status);
    if (status && !['ativo', 'arquivado'].includes(status)) return res.status(400).json({ message: 'Status inválido.' });
    const data = await callRpc('p1_atualizar_grupo', {
      p_grupo_id: req.params.id,
      p_nome: sanitizeText(req.body?.nome),
      p_status: status,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:atualizarGrupo]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao atualizar grupo empresarial.');
  }
};

exports.vincularEmpresaGrupo = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const empresaId = sanitizeText(req.body?.empresa_id);
    const status = sanitizeText(req.body?.status) || 'ativo';
    if (!empresaId) return res.status(400).json({ message: 'Informe a empresa.' });
    if (!['ativo', 'arquivado'].includes(status)) return res.status(400).json({ message: 'Status inválido.' });
    const data = await callRpc('p1_vincular_empresa_grupo', {
      p_grupo_id: req.params.id,
      p_empresa_id: empresaId,
      p_status: status,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.status(200).json(data);
  } catch (error) {
    console.error('[operacional:vincularEmpresaGrupo]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao vincular empresa ao grupo.');
  }
};

exports.listarGrupoMemberships = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const { data, error } = await supabase
      .from('usuario_operacional_memberships')
      .select('id, usuario_id, empresa_id, grupo_id, unidade_operacional_id, regiao_operacional_id, scope_level, papel, status, is_primary, created_at, updated_at')
      .eq('grupo_id', req.params.id)
      .is('empresa_id', null)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return res.json(data || []);
  } catch (error) {
    console.error('[operacional:listarGrupoMemberships]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar memberships corporativas.' });
  }
};

exports.criarGrupoMembership = async (req, res) => {
  try {
    if (!isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    const grupo = await fetchGrupo(req.params.id);
    if (!grupo || grupo.status !== 'ativo') return res.status(404).json({ message: 'Grupo ativo não encontrado.' });
    const usuarioId = sanitizeText(req.body?.usuario_id);
    if (!usuarioId) return res.status(400).json({ message: 'Informe o usuário.' });
    const usuario = await fetchUsuario(usuarioId);
    if (!usuario?.empresa_id) return res.status(422).json({ message: 'Usuario alvo sem empresa vinculada.' });
    const papel = sanitizeText(req.body?.papel)?.toLowerCase() || 'admin';
    if (!papelMembershipValido(papel)) return res.status(400).json({ message: 'Papel inválido. Use operador, gestor ou admin.', codigo: 'papel_invalido' });
    if (!(await grupoEmpresaAtivo(grupo.id, usuario.empresa_id))) {
      return res.status(422).json({ message: 'Usuario alvo fora das empresas ativas do grupo.' });
    }
    const data = await callRpc('p1_criar_membership', {
      p_usuario_id: usuarioId,
      p_empresa_id: null,
      p_grupo_id: grupo.id,
      p_scope_level: 'GLOBAL',
      p_unidade_id: null,
      p_regiao_id: null,
      p_papel: papel,
      p_is_primary: req.body?.is_primary === true,
      p_actor_user_id: actorId(req),
      p_motivo: req.body?.motivo || req.body?.reason || null,
    });
    return res.status(201).json(data);
  } catch (error) {
    console.error('[operacional:criarGrupoMembership]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao criar membership corporativa.');
  }
};

exports.listarUnidades = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const { data, error } = await supabase
      .from('unidades_operacionais')
      .select('*')
      .eq('empresa_id', empresaId)
      .order('is_default', { ascending: false })
      .order('nome', { ascending: true });
    if (error) throw error;
    const acessiveis = (data || []).filter((u) => isSuper(req) || canAccessUnit(check.scope, u.id));
    return res.json(await ocultarResponsavelPlataforma(req, acessiveis));
  } catch (error) {
    console.error('[operacional:listarUnidades]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar unidades.' });
  }
};

exports.criarUnidade = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId, { requireCompanyAdmin: true });
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const nome = sanitizeText(req.body?.nome);
    if (!nome) return res.status(400).json({ message: 'Informe o nome da unidade.' });
    const campos = validarCamposUnidade(req.body || {});
    if (!campos.ok) return res.status(400).json({ message: campos.erros.join(' ') });
    if (await alvoPlataformaParaCliente(req, campos.dados.responsavel_usuario_id)) {
      return res.status(404).json({ message: 'Usuário não encontrado.' });
    }
    const data = await callRpc('p1_criar_unidade', {
      p_empresa_id: empresaId,
      p_grupo_id: req.body?.grupo_id || null,
      p_nome: nome,
      p_codigo: sanitizeText(req.body?.codigo),
      p_tipo: sanitizeText(req.body?.tipo) || 'operacional',
      p_documento: campos.dados.documento,
      p_cidade: sanitizeText(req.body?.cidade),
      p_uf: campos.dados.uf,
      p_timezone: sanitizeText(req.body?.timezone) || 'America/Sao_Paulo',
      p_is_default: req.body?.is_default === true,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    const unidadeId = data?.id || data?.unidade_id || null;
    let unidade = data;
    if (unidadeId) {
      unidade = (await aplicarCamposUnidade(unidadeId, campos.dados)) || data;
      notificarEstrutura(req, empresaId, 'Unidade operacional criada', `A unidade ${nome} foi criada na Estrutura Operacional.`, unidadeId);
    }
    return res.status(201).json(await ocultarResponsavelPlataforma(req, unidade));
  } catch (error) {
    console.error('[operacional:criarUnidade]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao criar unidade operacional.');
  }
};

exports.atualizarUnidade = async (req, res) => {
  try {
    const unidade = await fetchUnidade(req.params.id);
    if (!unidade) return res.status(404).json({ message: 'Unidade nao encontrada.' });
    const check = await ensureCanManage(req, unidade.empresa_id, { requireCompanyAdmin: req.body?.is_default === true });
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    if (!isSuper(req) && !canAccessUnit(check.scope, unidade.id)) return res.status(403).json({ message: 'Unidade fora do seu escopo.' });
    const status = sanitizeText(req.body?.status);
    if (status && !['ativo', 'arquivado'].includes(status)) return res.status(400).json({ message: 'Status inválido.' });
    const temCamposNovos = ['documento','cnpj','endereco','cep','pais','moeda','responsavel_nome','responsavel_usuario_id']
      .some((k) => req.body?.[k] !== undefined);
    const campos = temCamposNovos ? validarCamposUnidade(req.body || {}) : null;
    if (campos && !campos.ok) return res.status(400).json({ message: campos.erros.join(' ') });
    if (campos && await alvoPlataformaParaCliente(req, campos.dados.responsavel_usuario_id)) {
      return res.status(404).json({ message: 'Usuário não encontrado.' });
    }
    const data = await callRpc('p1_atualizar_unidade', {
      p_unidade_id: unidade.id,
      p_nome: sanitizeText(req.body?.nome),
      p_codigo: sanitizeText(req.body?.codigo),
      p_tipo: sanitizeText(req.body?.tipo),
      p_status: status,
      p_is_default: req.body?.is_default === true ? true : null,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    let unidadeAtualizada = data;
    if (campos) unidadeAtualizada = (await aplicarCamposUnidade(unidade.id, campos.dados)) || data;
    notificarEstrutura(req, unidade.empresa_id, 'Unidade operacional atualizada', 'Uma unidade da Estrutura Operacional foi atualizada.', unidade.id);
    return res.json(await ocultarResponsavelPlataforma(req, unidadeAtualizada));
  } catch (error) {
    console.error('[operacional:atualizarUnidade]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao atualizar unidade operacional.');
  }
};

exports.listarRegioes = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const { data, error } = await supabase
      .from('regioes_operacionais')
      .select('id, empresa_id, grupo_id, nome, codigo, status, created_at, updated_at')
      .eq('empresa_id', empresaId)
      .order('nome', { ascending: true });
    if (error) throw error;
    // Vínculos atuais: a tela pré-marca os checkboxes; sem isso, abrir e
    // salvar apagava os vínculos existentes da região.
    const { data: vinculos, error: vinculosError } = await supabase
      .from('regiao_operacional_unidades')
      .select('regiao_id, unidade_operacional_id')
      .eq('empresa_id', empresaId);
    if (vinculosError) throw vinculosError;
    const porRegiao = new Map();
    (vinculos || []).forEach((v) => {
      if (!porRegiao.has(v.regiao_id)) porRegiao.set(v.regiao_id, []);
      porRegiao.get(v.regiao_id).push(v.unidade_operacional_id);
    });
    return res.json((data || []).map((r) => ({ ...r, unidades_ids: porRegiao.get(r.id) || [] })));
  } catch (error) {
    console.error('[operacional:listarRegioes]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar regiões.' });
  }
};

exports.criarRegiao = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const nome = sanitizeText(req.body?.nome);
    if (!nome) return res.status(400).json({ message: 'Informe o nome da região.' });
    const data = await callRpc('p1_criar_regiao', {
      p_empresa_id: empresaId,
      p_grupo_id: req.body?.grupo_id || null,
      p_nome: nome,
      p_codigo: sanitizeText(req.body?.codigo),
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.status(201).json(data);
  } catch (error) {
    console.error('[operacional:criarRegiao]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao criar região operacional.');
  }
};

exports.atualizarRegiao = async (req, res) => {
  try {
    const regiao = await fetchRegiao(req.params.id);
    if (!regiao) return res.status(404).json({ message: 'Região não encontrada.' });
    const check = await ensureCanManage(req, regiao.empresa_id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const status = sanitizeText(req.body?.status);
    if (status && !['ativo', 'arquivado'].includes(status)) return res.status(400).json({ message: 'Status inválido.' });
    const data = await callRpc('p1_atualizar_regiao', {
      p_regiao_id: regiao.id,
      p_nome: sanitizeText(req.body?.nome),
      p_codigo: sanitizeText(req.body?.codigo),
      p_status: status,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:atualizarRegiao]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao atualizar região operacional.');
  }
};

exports.definirUnidadesRegiao = async (req, res) => {
  try {
    const regiao = await fetchRegiao(req.params.id);
    if (!regiao) return res.status(404).json({ message: 'Região não encontrada.' });
    const check = await ensureCanManage(req, regiao.empresa_id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const ids = Array.isArray(req.body?.unidades) ? req.body.unidades.map(String) : [];
    if (!isSuper(req) && !ids.every((id) => canAccessUnit(check.scope, id))) {
      return res.status(403).json({ message: 'Uma ou mais unidades estão fora do seu escopo delegável.' });
    }
    const data = await callRpc('p1_definir_unidades_regiao', {
      p_regiao_id: regiao.id,
      p_unidade_ids: ids,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:definirUnidadesRegiao]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao atualizar unidades da região.');
  }
};

exports.listarMemberships = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    let query = supabase
      .from('usuario_operacional_memberships')
      .select('id, usuario_id, empresa_id, grupo_id, unidade_operacional_id, regiao_operacional_id, scope_level, papel, status, is_primary, created_at, updated_at')
      .eq('empresa_id', empresaId)
      .order('created_at', { ascending: false });
    if (req.query.usuario_id) query = query.eq('usuario_id', req.query.usuario_id);
    const { data, error } = await query;
    if (error) throw error;
    if (isSuper(req)) return res.json(data || []);
    const idsPlataforma = await idsPlataformaEntre(supabase, (data || []).map((m) => m.usuario_id));
    return res.json((data || []).filter((m) => !idsPlataforma.has(m.usuario_id)));
  } catch (error) {
    console.error('[operacional:listarMemberships]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar memberships.' });
  }
};

async function validateDelegation(req, empresaId, payload, currentMembershipId = null) {
  const check = await ensureCanManage(req, empresaId);
  if (!check.ok) return check;
  if (!isSuper(req) && payload.usuario_id === actorId(req) && currentMembershipId == null) {
    return { ok: false, status: 403, message: 'Autoelevacao de escopo nao permitida.' };
  }
  let regionRows = [];
  if (payload.scope_level === 'REGIONAL') regionRows = await loadRegionUnits(payload.regiao_operacional_id);
  const decision = canDelegateScope(check.scope, payload, regionRows);
  if (!decision.ok) return { ok: false, status: 403, message: decision.reason };
  return { ok: true, scope: check.scope };
}

exports.criarMembership = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const usuarioId = sanitizeText(req.body?.usuario_id);
    const scopeLevel = sanitizeText(req.body?.scope_level)?.toUpperCase();
    if (!usuarioId || !['LOCAL', 'REGIONAL', 'GLOBAL'].includes(scopeLevel)) {
      return res.status(400).json({ message: 'Informe usuario e escopo validos.' });
    }
    const payload = {
      usuario_id: usuarioId,
      scope_level: scopeLevel,
      unidade_operacional_id: scopeLevel === 'LOCAL' ? req.body?.unidade_operacional_id || null : null,
      regiao_operacional_id: scopeLevel === 'REGIONAL' ? req.body?.regiao_operacional_id || null : null,
    };
    if (scopeLevel === 'LOCAL' && !payload.unidade_operacional_id) return res.status(400).json({ message: 'Informe a unidade do escopo local.' });
    if (scopeLevel === 'REGIONAL' && !payload.regiao_operacional_id) return res.status(400).json({ message: 'Informe a região do escopo regional.' });
    const papel = sanitizeText(req.body?.papel)?.toLowerCase() || 'operador';
    if (!papelMembershipValido(papel)) return res.status(400).json({ message: 'Papel inválido. Use operador, gestor ou admin.', codigo: 'papel_invalido' });
    if (await alvoPlataformaParaCliente(req, usuarioId)) {
      return res.status(404).json({ message: 'Usuário não encontrado.' });
    }
    const check = await validateDelegation(req, empresaId, payload);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const data = await callRpc('p1_criar_membership', {
      p_usuario_id: usuarioId,
      p_empresa_id: empresaId,
      p_grupo_id: null,
      p_scope_level: scopeLevel,
      p_unidade_id: payload.unidade_operacional_id,
      p_regiao_id: payload.regiao_operacional_id,
      p_papel: papel,
      p_is_primary: req.body?.is_primary === true,
      p_actor_user_id: actorId(req),
      p_motivo: req.body?.motivo || req.body?.reason || null,
    });
    return res.status(201).json(data);
  } catch (error) {
    console.error('[operacional:criarMembership]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao criar membership.');
  }
};

exports.atualizarMembership = async (req, res) => {
  try {
    const atual = await fetchMembership(req.params.id);
    if (!atual) return res.status(404).json({ message: 'Membership nao encontrado.' });
    const isCorporateMembership = atual.grupo_id && atual.empresa_id == null;
    if (isCorporateMembership && !isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    if (isCorporateMembership && sanitizeText(req.body?.scope_level)?.toUpperCase() && sanitizeText(req.body?.scope_level)?.toUpperCase() !== 'GLOBAL') {
      return res.status(400).json({ message: 'Membership corporativa deve permanecer GLOBAL.' });
    }
    if (!isSuper(req) && atual.usuario_id === actorId(req)) return res.status(403).json({ message: 'Autoelevacao de escopo nao permitida.' });
    if (await alvoPlataformaParaCliente(req, atual.usuario_id)) {
      return res.status(404).json({ message: 'Membership nao encontrado.' });
    }
    const scopeLevel = sanitizeText(req.body?.scope_level)?.toUpperCase() || atual.scope_level;
    const payload = {
      usuario_id: atual.usuario_id,
      scope_level: scopeLevel,
      unidade_operacional_id: scopeLevel === 'LOCAL' ? req.body?.unidade_operacional_id || atual.unidade_operacional_id : null,
      regiao_operacional_id: scopeLevel === 'REGIONAL' ? req.body?.regiao_operacional_id || atual.regiao_operacional_id : null,
    };
    if (!isCorporateMembership) {
      const check = await validateDelegation(req, atual.empresa_id, payload, atual.id);
      if (!check.ok) return res.status(check.status).json({ message: check.message });
    }
    const status = sanitizeText(req.body?.status);
    if (status && !['ativo', 'revogado', 'arquivado'].includes(status)) return res.status(400).json({ message: 'Status inválido.' });
    const papel = sanitizeText(req.body?.papel)?.toLowerCase() || null;
    if (papel && !papelMembershipValido(papel)) return res.status(400).json({ message: 'Papel inválido. Use operador, gestor ou admin.', codigo: 'papel_invalido' });
    const data = await callRpc('p1_atualizar_membership', {
      p_membership_id: atual.id,
      p_scope_level: isCorporateMembership ? 'GLOBAL' : scopeLevel,
      p_unidade_id: isCorporateMembership ? null : payload.unidade_operacional_id,
      p_regiao_id: isCorporateMembership ? null : payload.regiao_operacional_id,
      p_papel: papel,
      p_status: status,
      p_actor_user_id: actorId(req),
      p_motivo: req.body?.motivo || req.body?.reason || null,
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:atualizarMembership]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao atualizar membership.');
  }
};

exports.revogarMembership = async (req, res) => {
  try {
    const atual = await fetchMembership(req.params.id);
    if (!atual) return res.status(404).json({ message: 'Membership nao encontrado.' });
    const isCorporateMembership = atual.grupo_id && atual.empresa_id == null;
    if (isCorporateMembership && !isSuper(req)) return res.status(403).json({ message: 'Acesso restrito ao super-admin.' });
    if (!isSuper(req) && atual.usuario_id === actorId(req)) return res.status(403).json({ message: 'Voce nao pode revogar o proprio escopo.' });
    if (await alvoPlataformaParaCliente(req, atual.usuario_id)) {
      return res.status(404).json({ message: 'Membership nao encontrado.' });
    }
    if (!isCorporateMembership) {
      const check = await ensureCanManage(req, atual.empresa_id);
      if (!check.ok) return res.status(check.status).json({ message: check.message });
    }
    const data = await callRpc('p1_atualizar_membership', {
      p_membership_id: atual.id,
      p_scope_level: atual.scope_level,
      p_unidade_id: isCorporateMembership ? null : atual.unidade_operacional_id,
      p_regiao_id: isCorporateMembership ? null : atual.regiao_operacional_id,
      p_papel: atual.papel,
      p_status: 'revogado',
      p_actor_user_id: actorId(req),
      p_motivo: req.body?.motivo || req.body?.reason || 'Revogado pelo painel operacional.',
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:revogarMembership]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao revogar membership.');
  }
};

exports.listarCentrosCusto = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const { data, error } = await supabase.from('centros_custo').select('*')
      .eq('empresa_id', empresaId).order('nome', { ascending: true });
    if (error) {
      if (erroColunaAusente(error)) return res.json({ available: false, itens: [] });
      throw error;
    }
    return res.json({ available: true, itens: data || [] });
  } catch (error) {
    console.error('[operacional:listarCentrosCusto]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao listar centros de custo.' });
  }
};

exports.criarCentroCusto = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId, { requireCompanyAdmin: true });
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const validacao = validarCentroCusto(req.body || {});
    if (!validacao.ok) return res.status(400).json({ message: validacao.erros.join(' ') });
    if (validacao.dados.unidade_operacional_id) {
      const unidade = await fetchUnidade(validacao.dados.unidade_operacional_id);
      if (!unidade || unidade.empresa_id !== empresaId) {
        return res.status(422).json({ message: 'Unidade do centro de custo fora da empresa.' });
      }
    }
    const { data, error } = await supabase.from('centros_custo')
      .insert({ ...validacao.dados, empresa_id: empresaId, created_by: actorId(req), updated_by: actorId(req) })
      .select('*').single();
    if (error) {
      if (erroColunaAusente(error)) return res.status(503).json({ message: 'Centros de custo aguardam a migration 101 no banco.' });
      if (error.code === '23505') return res.status(409).json({ message: 'Já existe centro de custo ativo com esse código.' });
      throw error;
    }
    req.auditContext = { entityType: 'centro_custo', entityId: data.id, action: 'criar', after: data };
    notificarEstrutura(req, empresaId, 'Centro de custo criado', `O centro de custo ${data.codigo} — ${data.nome} foi criado.`, data.id);
    return res.status(201).json(data);
  } catch (error) {
    console.error('[operacional:criarCentroCusto]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao criar centro de custo.' });
  }
};

exports.atualizarCentroCusto = async (req, res) => {
  try {
    const { data: atual, error: erroBusca } = await supabase.from('centros_custo')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (erroBusca) {
      if (erroColunaAusente(erroBusca)) return res.status(503).json({ message: 'Centros de custo aguardam a migration 101 no banco.' });
      throw erroBusca;
    }
    if (!atual) return res.status(404).json({ message: 'Centro de custo não encontrado.' });
    const check = await ensureCanManage(req, atual.empresa_id, { requireCompanyAdmin: true });
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const validacao = validarCentroCusto({ ...atual, ...(req.body || {}) });
    if (!validacao.ok) return res.status(400).json({ message: validacao.erros.join(' ') });
    const { data, error } = await supabase.from('centros_custo')
      .update({ ...validacao.dados, updated_by: actorId(req), updated_at: new Date().toISOString() })
      .eq('id', atual.id).select('*').single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ message: 'Já existe centro de custo ativo com esse código.' });
      throw error;
    }
    req.auditContext = { entityType: 'centro_custo', entityId: data.id, action: 'atualizar', before: atual, after: data };
    notificarEstrutura(req, atual.empresa_id, 'Centro de custo atualizado', `O centro de custo ${data.codigo} — ${data.nome} foi atualizado.`, data.id);
    return res.json(data);
  } catch (error) {
    console.error('[operacional:atualizarCentroCusto]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao atualizar centro de custo.' });
  }
};

exports.getSetup = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const [unidades, regioes, memberships, centros] = await Promise.all([
      supabase.from('unidades_operacionais').select('id, status, documento').eq('empresa_id', empresaId),
      supabase.from('regioes_operacionais').select('id, status').eq('empresa_id', empresaId),
      supabase.from('usuario_operacional_memberships').select('id, status, usuario_id').eq('empresa_id', empresaId),
      supabase.from('centros_custo').select('id, status').eq('empresa_id', empresaId),
    ]);
    let membershipsVisiveis = memberships.data || [];
    if (!isSuper(req)) {
      const idsPlataforma = await idsPlataformaEntre(
        supabase,
        membershipsVisiveis.map((m) => m.usuario_id),
      );
      membershipsVisiveis = membershipsVisiveis.filter((m) => !idsPlataforma.has(m.usuario_id));
    }
    return res.json(progressoSetup({
      unidades: unidades.data || [], regioes: regioes.data || [],
      memberships: membershipsVisiveis,
      centrosCusto: centros.error ? [] : (centros.data || []),
    }));
  } catch (error) {
    console.error('[operacional:getSetup]', error?.message || error);
    return res.status(500).json({ message: 'Erro ao carregar o progresso da estrutura.' });
  }
};

exports.ativarEnforcement = async (req, res) => {
  try {
    const empresaId = targetEmpresaId(req);
    const check = await ensureCanManage(req, empresaId, { requireCompanyAdmin: true });
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    if (!isSuper(req) && !check.scope.can_enforce_operational_scope) {
      return res.status(403).json({ message: 'Ativacao restrita ao administrador global da empresa.' });
    }
    const data = await callRpc('p1_ativar_enforcement', {
      p_empresa_id: empresaId,
      p_actor_user_id: actorId(req),
      p_reason: req.body?.reason || null,
    });
    return res.json(data);
  } catch (error) {
    console.error('[operacional:ativarEnforcement]', error?.message || error);
    return rpcErrorResponse(res, error, 'Erro ao ativar enforcement operacional.');
  }
};
