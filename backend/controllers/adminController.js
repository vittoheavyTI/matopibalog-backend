const supabase = require('../config/supabase');
const { senhaValida, MENSAGEM_SENHA } = require('../utils/senha');
const crypto = require('crypto');
const planoLimiteService = require('../services/planoLimiteService');
const {
  ErroFotoPainel, prepararFotoPainel, publicarFotoPainel,
  publicarEGravarFotoPainel, removerFotoPublicada,
} = require('../services/fotoPainel');
const {
  compensarIdentidade, camposCompensacaoIncompleta, mensagemComCompensacao,
} = require('../services/compensacaoCadastro');

// Resposta de falha de cadastro após compensação: se a reversão não foi
// integral ({ error } ou exceção em alguma exclusão compensatória), a
// resposta informa compensacao_incompleta + ids de recuperação em vez
// de declarar rollback integral. Chamador aqui é admin autenticado.
function responderFalhaCadastro(res, status, message, compensacao, extras = {}) {
  return res.status(status).json({
    ...extras,
    message: mensagemComCompensacao(message, compensacao),
    ...camposCompensacaoIncompleta(compensacao, { incluirIds: true }),
  });
}

// Foto recém-publicada NESTA requisição (objeto novo, nunca preexistente)
// cuja operação falhou depois: tenta remover e mescla o resultado na
// compensação — se a remoção falhar ({ error } ou exceção, tratados em
// removerFotoPublicada), o órfão fica registrado etapa='storage' com
// bucket/path para reconciliação, sem declarar rollback completo.
async function compensarFotoPublicada(fotoPublicada, compensacao) {
  if (!fotoPublicada) return compensacao;
  const remocao = await removerFotoPublicada(supabase, fotoPublicada);
  if (remocao.ok) return compensacao;
  return {
    completa: false,
    falhas: [
      ...((compensacao && compensacao.falhas) || []),
      { etapa: 'storage', id: `${fotoPublicada.bucket}/${fotoPublicada.path}` },
    ],
  };
}
const { revogarSessoesDoUsuarioSeSec1, responderErroRevogacao } = require('../services/auth/sessionRevocationEvents');
const { ensureEffective } = require('../middlewares/requirePermission');
const { projetarMotorista, projetarUsuario } = require('../services/piiProjecao');
const { validarComissao, colunaComissaoAusente } = require('../utils/comissao');
const notificacaoService = require('../services/notificacaoService');
const { enviarEmailCadastroMotorista } = require('../services/motoristaCadastroEmailService');
const {
  resolverEscopoOperacional, precisaRecorteUnidade, podeAcessarUnidadeNoRecorte,
  usuarioAlcancavelNoRecorte,
} = require('../services/operationalScopeService');
const { SUPPORT_TEMPLATE_KEYS, SUPPORT_ASSIGNABLE_BY_SENIOR } = require('../services/permissions/permissionRegistry');
const {
  idsUsuariosPlataforma,
  usuarioAlvoEhPlataforma,
} = require('../services/permissions/platformUsers');

// Frentes I/J (2026-12-19): alcance de Usuários por membership. Só morde em
// escopo enforced restrito (filial/regional LIMITED ou NO_ACCESS): usuário
// sem membership alcançável fica fora da lista e update/delete, troca de
// perfil de acesso e reset de senha respondem 403 antes de qualquer
// escrita/exclusão, salvo o próprio ator.
// Super-admin, empresa inteira/global, legado/não-enforced e Sênior de
// Suporte (superfície própria, já recortada) seguem como antes.
function escopoRestritoEnforced(scope) {
  return Boolean(scope) && (scope.mode === 'LIMITED' || scope.mode === 'NO_ACCESS');
}
async function membershipsDosUsuarios(idsUsuarios) {
  const porUsuario = new Map();
  if (!idsUsuarios.length) return porUsuario;
  const { data, error } = await supabase
    .from('usuario_operacional_memberships')
    .select('usuario_id, empresa_id, grupo_id, scope_level, unidade_operacional_id, regiao_operacional_id, status')
    .in('usuario_id', idsUsuarios).eq('status', 'ativo');
  if (error) throw error;
  for (const m of data || []) {
    if (!porUsuario.has(m.usuario_id)) porUsuario.set(m.usuario_id, []);
    porUsuario.get(m.usuario_id).push(m);
  }
  return porUsuario;
}
async function regioesUnidadesDaEmpresa(empresaId) {
  const { data, error } = await supabase
    .from('regiao_operacional_unidades')
    .select('regiao_id, unidade_operacional_id, status')
    .eq('empresa_id', empresaId).eq('status', 'ativo');
  if (error) throw error;
  return data || [];
}
async function filtrarUsuariosPorEscopo(req, usuarios, empresaId) {
  const scope = await resolverEscopoOperacional(req, { empresaId });
  if (!escopoRestritoEnforced(scope)) return usuarios;
  const [memberships, regioes] = await Promise.all([
    membershipsDosUsuarios((usuarios || []).map((u) => u.id).filter(Boolean)),
    regioesUnidadesDaEmpresa(empresaId),
  ]);
  return (usuarios || []).filter((u) => usuarioAlcancavelNoRecorte(
    scope, memberships.get(u.id) || [], regioes,
    { atorId: req.user?.uid, alvoId: u.id, empresaId },
  ));
}
async function usuarioForaDoEscopo(req, usuarioId) {
  if (usuarioId && req.user?.uid && String(usuarioId) === String(req.user.uid)) return false;
  const scope = await resolverEscopoOperacional(req, { empresaId: req.empresa_id });
  if (!escopoRestritoEnforced(scope)) return false;
  const [memberships, regioes] = await Promise.all([
    membershipsDosUsuarios([usuarioId]),
    regioesUnidadesDaEmpresa(req.empresa_id),
  ]);
  return !usuarioAlcancavelNoRecorte(
    scope, memberships.get(usuarioId) || [], regioes,
    { atorId: req.user?.uid, alvoId: usuarioId, empresaId: req.empresa_id },
  );
}

// Sênior de Suporte TI (support.team.manage, sem users.manage): só enxerga e
// gerencia Júnior/Pleno da própria âncora. Cliente, Sênior e super-admin
// ficam fora do alcance dele; exclusão continua fora (desativar = status).
async function escopoSeniorSuporte(req) {
  if (req.user?.is_super_admin === true) return { senior: false, super: true };
  const eff = await ensureEffective(req).catch(() => ({ permissions: {} }));
  const p = eff?.permissions || {};
  return {
    super: false,
    senior: p['support.team.manage'] === true && p['users.manage'] !== true,
  };
}
async function templateIdsSuporte(empresaId, chaves) {
  const { data } = await supabase.from('permission_templates')
    .select('id, stable_key').eq('empresa_id', empresaId).in('stable_key', chaves);
  return data || [];
}
async function alvoEhPlataforma(req, usuarioId) {
  const { data: alvo } = await supabase.from('usuarios')
    .select('id, permission_template_id, is_super_admin')
    .eq('id', usuarioId).eq('empresa_id', req.empresa_id).maybeSingle();
  if (!alvo) return false;
  if (alvo.is_super_admin === true) return true;
  if (!alvo.permission_template_id) return false;
  const { data: tpl } = await supabase.from('permission_templates')
    .select('stable_key').eq('id', alvo.permission_template_id)
    .eq('empresa_id', req.empresa_id).maybeSingle();
  return SUPPORT_TEMPLATE_KEYS.includes(tpl?.stable_key);
}
async function alvoEhJuniorOuPleno(req, usuarioId) {
  const { data: alvo } = await supabase.from('usuarios')
    .select('id, permission_template_id, is_super_admin')
    .eq('id', usuarioId).eq('empresa_id', req.empresa_id).maybeSingle();
  if (!alvo || alvo.is_super_admin === true || !alvo.permission_template_id) return false;
  const { data: tpl } = await supabase.from('permission_templates')
    .select('stable_key').eq('id', alvo.permission_template_id)
    .eq('empresa_id', req.empresa_id).maybeSingle();
  return SUPPORT_ASSIGNABLE_BY_SENIOR.includes(tpl?.stable_key);
}

// §88 — classificação ampla da plataforma (suporte, template customizado com
// chave platformOnly ou override allow). Sênior só é exceção para Júnior/Pleno
// nas superfícies de gestão de equipe tratadas explicitamente abaixo.
async function alvoPlataformaParaCliente(req, usuario) {
  return req.user?.is_super_admin !== true
    && await usuarioAlvoEhPlataforma(supabase, usuario);
}
async function filtrarMotoristasPlataforma(req, motoristas) {
  if (req.user?.is_super_admin === true) return motoristas || [];
  const usuarios = (motoristas || []).map((m) => {
    const u = Array.isArray(m.usuarios) ? m.usuarios[0] : m.usuarios;
    return u ? { ...u, id: m.id } : { id: m.id };
  });
  const idsPlataforma = await idsUsuariosPlataforma(supabase, usuarios);
  return (motoristas || []).filter((m) => !idsPlataforma.has(m.id));
}

// Select estreito das colunas reais de `motoristas`: buscar `*` transferia
// colunas futuras do banco só para descartar em memória (latência 2026-12-15).
// Telefone mora em `usuarios` (vem pelo embed) e a tabela não tem
// created_at/updated_at — pedir coluna inexistente faz o PostgREST recusar
// a consulta inteira (500 em 2026-12-15). Resposta projetada idêntica.
const MOTORISTA_COLUNAS = 'id, empresa_id, placa_veiculo, status_cadastro, pode_finalizar_viagem, pode_criar_frete, unidade_operacional_id, cpf, financial_visibility_mode, percentual_comissao, paga_comissao';

// Grava linha de motoristas tolerando a coluna paga_comissao ainda ausente
// (pré-migration 104): sem a coluna, "Não" é codificado como percentual 0
// para nunca gerar comissão indevida; após a migration o percentual é
// preservado ao desligar. operacao: (payload) => Promise<{error}>
async function gravarMotoristaTolerante(payload, operacao) {
  let { error } = await operacao(payload);
  if (error && colunaComissaoAusente(error) && 'paga_comissao' in payload) {
    const { paga_comissao, ...semFlag } = payload;
    if (paga_comissao === false) semFlag.percentual_comissao = 0;
    ({ error } = await operacao(semFlag));
  }
  return error;
}

// §14: avisa responsáveis (drivers.manage, exceto autor) e o próprio
// motorista quando a comissão muda. Best-effort, nunca quebra o cadastro.
async function notificarComissaoAlterada({ empresa_id, motorista_id, actorId, paga, percentual, unidade_operacional_id = null }) {
  try {
    const texto = paga === false
      ? 'A empresa não paga comissão a este motorista.'
      : `Comissão definida em ${String(percentual).replace('.', ',')}%.`;
    await Promise.all([
      notificacaoService.criarParaEmpresa(empresa_id, {
        tipo: 'motorista_comissao_alterada',
        titulo: 'Comissão de motorista alterada',
        mensagem: texto,
        entidade_tipo: 'motorista',
        entidade_id: motorista_id,
        metadata: { link: '/motoristas' },
      }, { permissao: 'drivers.manage', excluir_usuario_id: actorId, unidade_operacional_id }),
      notificacaoService.criarParaUsuario(motorista_id, {
        empresa_id,
        tipo: 'motorista_comissao_alterada',
        titulo: 'Sua comissão foi atualizada',
        mensagem: texto,
        entidade_tipo: 'motorista',
        entidade_id: motorista_id,
      }),
    ]);
  } catch (_) { /* best-effort */ }
}

// Camadas de PII do ator (Frente B): completo = quem gerencia o cadastro;
// financeiro = quem vê financeiro operacional. Super-admin = completo.
async function camadasPii(req) {
  if (req.user?.is_super_admin === true) return { completo: true, financeiro: true };
  const eff = await ensureEffective(req).catch(() => ({ permissions: {} }));
  const p = eff?.permissions || {};
  return {
    completoMotoristas: p['drivers.manage'] === true,
    completoUsuarios: p['users.manage'] === true,
    financeiro: p['finance.operational.view'] === true,
  };
}

// Gera senha temporária aleatória e forte (sem caracteres ambíguos: 0/O/1/l/I)
// usando o crypto nativo do Node. Substitui o antigo default fixo '123456' em
// createUsuario, que era previsível. Nunca é logada nem persistida em texto puro.
function gerarSenhaTemporaria(tamanho = 14) {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let senha = '';
  for (let i = 0; i < tamanho; i++) {
    senha += alfabeto[crypto.randomInt(alfabeto.length)];
  }
  return senha;
}

// Default de comissão ao criar/aprovar motorista, conforme o tipo da empresa.
// Autônomo NÃO usa comissão fixa → default 0. Só zeramos com evidência positiva
// (tipo === 'autonomo'); tipo desconhecido/não resolvido mantém a regra atual (12%)
// para não regredir a criação de motoristas vinculados.
const defaultComissaoPorTipo = (empresaTipo) => (empresaTipo === 'autonomo' ? 0 : 12.0);

// ─── Listar Motoristas Pendentes ──────────────────────────────────────────────
exports.getPendentes = async (req, res) => {
  console.log('[adminController:getPendentes] Buscando motoristas pendentes...');
  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    const empresaAlvo = isSuperAdmin
      ? (req.query.empresa_id || null)
      : req.empresa_id;

    let query = supabase
      .from('motoristas')
      .select(`${MOTORISTA_COLUNAS}, usuarios!inner(nome, email, empresa_id, is_super_admin, permission_template_id)`)
      .eq('status_cadastro', 'pendente');

    if (empresaAlvo) {
      query = query.eq('usuarios.empresa_id', empresaAlvo);
    }
    // empresaAlvo === null → super-admin sem filtro → vê todos os pendentes

    const { data, error } = await query;

    if (error) throw error;

    const visiveis = await filtrarMotoristasPlataforma(req, data || []);
    const camadas = await camadasPii(req);
    res.status(200).json(visiveis.map((m) => projetarMotorista(m, {
      completo: camadas.completoMotoristas, financeiro: camadas.financeiro,
    })));
  } catch (error) {
    console.error('[adminController:getPendentes] Erro:', error?.code || error?.message || error);
    res.status(500).json({ message: 'Erro ao listar motoristas pendentes.' });
  }
};

// ─── Aprovar Motorista ────────────────────────────────────────────────────────
exports.approveMotorista = async (req, res) => {
  const { id } = req.params;
  const validacaoComissao = validarComissao(req.body || {});
  if (!validacaoComissao.ok) return res.status(400).json({ message: validacaoComissao.erro });

  try {
    // Validar ownership (super-admin pula)
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .eq('tipo', 'motorista')
        .single();

      if (pertenceError || !pertence || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(403).json({ message: 'Acesso negado: motorista não pertence a esta empresa.' });
      }

      // D3 (Frente D): guarda de unidade ANTES de qualquer delete —
      // gerente de filial não exclui motorista de outra filial.
      const scope = await resolverEscopoOperacional(req, { empresaId: req.empresa_id });
      if (precisaRecorteUnidade(scope)) {
        const { data: motoristaAlvo } = await supabase
          .from('motoristas')
          .select('id, unidade_operacional_id')
          .eq('id', id)
          .maybeSingle();
        if (!podeAcessarUnidadeNoRecorte(scope, motoristaAlvo?.unidade_operacional_id || null)) {
          return res.status(403).json({ message: 'Acesso negado: motorista fora do seu escopo de unidade.' });
        }
      }
    }

    // 1. Atualizar status na tabela usuarios
    const { error: userError } = await supabase
      .from('usuarios')
      .update({ status: 'ativo' })
      .eq('id', id);

    if (userError) {
      console.error('[adminController:approveMotorista] Erro ao atualizar usuarios:', userError);
      throw userError;
    }

    // Tipo da empresa do motorista → define o default de comissão (autônomo → 0).
    const { data: motEmpresa } = await supabase
      .from('motoristas')
      .select('empresas!left(tipo)')
      .eq('id', id)
      .single();
    const tipoEmpresa = Array.isArray(motEmpresa?.empresas)
      ? motEmpresa.empresas[0]?.tipo
      : motEmpresa?.empresas?.tipo;

    // 2. Atualizar motorista (autônomo nunca paga comissão percentual)
    const percentualFinal = validacaoComissao.percentual_comissao ?? defaultComissaoPorTipo(tipoEmpresa);
    const pagaFinal = tipoEmpresa === 'autonomo'
      ? false
      : (validacaoComissao.paga_comissao ?? percentualFinal > 0);
    const motError = await gravarMotoristaTolerante({
      status_cadastro: 'aprovado',
      percentual_comissao: percentualFinal,
      paga_comissao: pagaFinal,
    }, (payload) => supabase.from('motoristas').update(payload).eq('id', id));

    if (motError) {
      console.error('[adminController:approveMotorista] Erro ao atualizar motoristas:', motError);
      throw motError;
    }

    console.log(`[adminController:approveMotorista] Motorista ${id} aprovado com sucesso.`);
    res.status(200).json({ message: 'Motorista aprovado com sucesso.' });
  } catch (error) {
    console.error('[adminController:approveMotorista] Erro detalhado:', error);
    res.status(500).json({ message: 'Erro ao aprovar motorista.' });
  }
};

// ─── Listar Todos os Motoristas ───────────────────────────────────────────────
exports.getAllMotoristas = async (req, res) => {
  console.log('[adminController:getAllMotoristas] Buscando todos os motoristas...');
  try {
    let query = supabase
      .from('motoristas')
      .select(`${MOTORISTA_COLUNAS}, usuarios!inner(nome, email, status, empresa_id, telefone, cep, endereco, bairro, cidade, foto_url, is_super_admin, permission_template_id), empresas!left(nome, tipo)`);

    if (!req.user.is_super_admin) {
      // Admin comum: filtra SEMPRE pela empresa dele, ignora qualquer ?empresa_id= passado
      query = query.eq('usuarios.empresa_id', req.empresa_id);
    } else if (req.query.empresa_id) {
      // Super-admin: pode filtrar por empresa opcionalmente
      query = query.eq('usuarios.empresa_id', req.query.empresa_id);
    }
    // Super-admin sem ?empresa_id= → retorna todos

    // D3 (Frente D): escopo restrito (filial/regional, ou unidade
    // selecionada) só lista motorista da própria unidade; legado sem
    // unidade só com include_legacy_unscoped. Legado/empresa inteira e
    // super-admin sem seleção seguem como antes.
    const empresaEscopo = req.user.is_super_admin ? (req.query.empresa_id || null) : req.empresa_id;
    if (empresaEscopo) {
      const scope = await resolverEscopoOperacional(req, { empresaId: empresaEscopo });
      if (scope.mode === 'NO_ACCESS' || scope.mode === 'NO_COMPANY') {
        return res.status(403).json({ message: 'Escopo operacional não autorizado.' });
      }
      if (precisaRecorteUnidade(scope)) {
        const filtro = scope.effective_filter_unit_ids || [];
        if (filtro.length) {
          query = query.in('unidade_operacional_id', filtro);
        } else if ((scope.allowed_unit_ids || []).length) {
          query = scope.include_legacy_unscoped
            ? query.or(`unidade_operacional_id.is.null,unidade_operacional_id.in.(${scope.allowed_unit_ids.join(',')})`)
            : query.in('unidade_operacional_id', scope.allowed_unit_ids);
        } else if (scope.include_legacy_unscoped) {
          query = query.is('unidade_operacional_id', null);
        } else {
          query = query.in('unidade_operacional_id', ['00000000-0000-0000-0000-000000000000']);
        }
      }
    }

    const { data, error } = await query;

    if (error) throw error;
    // Achata o tipo da empresa por motorista (mesmo padrão de getUsuarios).
    // Necessário para o painel diferenciar autônomo de vinculado nos cálculos
    // financeiros (PRs seguintes). Não altera nenhum cálculo aqui.
    const visiveis = await filtrarMotoristasPlataforma(req, data || []);
    const camadas = await camadasPii(req);
    const motoristasComTipo = visiveis.map(m => projetarMotorista({
      ...m,
      empresa_tipo: Array.isArray(m.empresas)
        ? m.empresas[0]?.tipo || null
        : m.empresas?.tipo || null,
    }, { completo: camadas.completoMotoristas, financeiro: camadas.financeiro }));
    res.status(200).json(motoristasComTipo);
  } catch (error) {
    console.error('[adminController:getAllMotoristas] Erro detalhado:', error);
    res.status(500).json({ message: 'Erro ao listar motoristas.' });
  }
};

// ─── Criar Motorista (cadastro pelo admin) ────────────────────────────────────
exports.createMotorista = async (req, res) => {
  const {
    nome, email, senha, cpf, placa_veiculo,
    telefone, cep, endereco, bairro, cidade, foto_url, pode_finalizar_viagem
  } = req.body;
  const validacaoComissao = validarComissao(req.body || {});
  if (!validacaoComissao.ok) return res.status(400).json({ message: validacaoComissao.erro });
  console.log('[adminController:createMotorista] Criando motorista:', { empresa_id: req.empresa_id });

  if (!nome || !email || !senha) {
    return res.status(400).json({ message: 'Nome, e-mail e senha são obrigatórios.' });
  }
  if (!senhaValida(senha)) {
    return res.status(400).json({ message: MENSAGEM_SENHA });
  }
  // Foto do painel: data URL é só transporte. Sanitiza (Sharp, EXIF/GPS
  // fora) ANTES de qualquer escrita; o que se grava depois é a URL
  // pública do Storage com os bytes sanitizados — nunca o data URL cru.
  let fotoPreparada;
  try {
    fotoPreparada = await prepararFotoPainel(foto_url);
  } catch (fotoErr) {
    if (fotoErr instanceof ErroFotoPainel) return res.status(fotoErr.status).json({ message: fotoErr.message });
    throw fotoErr;
  }
  const cpfDigitos = cpf ? String(cpf).replace(/\D/g, '') : '';
  if (cpfDigitos && cpfDigitos.length !== 11) {
    return res.status(400).json({ message: 'Informe um CPF válido com 11 dígitos ou deixe o campo em branco.' });
  }

  // Frente #7: trava de limite de motoristas por plano. Avaliada ANTES de criar
  // no Supabase Auth para não deixar usuário órfão. Fail-open: um erro de infra da
  // própria trava não bloqueia o cadastro (o trigger legado no banco segue como
  // backstop) — a prioridade é não regredir a operação.
  try {
    const avaliacao = await planoLimiteService.avaliarLimiteMotoristas(supabase, req.empresa_id);
    if (!avaliacao.ok) {
      return res.status(409).json(planoLimiteService.montarErroLimiteMotoristas(avaliacao));
    }
  } catch (limiteErr) {
    console.error('[adminController:createMotorista] Falha ao avaliar limite (fail-open):', limiteErr.message);
  }

  let uid = null;
  // Fora do try (M4): exceção DEPOIS de publicar a foto também remove/
  // registra o objeto recém-publicado no catch geral.
  let fotoPublicada = null;
  try {
    // 1. Criar no Supabase Auth
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password: senha,
      // Validação obrigatória: nasce NÃO confirmado; o código de validação
      // vai no e-mail de cadastro e a reivindicação só ativa após validar.
      email_confirm: false
    });

    if (authError) {
      console.error('[adminController:createMotorista] Erro no Supabase Auth:', authError.message);
      if (authError.message?.toLowerCase().includes('already') || authError.status === 422) {
        return res.status(400).json({ message: 'Este e-mail já está cadastrado no sistema.' });
      }
      return res.status(500).json({ message: 'Erro ao criar motorista. Tente novamente.' });
    }

    uid = authData.user.id;

    // 2. Inserir em usuarios (empresa do ADMIN, já ativo, senha temporária)
    const { error: userError } = await supabase
      .from('usuarios')
      .insert({
        id: uid,
        nome,
        email,
        tipo: 'motorista',
        status: 'ativo',
        empresa_id: req.empresa_id,
        senha_temporaria: true,
        telefone: telefone || null,
        cep: cep || null,
        endereco: endereco || null,
        bairro: bairro || null,
        cidade: cidade || null,
        foto_url: null
      });

    if (userError) {
      console.error('[adminController:createMotorista] Erro ao inserir em usuarios, revertendo Auth:', userError);
      const comp = await compensarIdentidade(supabase, { contexto: 'createMotorista', uid });
      return responderFalhaCadastro(res, 500, 'Erro ao salvar motorista. Tente novamente.', comp);
    }

    // P2 — atribui o template baseline 'motorista'. O ponteiro permission_template_id
    // é uma DENORMALIZAÇÃO não-autoritativa: o resolver faz dual-read por stable_key
    // (tipo→template da empresa) quando o ponteiro é null, então o efetivo do usuário
    // fica CORRETO com ou sem o assignment (sem estado parcial de permissões). Ainda
    // assim, falha de assignment é registrada (observabilidade), nunca silenciada.
    try {
      const { assignTemplateByTipo } = require('../services/permissions/permissionProvisioning');
      const r = await assignTemplateByTipo(supabase, uid, req.empresa_id, 'motorista');
      if (!r?.ok) console.error(`[adminController:createMotorista] assignment de template não concluído (não-fatal, resolver usa baseline): ${r?.reason || 'desconhecido'} (motorista=${uid})`);
    } catch (e) {
      console.error('[adminController:createMotorista] erro no assignment de template (não-fatal):', e?.message || e);
    }

    // Tipo da empresa do admin → define o default de comissão (autônomo → 0).
    const { data: empresaRow } = await supabase
      .from('empresas')
      .select('tipo')
      .eq('id', req.empresa_id)
      .single();
    const tipoEmpresa = empresaRow?.tipo || null;

    // 3. Inserir em motoristas (cpf vazio → null para não colidir no UNIQUE)
    const percentualFinal = validacaoComissao.percentual_comissao ?? defaultComissaoPorTipo(tipoEmpresa);
    const pagaFinal = tipoEmpresa === 'autonomo'
      ? false
      : (validacaoComissao.paga_comissao ?? percentualFinal > 0);
    if (pagaFinal && percentualFinal <= 0) {
      const comp = await compensarIdentidade(supabase, {
        contexto: 'createMotorista', uid, tabelas: ['usuarios'],
      });
      return responderFalhaCadastro(res, 400,
        'Informe um percentual de comissão maior que 0% ou selecione “Não” em Paga comissão.', comp);
    }
    const motError = await gravarMotoristaTolerante({
      id: uid,
      empresa_id: req.empresa_id,
      cpf: cpf && String(cpf).replace(/\D/g, '') !== '' ? String(cpf).replace(/\D/g, '') : null,
      placa_veiculo: placa_veiculo || '',
      percentual_comissao: percentualFinal,
      paga_comissao: pagaFinal,
      pode_finalizar_viagem: Boolean(pode_finalizar_viagem),
      status_cadastro: 'aprovado'
    }, (payload) => supabase.from('motoristas').insert(payload));

    if (motError) {
      console.error('[adminController:createMotorista] Erro ao inserir em motoristas, revertendo usuarios + Auth:', motError);
      const comp = await compensarIdentidade(supabase, {
        contexto: 'createMotorista', uid, tabelas: ['usuarios'],
      });
      if (motError.code === '23502') {
        return responderFalhaCadastro(res, 400, 'Informe o CPF do motorista para concluir o cadastro.', comp);
      }
      // Frente #7: se o trigger legado de limite disparar (corrida com o pré-check),
      // mapeia para o 409 amigável — nunca deixa virar 500 genérico.
      if (planoLimiteService.ehErroTriggerLimiteMotoristas(motError)) {
        try {
          const avaliacao = await planoLimiteService.avaliarLimiteMotoristas(supabase, req.empresa_id);
          const corpoLimite = planoLimiteService.montarErroLimiteMotoristas(avaliacao);
          return responderFalhaCadastro(res, 409, corpoLimite.message, comp, corpoLimite);
        } catch (_) {
          return responderFalhaCadastro(res, 409,
            'Limite de motoristas do plano atingido. Faça upgrade para adicionar mais motoristas.',
            comp, { limiteMotoristasAtingido: true });
        }
      }
      if (motError.code === '23505') {
        return responderFalhaCadastro(res, 409,
          'Este CPF já está cadastrado. Confira os dados ou contate o suporte.', comp,
          { code: 'cpf_duplicado' });
      }
      return responderFalhaCadastro(res, 500, 'Erro ao salvar dados do motorista. Tente novamente.', comp);
    }

    // Foto sanitizada vai ao Storage e a URL pública é gravada. Se
    // falhar, desfaz a criação inteira (motoristas + usuarios + Auth):
    // cadastro não nasce sem a foto em silêncio nem com foto crua.
    if (fotoPreparada.acao === 'publicar') {
      try {
        fotoPublicada = await publicarEGravarFotoPainel(supabase, uid, fotoPreparada);
      } catch (fotoErr) {
        console.error('[adminController:createMotorista] falha ao publicar foto, revertendo:', fotoErr.message);
        const comp = await compensarIdentidade(supabase, {
          contexto: 'createMotorista', uid, tabelas: ['motoristas', 'usuarios'],
        });
        const compFoto = fotoErr.compensacaoIncompleta
          ? { completa: false, falhas: [...comp.falhas, { etapa: 'storage', id: fotoErr.objetoOrfao?.path || uid }] }
          : comp;
        if (fotoErr instanceof ErroFotoPainel) {
          return responderFalhaCadastro(res, fotoErr.status, fotoErr.message, compFoto);
        }
        return responderFalhaCadastro(res, 500, 'Erro ao salvar foto do motorista. Tente novamente.', compFoto);
      }
    }

    const emailCadastro = await enviarEmailCadastroMotorista(supabase, {
      empresaId: req.empresa_id, nome, email, cpf: cpfDigitos,
      placaVeiculo: placa_veiculo, telefone, cidade,
    }).catch((e) => ({ enviado: false, motivo: 'erro_envio', confirmacao_enviada: false, confirmacao_motivo: e?.code || null }));
    console.log(`[adminController:createMotorista] Motorista criado com sucesso (uid ${uid}).`);
    res.status(201).json({
      message: emailCadastro.enviado && emailCadastro.confirmacao_enviada
        ? 'Motorista cadastrado. Enviamos em um único e-mail os dados, o código da empresa e o código de validação para o e-mail dele.'
        : 'Motorista cadastrado, mas o e-mail de cadastro/validação não foi enviado. Confira a configuração de e-mail e reenvie as instruções ao motorista.',
      uid,
      email_cadastro: emailCadastro,
    });
  } catch (error) {
    console.error('[adminController:createMotorista] Erro geral:', error);
    const comp = uid
      ? await compensarIdentidade(supabase, {
        contexto: 'createMotorista', uid, tabelas: ['motoristas', 'usuarios'],
      })
      : null;
    const compFoto = await compensarFotoPublicada(fotoPublicada, comp);
    return responderFalhaCadastro(res, 500, 'Erro inesperado ao cadastrar motorista.', compFoto);
  }
};

// ─── Uso do plano (limite de motoristas) para o painel ────────────────────────
// Read-only: devolve limite, uso atual e nome do plano da empresa do usuário
// logado, usando o MESMO serviço da trava (fonte única de contagem). Não toca
// pagamentos/faturas/Asaas. Escopo garantido por verificarEmpresa (req.empresa_id).
exports.getPlanoUso = async (req, res) => {
  if (!req.empresa_id) {
    return res.status(400).json({ message: 'Empresa não identificada.' });
  }
  try {
    const avaliacao = await planoLimiteService.avaliarLimiteMotoristas(supabase, req.empresa_id);
    return res.status(200).json({
      limite: avaliacao.limite,
      totalAtual: avaliacao.totalAtual,
      planoAtual: avaliacao.planoAtual,
      ilimitado: avaliacao.ilimitado === true,
    });
  } catch (error) {
    console.error('[adminController:getPlanoUso] Erro ao carregar uso do plano:', error.message);
    return res.status(500).json({ message: 'Erro ao carregar uso do plano.' });
  }
};

// ─── Atualizar Comissão e Dados do Motorista ──────────────────────────────────
exports.updateComissao = async (req, res) => {
  const { id } = req.params;
  const { placa_veiculo, cpf, pode_finalizar_viagem } = req.body || {};
  const validacaoComissao = validarComissao(req.body || {});
  if (!validacaoComissao.ok) return res.status(400).json({ message: validacaoComissao.erro });

  try {
    // Validar ownership (super-admin pula) e carregar estado atual p/ preservar
    // percentual ao desligar e detectar mudança p/ notificação §14.
    const isSuperAdmin = req.user.is_super_admin === true;
    let empresaMotorista = req.empresa_id;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .eq('tipo', 'motorista')
        .single();

      if (pertenceError || !pertence || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(403).json({ message: 'Acesso negado: motorista não pertence a esta empresa.' });
      }
      empresaMotorista = pertence.empresa_id;
    }

    let atual = null;
    {
      let { data, error } = await supabase.from('motoristas')
        .select('percentual_comissao, paga_comissao, empresa_id, unidade_operacional_id, empresas!left(tipo)')
        .eq('id', id).maybeSingle();
      if (error && colunaComissaoAusente(error)) {
        ({ data, error } = await supabase.from('motoristas')
          .select('percentual_comissao, empresa_id, unidade_operacional_id, empresas!left(tipo)')
          .eq('id', id).maybeSingle());
      }
      if (error) throw error;
      atual = data;
    }
    if (!atual) return res.status(404).json({ message: 'Motorista não encontrado.' });
    empresaMotorista = empresaMotorista || atual.empresa_id;
    const tipoEmpresa = Array.isArray(atual.empresas) ? atual.empresas[0]?.tipo : atual.empresas?.tipo;

    const updateData = {};
    const mexeuComissao = validacaoComissao.paga_comissao !== undefined
      || validacaoComissao.percentual_comissao !== undefined;
    let pagaFinal = atual.paga_comissao;
    let percentualFinal = atual.percentual_comissao;
    if (mexeuComissao) {
      percentualFinal = validacaoComissao.percentual_comissao ?? atual.percentual_comissao ?? defaultComissaoPorTipo(tipoEmpresa);
      pagaFinal = tipoEmpresa === 'autonomo'
        ? false
        : (validacaoComissao.paga_comissao ?? Number(percentualFinal) > 0);
      if (pagaFinal && !(Number(percentualFinal) > 0)) {
        return res.status(400).json({ message: 'Informe um percentual de comissão maior que 0% ou selecione “Não” em Paga comissão.' });
      }
      updateData.percentual_comissao = percentualFinal;
      updateData.paga_comissao = pagaFinal;
    }
    if (placa_veiculo !== undefined) updateData.placa_veiculo = placa_veiculo;
    if (cpf !== undefined) updateData.cpf = cpf;
    if (pode_finalizar_viagem !== undefined) updateData.pode_finalizar_viagem = Boolean(pode_finalizar_viagem);

    const error = await gravarMotoristaTolerante(updateData,
      (payload) => supabase.from('motoristas').update(payload).eq('id', id));
    if (error && error.code === '23505') {
      return res.status(409).json({ message: 'Este CPF já está cadastrado. Confira os dados ou contate o suporte.', code: 'cpf_duplicado' });
    }
    if (error) throw error;

    const mudouComissao = mexeuComissao
      && (pagaFinal !== atual.paga_comissao
        || Number(percentualFinal) !== Number(atual.percentual_comissao));
    if (mudouComissao) {
      await notificarComissaoAlterada({
        empresa_id: empresaMotorista, motorista_id: id,
        actorId: req.user.uid, paga: pagaFinal, percentual: percentualFinal,
        unidade_operacional_id: atual.unidade_operacional_id || null,
      });
    }

    res.status(200).json({
      message: 'Dados do motorista atualizados com sucesso.',
      paga_comissao: pagaFinal ?? null,
      percentual_comissao: percentualFinal ?? null,
    });
  } catch (error) {
    console.error('[adminController:updateComissao] Erro:', error?.code || error?.message || error);
    res.status(500).json({ message: 'Erro ao atualizar dados do motorista.' });
  }
};

// ─── Bloquear/Desbloquear Motorista ───────────────────────────────────────────
exports.blockMotorista = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body; // 'bloqueado' ou 'ativo'
  console.log(`[adminController:blockMotorista] Alterando status do motorista ${id} para ${status}...`);

  try {
    // Validar ownership (super-admin pula)
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .eq('tipo', 'motorista')
        .single();

      if (pertenceError || !pertence || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(403).json({ message: 'Acesso negado: motorista não pertence a esta empresa.' });
      }
    }

    const { error: userError } = await supabase
      .from('usuarios')
      .update({ status })
      .eq('id', id);

    if (userError) {
      console.error('[adminController:blockMotorista] Erro ao atualizar usuarios:', userError);
      throw userError;
    }

    const motStatus = status === 'bloqueado' ? 'bloqueado' : 'aprovado';

    const { error: motError } = await supabase
      .from('motoristas')
      .update({ status_cadastro: motStatus })
      .eq('id', id);

    if (motError) {
      console.error('[adminController:blockMotorista] Erro ao atualizar motoristas:', motError);
      throw motError;
    }

    if (status !== undefined && String(status || '').toLowerCase() !== 'ativo') {
      await revogarSessoesDoUsuarioSeSec1(id, 'usuario_desabilitado');
    }

    console.log(`[adminController:blockMotorista] Status do motorista ${id} alterado com sucesso.`);
    res.status(200).json({ message: `Motorista ${motStatus === 'bloqueado' ? 'bloqueado' : 'desbloqueado'}.` });
  } catch (error) {
    if (error && typeof error.httpStatus === 'number') return responderErroRevogacao(res, error);
    console.error('[adminController:blockMotorista] Erro detalhado:', error);
    res.status(500).json({ message: 'Erro ao alterar status do motorista.' });
  }
};

// Frente M (latência, 2026-12-19): órfãos do Auth são só do super-admin e
// custavam um listUsers(perPage=1000) em toda abertura/recarga da tela.
// Cache em memória de TTL curto (mesmo padrão do authorityCache: padrão
// 30 s, teto 60 s, ORFAOS_AUTH_CACHE_TTL_MS=0 desliga), só sucesso entra e
// cargas simultâneas compartilham a mesma promessa. A lista cacheada nunca
// é servida a não-super-admin (a chamada só acontece nesse ramo) e o órfão
// é recalculado por requisição contra os ids do banco — usuário recém-criado
// não duplica; exclusão no Auth pode refletir com até o TTL de atraso.
let cacheOrfaosAuth = null; // { expiraEm, users }
let cargaOrfaosAuthEmVoo = null;
function ttlCacheOrfaosAuthMs() {
  const bruto = Number(process.env.ORFAOS_AUTH_CACHE_TTL_MS);
  if (!Number.isFinite(bruto) || bruto < 0) return 30000;
  return Math.min(60000, bruto);
}
async function listarAuthUsersComCache() {
  const ttl = ttlCacheOrfaosAuthMs();
  if (ttl > 0 && cacheOrfaosAuth && cacheOrfaosAuth.expiraEm > Date.now()) {
    return cacheOrfaosAuth.users;
  }
  if (cargaOrfaosAuthEmVoo) return cargaOrfaosAuthEmVoo;
  cargaOrfaosAuthEmVoo = (async () => {
    const { data, error } = await supabase.auth.admin.listUsers({ perPage: 1000 });
    if (error) return []; // como antes: sem órfãos, lista não cai; erro não cacheia
    const users = data?.users || [];
    if (ttl > 0) cacheOrfaosAuth = { expiraEm: Date.now() + ttl, users };
    return users;
  })();
  try {
    return await cargaOrfaosAuthEmVoo;
  } finally {
    cargaOrfaosAuthEmVoo = null;
  }
}

// Frente Q (paginação de Usuários, 2026-12-19): resíduo da Frente M. Sem
// nenhum parâmetro de paginação a resposta continua sendo o array completo
// de sempre (outros consumidores: Operacional, PainelEmpresas, Termos LGPD,
// Usuários/Permissões). Com `pagina`/`limite`/`busca`/`categoria`/
// `empresa_filtro` a resposta vira envelope { dados, total, pagina, limite,
// total_paginas, contagem } e busca/filtro/contadores/página acontecem no
// servidor — DEPOIS do recorte por membership (Frente I), da invisibilidade
// de plataforma e dos órfãos do super-admin, para a página nunca furar
// escopo. O enriquecimento (templates/overrides/selo/contexto) só roda
// sobre a página pedida. Busca e categoria replicam exatamente o painel
// (nome/e-mail sem acento/caixa; mesma ordem de prioridade da categoria).
const CATEGORIAS_USUARIOS_LISTA = ['todos', 'admins', 'vinculados', 'autonomos', 'superadmins', 'outros'];
function normalizarBuscaUsuario(valor) {
  return String(valor ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
function categoriaUsuarioLista(u) {
  if (u.is_super_admin === true) return 'superadmins';
  const empresaTipo = u.empresa_tipo
    ?? (Array.isArray(u.empresas) ? u.empresas[0]?.tipo || null : u.empresas?.tipo || null);
  if (empresaTipo === 'autonomo') return 'autonomos';
  // Perfil manda sobre a classe legada: motorista vinculado tem tipo='admin'
  // (D-069) e caía em "Empresas/Admins", quebrando o filtro da tela.
  const perfil = u.perfil_acesso_stable_key || u._perfil_stable_key || null;
  if (perfil === 'motorista' || u.tipo === 'motorista') return 'vinculados';
  if (u.tipo === 'admin') return 'admins';
  return 'outros';
}
function lerPaginacaoUsuarios(query) {
  const chaves = ['pagina', 'limite', 'busca', 'categoria', 'empresa_filtro'];
  if (!chaves.some((k) => query?.[k] !== undefined)) return null;
  const pagina = query.pagina === undefined ? 1 : Number(query.pagina);
  const limiteBruto = query.limite === undefined ? 25 : Number(query.limite);
  const categoria = query.categoria === undefined ? 'todos' : String(query.categoria);
  if (!Number.isInteger(pagina) || pagina < 1
    || !Number.isInteger(limiteBruto) || limiteBruto < 1
    || !CATEGORIAS_USUARIOS_LISTA.includes(categoria)) {
    return { erro: 'Parâmetros de paginação inválidos. Confira página, limite e categoria.' };
  }
  const empresaFiltro = query.empresa_filtro && query.empresa_filtro !== 'todas'
    ? String(query.empresa_filtro) : null;
  return {
    pagina,
    limite: Math.min(100, limiteBruto),
    busca: normalizarBuscaUsuario(query.busca).slice(0, 120),
    categoria,
    empresaFiltro,
  };
}
function montarOrfaosAuth(authUsers, dbIds) {
  return (authUsers || [])
    .filter((au) => !dbIds.has(au.id))
    .map((au) => ({
      id: au.id,
      nome: au.user_metadata?.nome || au.email?.split('@')[0] || 'Sem nome',
      email: au.email,
      tipo: au.user_metadata?.role || 'admin',
      status: 'ativo',
      telefone: null,
      endereco: null,
      permissoes: { dashboard: true, motoristas: true, relatorios: true, usuarios: false, configuracoes: false },
      _orphan: true,
    }));
}

// ─── Listar Administradores ───────────────────────────────────────────────────
exports.getUsuarios = async (req, res) => {
  console.log('[adminController:getUsuarios] Listando todos os usuários...');
  try {
    const paginacao = lerPaginacaoUsuarios(req.query || {});
    if (paginacao?.erro) return res.status(400).json({ message: paginacao.erro });
    const isSuperAdmin = req.user.is_super_admin === true;
    const empresaAlvo = isSuperAdmin ? (req.query.empresa_id || null) : req.empresa_id;
    const escopo = await escopoSeniorSuporte(req);

    let query = supabase
      .from('usuarios')
      // FK explícita: !left não desambigua a relação (PGRST201 após migration 024);
      // embed to-one já é left join por padrão, semântica preservada.
      .select('id, nome, tipo, status, empresa_id, foto_url, is_super_admin, permission_template_id, email, telefone, cep, endereco, bairro, cidade, permissoes, empresas!usuarios_empresa_id_fkey(tipo)')
      .order('nome', { ascending: true });

    if (empresaAlvo) {
      query = query.eq('empresa_id', empresaAlvo);
    }
    // super-admin sem filtro → vê todos
    if (escopo.senior) {
      const tpls = await templateIdsSuporte(req.empresa_id, SUPPORT_ASSIGNABLE_BY_SENIOR);
      const ids = tpls.map((t) => t.id);
      query = ids.length
        ? query.in('permission_template_id', ids).neq('is_super_admin', true)
        : query.eq('id', '00000000-0000-0000-0000-000000000000');
    }
    const { data: usuariosBrutos, error } = await query;
    // Cliente nunca vê suporte/super ancorados na empresa. Filtro em memória
    // para não excluir quem está sem template (NOT IN descarta NULL no SQL).
    let usuariosDb = usuariosBrutos || [];
    if (error) throw error;
    if (!isSuperAdmin && !escopo.senior) {
      // Frente M (latência): classificação de plataforma e recorte por
      // membership são filtros independentes sobre a mesma lista — em
      // paralelo, aplicando os dois (interseção, ordem preservada). Erro em
      // qualquer um continua fail-closed (500, nunca lista sem recorte).
      const [idsPlataforma, recortados] = await Promise.all([
        idsUsuariosPlataforma(supabase, usuariosDb || []),
        // Frente I: escopo restrito só lista usuário alcançável por
        // membership (e o próprio ator); sem membership alcançável fica fora.
        empresaAlvo
          ? filtrarUsuariosPorEscopo(req, usuariosDb, empresaAlvo)
          : Promise.resolve(usuariosDb),
      ]);
      usuariosDb = recortados.filter((u) => !idsPlataforma.has(u.id));
    }

    // Frente Q: com paginação, busca/empresa/categoria/contadores/página
    // são aplicados sobre a lista JÁ recortada (escopo I + plataforma) e,
    // para o super-admin, com os órfãos do Auth no fim — mesma ordem e
    // mesmo conjunto que o painel filtrava em memória. Sem paginação,
    // nada muda: base do enriquecimento é a lista inteira.
    // Stable key do perfil de TODOS os usuários recortados, para a categoria
    // do filtro enxergar motorista antes de paginar (uma consulta só).
    if (paginacao && (usuariosDb || []).length) {
      const idsTpl = [...new Set(usuariosDb.map((u) => u.permission_template_id).filter(Boolean))];
      if (idsTpl.length) {
        const { data: tplsCat } = await supabase
          .from('permission_templates').select('id, stable_key').in('id', idsTpl);
        const stableCat = new Map((tplsCat || []).map((t) => [t.id, t.stable_key]));
        usuariosDb = usuariosDb.map((u) => ({ ...u, _perfil_stable_key: stableCat.get(u.permission_template_id) || null }));
      }
    }
    let authUsersPaginacao = null;
    let itensPagina = null; // itens da página (linhas do banco + órfãos)
    let metaPaginacao = null;
    if (paginacao) {
      let orfaos = [];
      // Órfão do Auth não tem empresa: com filtro de empresa ele nunca
      // pertence ao resultado (inflava "Administradores" da subpágina).
      if (isSuperAdmin && !empresaAlvo && !paginacao.empresaFiltro) {
        authUsersPaginacao = await listarAuthUsersComCache();
        orfaos = montarOrfaosAuth(authUsersPaginacao, new Set((usuariosDb || []).map((u) => u.id)));
      }
      const buscados = [...(usuariosDb || []), ...orfaos].filter((u) =>
        (!paginacao.busca
          || normalizarBuscaUsuario(u.nome).includes(paginacao.busca)
          || normalizarBuscaUsuario(u.email).includes(paginacao.busca))
        && (!paginacao.empresaFiltro || u.empresa_id === paginacao.empresaFiltro));
      // Contadores por categoria sobre a busca (antes do filtro de
      // categoria), como os cards do painel sempre mostraram.
      const contagem = { todos: buscados.length, admins: 0, vinculados: 0, autonomos: 0, superadmins: 0, outros: 0 };
      for (const u of buscados) contagem[categoriaUsuarioLista(u)] += 1;
      const filtrados = paginacao.categoria === 'todos'
        ? buscados
        : buscados.filter((u) => categoriaUsuarioLista(u) === paginacao.categoria);
      const total = filtrados.length;
      const totalPaginas = Math.max(1, Math.ceil(total / paginacao.limite));
      // Página além do fim (ex.: exclusões com a tela aberta) volta para a
      // última página válida em vez de mostrar lista vazia enganosa.
      const paginaEfetiva = Math.min(paginacao.pagina, totalPaginas);
      itensPagina = filtrados.slice((paginaEfetiva - 1) * paginacao.limite, paginaEfetiva * paginacao.limite);
      metaPaginacao = {
        total, pagina: paginaEfetiva, limite: paginacao.limite,
        total_paginas: totalPaginas, contagem,
      };
    }
    const baseEnriquecimento = paginacao
      ? itensPagina.filter((u) => !u._orphan)
      : (usuariosDb || []);

    // Nome do perfil de acesso, para a lista responder "quem tem qual acesso?"
    // sem obrigar quem lê a decorar UUID de template (§59/§107). Uma consulta só,
    // não uma por linha.
    const templateIds = [...new Set(baseEnriquecimento.map((u) => u.permission_template_id).filter(Boolean))];
    const idsUsuarios = baseEnriquecimento.map((u) => u.id).filter(Boolean);
    const empresasDistintas = [...new Set(baseEnriquecimento.map((u) => u.empresa_id).filter(Boolean))];
    // Selo honesto de escopo (matriz plano/estrutura): empresa inteira,
    // Filial X, Região Y, Nacional — e impacto de downgrade quando o
    // isolamento ficou congelado sem apagar/rebaixar ninguém.
    // Frente M (latência): templates, overrides, órfãos do Auth, memberships
    // do selo e contexto da matriz por empresa dependem só da lista já
    // recortada — uma camada em paralelo (antes memberships e contexto
    // eram 2 camadas sequenciais depois de templates/overrides/Auth).
    // Selo continua fail-open: erro nele vira rótulo padrão, lista não cai.
    let carregarContextoMatriz = null;
    let rotuloEscopo = null;
    try {
      ({ carregarContextoMatriz, rotuloEscopoUsuario: rotuloEscopo } =
        require('../services/permissions/perfilPlanoEstrutura'));
    } catch (_) { /* selo é apresentação; lista não cai por ele */ }
    const [tplsRes, overridesRes, authUsers, membershipsSelo, contextos] = await Promise.all([
      templateIds.length
        ? supabase.from('permission_templates').select('id, stable_key, display_name').in('id', templateIds)
        : Promise.resolve({ data: [] }),
      idsUsuarios.length
        ? supabase.from('user_permission_overrides').select('usuario_id, empresa_id').in('usuario_id', idsUsuarios)
        : Promise.resolve({ data: [] }),
      // Com paginação os órfãos já foram lidos para montar a página;
      // reusar evita uma segunda leitura do Auth (cache desligado).
      authUsersPaginacao
        ? Promise.resolve(authUsersPaginacao)
        : isSuperAdmin
          ? listarAuthUsersComCache()
          : Promise.resolve([]),
      rotuloEscopo && idsUsuarios.length
        ? supabase
          .from('usuario_operacional_memberships')
          .select('usuario_id, empresa_id, scope_level, unidade_operacional_id, regiao_operacional_id, grupo_id, status')
          .in('usuario_id', idsUsuarios).eq('status', 'ativo')
          .then((r) => r.data || [], () => [])
        : Promise.resolve([]),
      carregarContextoMatriz
        ? Promise.all(empresasDistintas.map((empresaId) =>
          carregarContextoMatriz(supabase, empresaId).catch(() => null)))
        : Promise.resolve(empresasDistintas.map(() => null)),
    ]);
    const perfilPorId = new Map();
    const stablePorId = new Map();
    for (const t of tplsRes.data || []) {
      perfilPorId.set(t.id, t.display_name || t.stable_key);
      stablePorId.set(t.id, t.stable_key || null);
    }
    const membershipsPorUsuario = new Map();
    for (const m of membershipsSelo || []) {
      if (!membershipsPorUsuario.has(m.usuario_id)) membershipsPorUsuario.set(m.usuario_id, []);
      membershipsPorUsuario.get(m.usuario_id).push(m);
    }
    const contextoPorEmpresa = new Map(
      empresasDistintas.map((empresaId, i) => [empresaId, contextos[i] || null]),
    );

    // TEAM-UX-001: a lista informa QUANTOS ajustes individuais a pessoa tem, nunca
    // QUAIS. Saber que existe exceção é gestão de equipe; saber qual chave foi
    // concedida é a tela de permissões, que tem outra autoridade. Uma consulta
    // agregada para todos, não uma por linha.
    const ajustesPorUsuario = new Map();
    {
      // Casa pelo par (usuário, empresa): o super-admin lista várias empresas, e um
      // override só conta para o tenant a que pertence.
      const empresaDoUsuario = new Map(baseEnriquecimento.map((u) => [u.id, u.empresa_id]));
      for (const o of overridesRes.data || []) {
        if (empresaDoUsuario.get(o.usuario_id) !== o.empresa_id) continue;
        ajustesPorUsuario.set(o.usuario_id, (ajustesPorUsuario.get(o.usuario_id) || 0) + 1);
      }
    }

    const usuariosComEmpresa = baseEnriquecimento.map(u => ({
      ...u,
      empresa_tipo: Array.isArray(u.empresas)
        ? u.empresas[0]?.tipo || null
        : u.empresas?.tipo || null,
      is_super_admin: u.is_super_admin === true,
      perfil_acesso_nome: perfilPorId.get(u.permission_template_id) || null,
      perfil_acesso_stable_key: stablePorId.get(u.permission_template_id) || null,
      escopo_rotulo: rotuloEscopo
        ? rotuloEscopo(contextoPorEmpresa.get(u.empresa_id) || null,
          stablePorId.get(u.permission_template_id) || null,
          (membershipsPorUsuario.get(u.id) || []).filter((m) => m.empresa_id === u.empresa_id))
        : 'Escopo: empresa inteira',
      ajustes_de_acesso: ajustesPorUsuario.get(u.id) || 0,
    }));

    // Órfãos do Auth (sem linha em usuarios) NÃO têm empresa_id → não dá para
    // atribuir a uma empresa. Só super-admin os vê; admin comum nunca (evita
    // vazar e-mails de outras empresas).
    if (!isSuperAdmin) {
      const camadas = await camadasPii(req);
      const dados = (usuariosComEmpresa || []).map((u) =>
        projetarUsuario(u, { completo: camadas.completoUsuarios }));
      if (!paginacao) return res.status(200).json(dados);
      return res.status(200).json({ dados, ...metaPaginacao });
    }

    if (paginacao) {
      // Página na ordem montada (banco ordenado por nome, órfãos no fim);
      // linha do banco sai enriquecida, órfão sai como sempre saiu.
      const enriquecidoPorId = new Map((usuariosComEmpresa || []).map((u) => [u.id, u]));
      const dados = itensPagina.map((u) =>
        projetarUsuario(u._orphan ? u : enriquecidoPorId.get(u.id), { completo: true }));
      return res.status(200).json({ dados, ...metaPaginacao });
    }

    const dbIds = new Set((usuariosComEmpresa || []).map(u => u.id));
    const orphans = empresaAlvo ? [] : montarOrfaosAuth(authUsers, dbIds);

    res.status(200).json([...(usuariosComEmpresa || []), ...orphans].map((u) => projetarUsuario(u, { completo: true })));
  } catch (error) {
    console.error('[adminController:getUsuarios] Erro detalhado ao listar usuários admin:', error);
    res.status(500).json({ message: 'Erro ao listar administradores.' });
  }
};

// ─── Criar Administrador ──────────────────────────────────────────────────────
// ─── Trocar o perfil de acesso de um usuário ────────────────────────────────
//
// Existe aqui, sob `users.manage`, e não só em routes/permissions.js sob
// `permissions.manage`, pelo mesmo motivo da listagem: trocar o perfil de alguém é
// gestão de equipe, não edição do significado do perfil.
//
// Duas guardas, nesta ordem: a política de não-escalação (o ator não pode conceder
// mais do que tem) e, na gravação, a RPC `atribuir_template_guardando_ultimo_admin`,
// que serializa a mudança e recusa deixar a empresa sem administrador válido.
exports.alterarPerfilDeAcesso = async (req, res) => {
  const { id } = req.params;
  const { perfil_acesso_id, escopo } = req.body || {};
  try {
    const { autorizarAtribuicao } = require('../services/permissions/assignableTemplates');

    // Tenant: o alvo precisa ser desta empresa. Sem isto, um id de outra empresa
    // chegaria à RPC — que também recusa, mas a negativa correta é aqui.
    const { data: alvo } = await supabase
      .from('usuarios')
      .select('id, empresa_id, is_super_admin, permission_template_id, tipo')
      .eq('id', id).eq('empresa_id', req.empresa_id).maybeSingle();
    if (!alvo) return res.status(404).json({ message: 'Usuário não encontrado.' });
    // Nome distinto do `escopo` do corpo: antes o sombreamento fazia a
    // autorização receber { super, senior } e o vínculo filial/região
    // pedido pela tela nunca chegava a `autorizarAtribuicao`.
    const escopoSenior = await escopoSeniorSuporte(req);
    if (escopoSenior.senior && !(await alvoEhJuniorOuPleno(req, id))) {
      return res.status(403).json({ message: 'Analista Sênior só gerencia Júnior e Pleno de Suporte TI.' });
    }
    if (!escopoSenior.super && !escopoSenior.senior && await alvoPlataformaParaCliente(req, alvo)) {
      return res.status(404).json({ message: 'Usuário não encontrado.' });
    }
    // Frente J: guarda de escopo antes de autorizar/gravar perfil ou vínculo.
    if (!escopoSenior.super && !escopoSenior.senior && await usuarioForaDoEscopo(req, id)) {
      return res.status(403).json({ message: 'Acesso negado: usuário fora do seu escopo de unidade.' });
    }

    const autorizacao = await autorizarAtribuicao(supabase, {
      actor: { ...req.user, empresa_id: req.empresa_id },
      empresaId: req.empresa_id,
      templateId: perfil_acesso_id,
      escopo: escopo || {},
      usuarioId: id,
    });
    if (!autorizacao.ok) return res.status(autorizacao.status).json({ message: autorizacao.message });

    const { error } = await supabase.rpc('atribuir_template_guardando_ultimo_admin', {
      p_usuario_id: id,
      p_empresa_id: req.empresa_id,
      p_template_id: perfil_acesso_id,
      p_actor_user_id: req.user?.uid || null,
    });
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('ultimo_admin')) {
        return res.status(409).json({
          message: 'Não é possível mudar o perfil do último administrador da empresa. '
            + 'Promova outra pessoa a administrador antes de continuar.',
        });
      }
      if (msg.includes('usuario_nao_encontrado')) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      throw error;
    }

    // Vínculo de escopo na MESMA operação: gerente hierárquico não nasce sem
    // filial/região em modo enforced. Se o vínculo falhar, volta o perfil
    // anterior — nunca fica perfil novo sem escopo nem escopo sem perfil.
    if (autorizacao.membership) {
      try {
        const { aplicarMembershipEscopo } = require('../services/permissions/perfilPlanoEstrutura');
        await aplicarMembershipEscopo(supabase, {
          empresaId: req.empresa_id, usuarioId: id,
          actorId: req.user?.uid || null, membership: autorizacao.membership,
        });
      } catch (membershipError) {
        console.error('[adminController:alterarPerfilDeAcesso] vínculo de escopo falhou:', membershipError?.message || membershipError);
        // Restaura o estado anterior REAL (M1), inclusive sem template:
        // a RPC recusa p_template_id null (guarda_admin_payload_invalido),
        // então o anterior null volta por update direto; e a RPC também
        // sobrescreveu `tipo` com o stable_key novo, que volta ao tipo
        // anterior. Update condicional ao template que ESTA requisição
        // gravou (ou ao anterior já restaurado pela RPC): se outra
        // operação mudou o perfil no meio, não sobrescreve — registra
        // compensação incompleta para reconciliação.
        let comp = null;
        try {
          if (alvo.permission_template_id) {
            const { error: rollbackError } = await supabase.rpc('atribuir_template_guardando_ultimo_admin', {
              p_usuario_id: id, p_empresa_id: req.empresa_id,
              p_template_id: alvo.permission_template_id, p_actor_user_id: req.user?.uid || null,
            });
            if (rollbackError) throw rollbackError;
          }
          const restauracao = { permission_template_id: alvo.permission_template_id ?? null };
          if (alvo.tipo !== undefined && alvo.tipo !== null) restauracao.tipo = alvo.tipo;
          const { data: restaurado, error: erroRestaurar } = await supabase
            .from('usuarios')
            .update(restauracao)
            .eq('id', id)
            .eq('empresa_id', req.empresa_id)
            .eq('permission_template_id', alvo.permission_template_id || perfil_acesso_id)
            .select('id');
          if (erroRestaurar) throw erroRestaurar;
          if (!Array.isArray(restaurado) || restaurado.length !== 1) {
            throw new Error('restauração do perfil anterior não afetou exatamente 1 registro');
          }
          // Trilha de auditoria da restauração (resíduo M1): com template
          // anterior, a RPC já inseriu o evento; com anterior null, o
          // update direto não insere — sem este insert, permission_
          // change_events mostraria a atribuição nova sem a restauração.
          // Action dentro do CHECK da migration 072. Falha aqui não desfaz
          // a restauração, mas marca compensação incompleta (etapa
          // própria) em vez de declarar trilha completa.
          if (!alvo.permission_template_id) {
            const { error: erroEvento } = await supabase
              .from('permission_change_events')
              .insert({
                empresa_id: req.empresa_id,
                action: 'user.template_changed',
                actor_user_id: req.user?.uid || null,
                target_type: 'user',
                target_id: id,
                before_value: perfil_acesso_id || null,
                after_value: null,
                metadata: {
                  restauracao_compensatoria: true,
                  motivo: 'vinculo_escopo_falhou',
                  tipo_anterior: alvo.tipo ?? null,
                },
              });
            if (erroEvento) {
              const falhaEvento = new Error(
                `evento de auditoria da restauração não gravado: ${erroEvento.message || erroEvento}`);
              falhaEvento.etapaCompensacao = 'perfil_anterior_auditoria';
              throw falhaEvento;
            }
          }
        } catch (rollbackErr) {
          console.error(`[adminController:alterarPerfilDeAcesso] restauração do perfil anterior falhou id=${id}:`,
            rollbackErr?.message || rollbackErr, '— preservar para recuperação');
          comp = {
            completa: false,
            falhas: [{ etapa: rollbackErr?.etapaCompensacao || 'perfil_anterior', id }],
          };
        }
        const soAuditoria = comp && comp.falhas[0].etapa === 'perfil_anterior_auditoria';
        return responderFalhaCadastro(res, 500, soAuditoria
          ? 'Não foi possível vincular o escopo. O perfil anterior foi restaurado, mas o registro de auditoria da restauração falhou.'
          : comp
            ? 'Não foi possível vincular o escopo nem restaurar o perfil anterior automaticamente.'
            : 'Não foi possível vincular o escopo. O perfil anterior foi mantido.', comp);
      }
    }

    // Mudar de perfil muda o que a pessoa pode fazer: a sessão aberta precisa
    // refletir isso, como já ocorre em qualquer alteração de autoridade.
    await revogarSessoesDoUsuarioSeSec1(id, 'role_alterada');

    res.status(200).json({ ok: true, escopo_rotulo: autorizacao.escopo_rotulo || null });
  } catch (err) {
    console.error('[adminController:alterarPerfilDeAcesso]', err?.message || err);
    res.status(500).json({ message: 'Não foi possível alterar o perfil de acesso.' });
  }
};

// ─── Perfis de acesso que o ator pode atribuir ──────────────────────────────
// Já filtrado no servidor (§18): a tela recebe apenas o que é legítimo oferecer.
exports.getPerfisAtribuiveis = async (req, res) => {
  try {
    const { listarPerfisAtribuiveis } = require('../services/permissions/assignableTemplates');
    const { itens, matriz } = await listarPerfisAtribuiveis(supabase, {
      actor: { ...req.user, empresa_id: req.empresa_id },
      empresaId: req.empresa_id,
    });
    res.status(200).json({ itens, matriz });
  } catch (err) {
    console.error('[adminController:getPerfisAtribuiveis]', err?.message || err);
    res.status(500).json({ message: 'Não foi possível carregar os perfis de acesso.' });
  }
};

exports.createUsuario = async (req, res) => {
  const {
    email, senha, nome, telefone, cep, endereco, bairro, cidade, foto_url, permissoes, tipo,
    perfil_acesso_id, client_request_id, escopo,
  } = req.body;
  console.log('[adminController:createUsuario] Criando usuário:', { perfil_acesso_id });

  if (!email || !nome) {
    return res.status(400).json({ message: 'Nome e e-mail são obrigatórios.' });
  }
  if (senha && !senhaValida(senha)) {
    return res.status(400).json({ message: MENSAGEM_SENHA });
  }
  // Foto do painel: data URL é só transporte. Sanitiza (Sharp, EXIF/GPS
  // fora) ANTES de qualquer escrita; o que se grava depois é a URL
  // pública do Storage com os bytes sanitizados — nunca o data URL cru.
  let fotoPreparada;
  try {
    fotoPreparada = await prepararFotoPainel(foto_url);
  } catch (fotoErr) {
    if (fotoErr instanceof ErroFotoPainel) return res.status(fotoErr.status).json({ message: fotoErr.message });
    throw fotoErr;
  }
  // Defense-in-depth: este fluxo genérico cria apenas usuários administrativos. Motorista
  // exige linha correspondente em `motoristas` (placa, comissão, etc.), criada só pelo fluxo
  // próprio (createMotorista). Aceitar tipo='motorista' aqui geraria "motorista fantasma".
  if (tipo === 'motorista') {
    return res.status(400).json({ message: 'Motoristas devem ser cadastrados pelo fluxo de Motoristas.' });
  }
  // A recusa de `tipo='operador'` que existia aqui era a raiz do USR-001: o backend
  // dizia "Operador ainda não possui permissões no painel", quando na verdade os
  // templates existiam desde a 072. O perfil agora vem por `perfil_acesso_id`
  // (template canônico), validado contra a política de atribuição — não por um
  // rótulo legado com lista de permitidos embutida no controller.

  // [B1a] Super-admin deve escolher a empresa-alvo explicitamente (?empresa_id=, que o
  // tenant.js resolve marcando req.impersonating). Sem isso, req.empresa_id seria a empresa
  // do próprio super-admin → o usuário nasceria na empresa errada. Exige seleção explícita.
  if (req.user.is_super_admin === true && !req.impersonating) {
    return res.status(400).json({ message: 'Selecione a empresa para criar o usuário.' });
  }

  // [B1a] Validar que a empresa-alvo resolvida (req.empresa_id) existe — vale para super-admin
  // impersonando e para admin comum. Evita criar usuário órfão ou em empresa inexistente.
  if (!req.empresa_id) {
    return res.status(400).json({ message: 'Empresa do usuário não identificada.' });
  }
  const { data: empresaAlvo, error: empresaAlvoError } = await supabase
    .from('empresas')
    .select('id')
    .eq('id', req.empresa_id)
    .single();
  if (empresaAlvoError || !empresaAlvo) {
    return res.status(400).json({ message: 'Empresa selecionada não encontrada.' });
  }

  // PERFIL DE ACESSO — decidido no servidor, antes de qualquer escrita.
  //
  // A autorização acontece AQUI e não depois: se a checagem viesse após criar a
  // identidade, uma tentativa de escalação deixaria um usuário órfão no Auth. E o
  // que a tela mandou não é confiado — `autorizarAtribuicao` reconfere a empresa
  // do template e a contenção contra o efetivo do ator (§17/§82).
  const { autorizarAtribuicao } = require('../services/permissions/assignableTemplates');
  let perfilEscolhido = null;
  let membershipEscopo = null;
  let escopoRotulo = null;
  try {
    const autorizacao = await autorizarAtribuicao(supabase, {
      actor: { ...req.user, empresa_id: req.empresa_id },
      empresaId: req.empresa_id,
      templateId: perfil_acesso_id,
      escopo: escopo || {},
    });
    if (!autorizacao.ok) {
      return res.status(autorizacao.status).json({ message: autorizacao.message });
    }
    perfilEscolhido = autorizacao.template;
    membershipEscopo = autorizacao.membership || null;
    escopoRotulo = autorizacao.escopo_rotulo || null;
  } catch (e) {
    console.error('[adminController:createUsuario] falha ao validar perfil de acesso:', e?.message || e);
    return res.status(500).json({ message: 'Não foi possível validar o perfil de acesso.' });
  }

  // EMBARCADOR (perfil externo): não cria conta interna nem senha. Provisiona
  // organização + relacionamento + convite do Portal; ele define a própria
  // senha ao ativar. Sem Mesa/Frota/Torre/Financeiro — baseline interno vazio.
  if (perfilEscolhido?.stable_key === 'embarcador') {
    try {
      const mgmt = require('../services/shipperPortal/shipperManagementService');
      const cad = await mgmt.cadastrarEmbarcador(supabase, {
        empresaId: req.empresa_id, user: req.user, body: { nome },
      });
      const conv = await mgmt.convidarContato(supabase, {
        empresaId: req.empresa_id, user: req.user,
        body: { relationship_id: cad.relationship_id, email, nome },
      });
      return res.status(201).json({
        ok: true, externo: true, perfil: 'embarcador',
        message: 'Embarcador criado. Envie o link de convite para ele ativar o acesso ao Portal e definir a própria senha.',
        relationship_id: cad.relationship_id, shipper_org_id: cad.shipper_org_id,
        convite: conv.convite,
        convite_link: `/portal/embarcador/convite?token=${encodeURIComponent(conv.token)}`,
      });
    } catch (e) {
      return res.status(e?.status || 500).json({ message: e?.message || 'Não foi possível criar o embarcador.' });
    }
  }

  // IDEMPOTÊNCIA (§25/§90). Sem isto, um duplo clique ou um retry de rede criava
  // duas identidades no Auth; a segunda falhava por e-mail duplicado, mas só
  // depois de já ter havido escrita. Antes de qualquer criação, um e-mail que já
  // existe nesta empresa devolve o usuário existente em vez de tentar de novo.
  const emailNormalizado = String(email).trim().toLowerCase();
  const { data: jaExiste } = await supabase
    .from('usuarios')
    .select('id, nome, email, empresa_id, is_super_admin, permission_template_id')
    .eq('empresa_id', req.empresa_id)
    .ilike('email', emailNormalizado)
    .maybeSingle();
  if (jaExiste) {
    const escopo = await escopoSeniorSuporte(req);
    const seniorPodeVer = escopo.senior && await alvoEhJuniorOuPleno(req, jaExiste.id);
    if (!seniorPodeVer && await alvoPlataformaParaCliente(req, jaExiste)) {
      return res.status(409).json({ message: 'Já existe um usuário com este e-mail nesta empresa.' });
    }
    // Repetição do MESMO envio (mesmo client_request_id) converge para o usuário
    // já criado. Um e-mail repetido sem esse marcador é erro do operador, e é
    // dito como tal.
    if (client_request_id) {
      return res.status(200).json({
        message: 'Usuário já criado.', uid: jaExiste.id, idempotent: true,
      });
    }
    return res.status(409).json({ message: 'Já existe um usuário com este e-mail nesta empresa.' });
  }

  // Se o admin informou senha, usa a dele; senão gera uma aleatória forte.
  // A gerada é devolvida UMA única vez no response (senha_temporaria_gerada) para
  // o painel exibir ao admin; não é logada nem gravada em texto puro em `usuarios`.
  const senhaInformada = typeof senha === 'string' && senha.trim().length > 0;
  const senhaFinal = senhaInformada ? senha : gerarSenhaTemporaria();

  // Fora do try: exceção depois de criar a identidade também compensa
  // (antes, o catch geral não desfazia nada e sobrava órfão).
  let uidCriado = null;
  let fotoPublicada = null;
  try {
    // 1. Criar no Supabase Auth
    console.log('[adminController:createUsuario] Criando no Supabase Auth...');
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password: senhaFinal,
      email_confirm: true
    });

    if (authError) {
      console.error('[adminController:createUsuario] Erro no Supabase Auth:', authError.message);
      if (authError.message?.toLowerCase().includes('already') || authError.status === 422) {
        return res.status(400).json({ message: 'Este e-mail já está cadastrado no sistema.' });
      }
      return res.status(500).json({ message: 'Erro ao criar usuário. Tente novamente.' });
    }

    const uid = authData.user.id;
    uidCriado = uid;
    console.log(`[adminController:createUsuario] Criado com UID ${uid}. Gravando na tabela usuarios...`);

    // 2. Inserir na tabela usuarios
    const { error: userError } = await supabase
      .from('usuarios')
      .insert({
        id: uid,
        nome,
        email,
        // `tipo` NÃO é mais o papel da pessoa — é a CLASSE DA CONTA, mantida por
        // compatibilidade (§65). Quem decide o que ela pode fazer é o template
        // canônico em `permission_template_id`, resolvido por `requirePermission`.
        //
        // Por que 'admin' para todo usuário interno, inclusive Operador: o
        // middleware `isAdmin` exigia `role === 'admin'` e guardava 80 rotas.
        // Esse acoplamento foi desfeito em RBV9-INV-110: nenhuma autorização de
        // produto depende mais da classe de conta. O valor continua `admin` porque
        // trocá-lo agora é mudança de dado em produção, não de código — e nada mais
        // o lê como papel. Aqui `tipo` significa "conta interna da empresa, não
        // motorista"; a autoridade é o template.
        //
        // Consequência que a atomicidade acima protege: se o ponteiro de template
        // ficasse nulo, o resolver cairia no baseline por `tipo` — Administrador —
        // e um Operador viraria administrador em silêncio. É exatamente por isso
        // que a atribuição do perfil deixou de ser best-effort.
        tipo: 'admin',
        status: 'ativo',
        empresa_id: req.empresa_id,
        // [B1a] Usuário criado pelo admin nasce com senha provisória → força troca no 1º acesso.
        senha_temporaria: true,
        telefone: telefone || null,
        cep: cep || null,
        endereco: endereco || null,
        bairro: bairro || null,
        cidade: cidade || null,
        foto_url: null,
        permissoes: permissoes || { dashboard: true, motoristas: true, relatorios: true, usuarios: false, configuracoes: false }
      });

    if (userError) {
      console.error('[adminController:createUsuario] Erro ao inserir na tabela usuarios:', userError.message);
      const comp = await compensarIdentidade(supabase, { contexto: 'createUsuario', uid });
      return responderFalhaCadastro(res, 500, 'Erro ao salvar dados do administrador. Tente novamente.', comp);
    }

    // ATRIBUIÇÃO DO PERFIL — agora é parte do sucesso, não um "best-effort".
    //
    // Antes, esta etapa era um try/catch marcado como não-fatal, com o argumento de
    // que o resolver cai no baseline por `stable_key` quando o ponteiro é nulo.
    // Isso era verdade enquanto o único perfil possível era Administrador: o
    // baseline por `tipo='admin'` coincidia com o que se queria. Passando a existir
    // Operador e Gerente, deixou de ser: um assignment que falhasse produziria
    // silenciosamente um usuário com MAIS acesso do que o pretendido — o resolver
    // resolveria por `tipo`, que continua 'admin' por compatibilidade legada.
    //
    // Um usuário provisionado pela metade não pode ficar de pé. Se a atribuição
    // falhar, desfazemos a criação inteira e devolvemos erro.
    const { error: perfilError } = await supabase
      .from('usuarios')
      .update({ permission_template_id: perfilEscolhido.id })
      .eq('id', uid)
      .eq('empresa_id', req.empresa_id);

    if (perfilError) {
      console.error('[adminController:createUsuario] falha ao atribuir perfil — desfazendo criação:', perfilError.message || perfilError);
      const comp = await compensarIdentidade(supabase, {
        contexto: 'createUsuario', uid, tabelas: ['usuarios'],
      });
      return responderFalhaCadastro(res, 500, comp.completa
        ? 'Não foi possível concluir a criação do usuário. Nenhum acesso foi criado. Tente novamente.'
        : 'Não foi possível concluir a criação do usuário. Tente novamente.', comp);
    }

    // Vínculo de escopo na mesma operação (matriz plano/estrutura).
    if (membershipEscopo) {
      try {
        const { aplicarMembershipEscopo } = require('../services/permissions/perfilPlanoEstrutura');
        await aplicarMembershipEscopo(supabase, {
          empresaId: req.empresa_id, usuarioId: uid,
          actorId: req.user?.uid || null, membership: membershipEscopo,
        });
      } catch (membershipError) {
        console.error('[adminController:createUsuario] vínculo de escopo falhou — desfazendo:', membershipError?.message || membershipError);
        const comp = await compensarIdentidade(supabase, {
          contexto: 'createUsuario', uid, tabelas: ['usuarios'],
        });
        return responderFalhaCadastro(res, 500, comp.completa
          ? 'Não foi possível concluir a criação com o vínculo de escopo. Nenhum acesso foi criado.'
          : 'Não foi possível concluir a criação com o vínculo de escopo.', comp);
      }
    }

    // Foto sanitizada vai ao Storage e a URL pública é gravada. Se
    // falhar, desfaz a criação inteira (usuarios + Auth), como nas
    // demais etapas atômicas deste fluxo.
    if (fotoPreparada.acao === 'publicar') {
      try {
        fotoPublicada = await publicarEGravarFotoPainel(supabase, uid, fotoPreparada);
      } catch (fotoErr) {
        console.error('[adminController:createUsuario] falha ao publicar foto, revertendo:', fotoErr.message);
        const comp = await compensarIdentidade(supabase, {
          contexto: 'createUsuario', uid, tabelas: ['usuarios'],
        });
        const compFoto = fotoErr.compensacaoIncompleta
          ? { completa: false, falhas: [...comp.falhas, { etapa: 'storage', id: fotoErr.objetoOrfao?.path || uid }] }
          : comp;
        if (fotoErr instanceof ErroFotoPainel) {
          return responderFalhaCadastro(res, fotoErr.status, fotoErr.message, compFoto);
        }
        return responderFalhaCadastro(res, 500, 'Erro ao salvar foto do usuário. Tente novamente.', compFoto);
      }
    }

    console.log(`[adminController:createUsuario] Usuário criado com sucesso (uid ${uid}).`);
    const resposta = { message: 'Usuário criado com sucesso.', uid, escopo_rotulo: escopoRotulo };
    // Só retorna a senha quando foi o backend que a gerou (admin não informou).
    if (!senhaInformada) resposta.senha_temporaria_gerada = senhaFinal;
    res.status(201).json(resposta);
  } catch (error) {
    console.error('[adminController:createUsuario] Erro geral:', error);
    const comp = uidCriado
      ? await compensarIdentidade(supabase, {
        contexto: 'createUsuario', uid: uidCriado, tabelas: ['usuarios'],
      })
      : null;
    const compFoto = await compensarFotoPublicada(fotoPublicada, comp);
    return responderFalhaCadastro(res, 500, 'Erro inesperado ao criar administrador.', compFoto);
  }
};

// ─── Resetar Senha de Usuário ───────────────────────────────────────────────
exports.resetSenhaUsuario = async (req, res) => {
  const { id } = req.params;
  const { nova_senha } = req.body;
  console.log(`[adminController:resetSenhaUsuario] Resetando senha do usuário ${id}...`);

  if (!nova_senha || typeof nova_senha !== 'string' || !senhaValida(nova_senha)) {
    return res.status(400).json({ message: MENSAGEM_SENHA });
  }

  try {
    // Ownership: super-admin pode resetar qualquer um;
    // admin comum só pode resetar motorista da própria empresa.
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, tipo, status, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .single();

      if (pertenceError || !pertence || pertence.tipo !== 'motorista'
        || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      // Frente J: guarda de escopo antes de tocar a senha no Auth.
      if (await usuarioForaDoEscopo(req, id)) {
        return res.status(403).json({ message: 'Acesso negado: usuário fora do seu escopo de unidade.' });
      }
    }

    const { data, error } = await supabase.auth.admin.updateUserById(id, {
      password: nova_senha
    });

    if (error) {
      console.error('[adminController:resetSenhaUsuario] Erro no Supabase Auth:', error);
      return res.status(500).json({ message: 'Erro ao resetar senha do usuário.' });
    }

    const { error: dbError } = await supabase
      .from('usuarios')
      .update({ senha_temporaria: true })
      .eq('id', id);

    if (dbError) {
      console.error('[adminController:resetSenhaUsuario] Erro ao atualizar senha_temporaria:', dbError.message);
    }

    await revogarSessoesDoUsuarioSeSec1(id, 'senha_resetada');

    console.log(`[adminController:resetSenhaUsuario] Senha resetada com sucesso para ${id}.`);
    res.status(200).json({ message: 'Senha resetada com sucesso.' });
  } catch (error) {
    if (error && typeof error.httpStatus === 'number') return responderErroRevogacao(res, error);
    console.error('[adminController:resetSenhaUsuario] Erro detalhado:', error);
    res.status(500).json({ message: 'Erro ao resetar senha do usuário.' });
  }
};

// ─── Atualizar Administrador ──────────────────────────────────────────────────
exports.updateUsuario = async (req, res) => {
  const { id } = req.params;
  const { nome, telefone, cep, endereco, bairro, cidade, foto_url, permissoes, status, tipo } = req.body;
  console.log(`[adminController:updateUsuario] Atualizando usuário ${id}:`, { status, tipo });
  // Fora do try: o catch precisa remover o objeto se o update falhar
  // depois da publicação da foto nova. Se a escrita JÁ concluiu (ex.:
  // revogação de sessão falhou depois), a foto nova é a vigente e NÃO
  // é removida — remover quebraria o foto_url recém-gravado (M5).
  let fotoPublicada = null;
  let escritaConcluida = false;

  try {
    // Validar ownership (super-admin pula)
    const isSuperAdmin = req.user.is_super_admin === true;
    const escopo = await escopoSeniorSuporte(req);
    if (escopo.senior && !(await alvoEhJuniorOuPleno(req, id))) {
      return res.status(403).json({ message: 'Analista Sênior só gerencia Júnior e Pleno de Suporte TI.' });
    }
    if (escopo.senior && (permissoes !== undefined || tipo !== undefined)) {
      return res.status(403).json({ message: 'Analista Sênior altera contato e status de Júnior/Pleno; perfil muda pela troca de perfil de acesso.' });
    }
    let usuarioAtual = null;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, tipo, status, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .single();

      if (pertenceError || !pertence
        || (!escopo.senior && await alvoPlataformaParaCliente(req, pertence))) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      usuarioAtual = pertence;
      // Frente I: guarda de escopo antes de qualquer escrita.
      if (!escopo.senior && await usuarioForaDoEscopo(req, id)) {
        return res.status(403).json({ message: 'Acesso negado: usuário fora do seu escopo de unidade.' });
      }
    }

    const tipoProtegidoSolicitado = tipo === 'motorista' || tipo === 'operador';
    if (tipoProtegidoSolicitado && !usuarioAtual) {
      const { data: usuario, error: usuarioError } = await supabase
        .from('usuarios')
        .select('id, tipo')
        .eq('id', id)
        .single();

      if (usuarioError || !usuario) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      usuarioAtual = usuario;
    }

    if (tipoProtegidoSolicitado && tipo !== usuarioAtual.tipo) {
      return res.status(400).json({ message: 'Não é permitido alterar o tipo do usuário para motorista ou operador.' });
    }

    // Foto (usuário ou motorista — a edição dos dois passa por aqui):
    //  - valor idêntico ao já gravado = grandfather/round-trip do painel:
    //    preserva como está, sem republicar nem apagar (foto antiga fora
    //    do padrão não quebra editar nome/telefone, mas também não ganha
    //    passe para valor NOVO contornar a sanitização);
    //  - data URL novo = transporte: sanitiza com Sharp antes de
    //    qualquer escrita e publica os bytes sanitizados no Storage;
    //    foto_url gravado é só a URL pública resultante;
    //  - referência https nova só se for avatar do próprio Storage E do
    //    próprio usuário alvo, e mesmo assim os bytes são baixados,
    //    validados, sanitizados e republicados em objeto novo (a URL
    //    informada nunca é gravada como veio: objeto legado do próprio
    //    usuário pode ainda carregar EXIF/GPS; objeto antigo não é
    //    sobrescrito nem apagado);
    //  - ''/null = remover foto, como antes.
    let fotoUrlFinal;
    let fotoAlterada = false;
    if (foto_url !== undefined) {
      const { data: atual, error: atualError } = await supabase
        .from('usuarios')
        .select('foto_url')
        .eq('id', id)
        .maybeSingle();
      if (atualError) throw atualError;
      if (!atual) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      if (atual.foto_url !== foto_url) {
        let fotoPreparada;
        try {
          fotoPreparada = await prepararFotoPainel(foto_url, { uidAlvo: id, supabase });
        } catch (fotoErr) {
          if (fotoErr instanceof ErroFotoPainel) return res.status(fotoErr.status).json({ message: fotoErr.message });
          throw fotoErr;
        }
        if (fotoPreparada.acao === 'publicar') {
          try {
            fotoPublicada = await publicarFotoPainel(supabase, id, fotoPreparada);
          } catch (fotoErr) {
            if (fotoErr instanceof ErroFotoPainel) {
              const compFoto = fotoErr.compensacaoIncompleta
                ? {
                  completa: false,
                  falhas: [{
                    etapa: 'storage',
                    id: fotoErr.objetoOrfao
                      ? `${fotoErr.objetoOrfao.bucket}/${fotoErr.objetoOrfao.path}` : id,
                  }],
                }
                : null;
              return responderFalhaCadastro(res, fotoErr.status, fotoErr.message, compFoto);
            }
            throw fotoErr;
          }
          fotoUrlFinal = fotoPublicada.url;
        } else {
          fotoUrlFinal = foto_url; // '' ou null: remover foto
        }
        fotoAlterada = true;
      }
    }

    const updateData = {};
    if (nome !== undefined) updateData.nome = nome;
    if (telefone !== undefined) updateData.telefone = telefone;
    if (cep !== undefined) updateData.cep = cep;
    if (endereco !== undefined) updateData.endereco = endereco;
    if (bairro !== undefined) updateData.bairro = bairro;
    if (cidade !== undefined) updateData.cidade = cidade;
    if (fotoAlterada) updateData.foto_url = fotoUrlFinal;
    if (permissoes !== undefined) updateData.permissoes = permissoes;
    if (status !== undefined) updateData.status = status;
    if (tipo !== undefined) updateData.tipo = tipo;

    // Guarda de último administrador (concorrência-safe via RPC). Super-admin é
    // break-glass e segue o update direto, sem a guarda. Admin comum passa pela
    // RPC que serializa mudanças de autoridade do tenant e nega deixar a empresa
    // sem administrador válido (409).
    if (isSuperAdmin) {
      // updateData vazio = só round-trip idêntico (grandfather): nada a
      // gravar; update vazio no PostgREST é erro, não no-op.
      if (Object.keys(updateData).length > 0) {
        const { error } = await supabase
          .from('usuarios')
          .update(updateData)
          .eq('id', id);
        if (error) throw error;
      }
    } else {
      const { error } = await supabase.rpc('atualizar_usuario_guardando_ultimo_admin', {
        p_usuario_id: id,
        p_empresa_id: req.empresa_id,
        p_updates: updateData,
      });
      if (error) {
        const msg = String(error.message || '').toLowerCase();
        if (msg.includes('ultimo_admin')) {
          const comp = await compensarFotoPublicada(fotoPublicada, null);
          return responderFalhaCadastro(res, 409,
            'Não é possível remover as permissões do último administrador da empresa. Delegue a administração a outro usuário antes de continuar.',
            comp);
        }
        if (msg.includes('usuario_nao_encontrado')) {
          const comp = await compensarFotoPublicada(fotoPublicada, null);
          return responderFalhaCadastro(res, 404, 'Usuário não encontrado.', comp);
        }
        throw error;
      }
    }
    escritaConcluida = true;

    const statusDesabilita = status !== undefined && String(status || '').toLowerCase() !== 'ativo';
    const tipoMudou = tipo !== undefined && (!usuarioAtual || String(tipo) !== String(usuarioAtual.tipo));
    const permissoesMudaram = permissoes !== undefined;
    if (statusDesabilita || tipoMudou || permissoesMudaram) {
      const motivo = statusDesabilita ? 'usuario_desabilitado' : (tipoMudou ? 'role_alterada' : 'permissoes_alteradas');
      await revogarSessoesDoUsuarioSeSec1(id, motivo);
    }

    console.log(`[adminController:updateUsuario] Usuário ${id} atualizado com sucesso.`);
    res.status(200).json({ message: 'Usuário atualizado com sucesso.' });
  } catch (error) {
    // Foto nova publicada mas update recusado/falho: não deixa objeto
    // órfão no Storage (o foto_url antigo segue valendo). Se a remoção
    // compensatória falhar ({ error } ou exceção), informa
    // compensacao_incompleta com o identificador do órfão — inclusive
    // no catch específico de revogação (M5), sem mascarar o erro
    // original. Escrita já concluída: foto nova é a vigente, não remove.
    const comp = escritaConcluida
      ? null
      : await compensarFotoPublicada(fotoPublicada, null);
    if (error && typeof error.httpStatus === 'number') {
      console.error('[adminController:updateUsuario] erro de revogação:', error?.message || error);
      const campos = camposCompensacaoIncompleta(comp, { incluirIds: true });
      if (campos.compensacao_incompleta) {
        const publico = typeof error.toPublic === 'function' ? error.toPublic() : {};
        campos.message = mensagemComCompensacao(
          publico.message || 'Erro ao revogar sessoes do usuario.', comp);
      }
      return responderErroRevogacao(res, error, campos);
    }
    console.error('[adminController:updateUsuario] Erro detalhado ao atualizar admin:', error);
    return responderFalhaCadastro(res, 500, 'Erro ao atualizar administrador.', comp);
  }
};

// ─── Listar Motoristas em Viagem ──────────────────────────────────────────────
exports.getEmViagem = async (req, res) => {
  console.log('[adminController:getEmViagem] Listando motoristas em viagem ativa...');
  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    const empresaAlvo = isSuperAdmin
      ? (req.query.empresa_id || null)
      : req.empresa_id;

    let idsPermitidos = null;
    if (empresaAlvo) {
      const { data: uids, error: uidsError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('empresa_id', empresaAlvo)
        .eq('tipo', 'motorista');
      if (uidsError) throw uidsError;
      const idsPlataforma = isSuperAdmin
        ? new Set()
        : await idsUsuariosPlataforma(supabase, uids || []);
      idsPermitidos = (uids || []).map(u => u.id).filter((uid) => !idsPlataforma.has(uid));
    }

    // Inclui foto/empresa/tipo: o Dashboard monta os cards/lista só com
    // esta rota (antes baixava também /admin/motoristas inteiro para
    // enriquecer). A projeção PII (projetarMotorista) continua decidindo
    // o que sai por perfil — foto/empresa nome+tipo já estão na whitelist.
    let query = supabase
      .from('fretes')
      .select(`motorista_id, motoristas(${MOTORISTA_COLUNAS}, usuarios(nome, email, status, empresa_id, foto_url, is_super_admin, permission_template_id), empresas!left(nome, tipo))`)
      .in('status', ['ativo', 'pendente']);

    if (idsPermitidos !== null) {
      query = query.in('motorista_id', idsPermitidos.length ? idsPermitidos : ['']);
    }

    const { data, error } = await query;

    if (error) throw error;

    const uniqueMotoristas = [];
    const seenUids = new Set();
    
    data.forEach(item => {
      if (item.motoristas && !seenUids.has(item.motorista_id)) {
        seenUids.add(item.motorista_id);
        uniqueMotoristas.push(item.motoristas);
      }
    });

    const visiveis = await filtrarMotoristasPlataforma(req, uniqueMotoristas);
    const camadas = await camadasPii(req);
    res.status(200).json(visiveis.map((m) => projetarMotorista({
      ...m,
      empresa_tipo: Array.isArray(m.empresas)
        ? m.empresas[0]?.tipo || null
        : m.empresas?.tipo || null,
    }, {
      completo: camadas.completoMotoristas, financeiro: camadas.financeiro,
    })));
  } catch (error) {
    console.error('[adminController:getEmViagem] Erro detalhado:', error);
    res.status(500).json({ message: 'Erro ao listar motoristas em viagem.' });
  }
};

// ─── Exclusão de Administrador ────────────────────────────────────────────────
exports.deleteUsuario = async (req, res) => {
  const { id } = req.params;
  console.log(`[adminController:deleteUsuario] Solicitando exclusão do administrador ${id}...`);

  if (id === req.user.uid) {
    console.warn(`[adminController:deleteUsuario] Tentativa de auto-exclusão por ${id}. Negado.`);
    return res.status(400).json({ message: 'Você não pode excluir sua própria conta.' });
  }

  try {
    // Validar ownership (super-admin pula) — ANTES de qualquer delete
    const isSuperAdmin = req.user.is_super_admin === true;
    const escopo = await escopoSeniorSuporte(req);
    if (escopo.senior) {
      return res.status(403).json({ message: 'Analista Sênior desativa Júnior/Pleno pelo status; exclusão é do super-admin.' });
    }
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .single();

      if (pertenceError || !pertence || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(404).json({ message: 'Usuário não encontrado.' });
      }
      // Frente I: guarda de escopo antes de qualquer exclusão.
      if (await usuarioForaDoEscopo(req, id)) {
        return res.status(403).json({ message: 'Acesso negado: usuário fora do seu escopo de unidade.' });
      }
    }

    // 1. Verificar se o usuário possui registro na tabela motoristas
    const { data: motorista } = await supabase
      .from('motoristas')
      .select('id')
      .eq('id', id)
      .single();

    if (motorista) {
      console.log(`[adminController:deleteUsuario] Usuário ${id} possui registro em motoristas. Removendo dados vinculados...`);

      const { error: despesasError } = await supabase.from('despesas').delete().eq('motorista_id', id);
      if (despesasError) throw despesasError;

      const { error: abastecimentosError } = await supabase.from('abastecimentos').delete().eq('motorista_id', id);
      if (abastecimentosError) throw abastecimentosError;

      const { error: valesError } = await supabase.from('vales').delete().eq('motorista_id', id);
      if (valesError) throw valesError;

      const { error: fretesError } = await supabase.from('fretes').delete().eq('motorista_id', id);
      if (fretesError) throw fretesError;

      const { error: motError } = await supabase
        .from('motoristas')
        .delete()
        .eq('id', id);
      if (motError) throw motError;
    }

    // 2. Remover da tabela usuarios — com guarda de último administrador.
    // Super-admin (break-glass) exclui direto; admin comum passa pela RPC que
    // serializa a autoridade do tenant e nega excluir o último admin válido (409).
    console.log(`[adminController:deleteUsuario] Removendo ${id} da tabela usuarios...`);
    if (isSuperAdmin) {
      const { error: dbError } = await supabase
        .from('usuarios')
        .delete()
        .eq('id', id);
      if (dbError) throw dbError;
    } else {
      const { error: dbError } = await supabase.rpc('excluir_usuario_guardando_ultimo_admin', {
        p_usuario_id: id,
        p_empresa_id: req.empresa_id,
      });
      if (dbError) {
        const msg = String(dbError.message || '').toLowerCase();
        if (msg.includes('ultimo_admin')) {
          return res.status(409).json({
            message: 'Não é possível excluir o último administrador da empresa. Delegue a administração a outro usuário antes de continuar.',
          });
        }
        if (msg.includes('usuario_nao_encontrado')) {
          return res.status(404).json({ message: 'Usuário não encontrado.' });
        }
        throw dbError;
      }
    }

    // 3. Remover do Supabase Auth
    console.log(`[adminController:deleteUsuario] Removendo ${id} do Supabase Auth...`);
    let comp = null;
    try {
      const { error: authError } = await supabase.auth.admin.deleteUser(id);
      if (authError) throw authError;
    } catch (authErr) {
      console.error('[adminController:deleteUsuario] registros removidos do banco, mas exclusão no Auth falhou id=' + id + ':',
        authErr?.message || authErr, '— preservar para recuperação');
      comp = { completa: false, falhas: [{ etapa: 'auth', id }] };
    }

    console.log(`[adminController:deleteUsuario] Administrador ${id} deletado.`);
    res.status(200).json({
      message: mensagemComCompensacao('Administrador excluído com sucesso.', comp),
      ...camposCompensacaoIncompleta(comp, { incluirIds: true }),
    });
  } catch (error) {
    console.error('[adminController:deleteUsuario] Erro ao excluir administrador:', error);
    res.status(500).json({ message: 'Erro ao excluir administrador.' });
  }
};

// ─── Exclusão de Motorista (Com Cascata Programática) ─────────────────────────
exports.deleteMotorista = async (req, res) => {
  const { id } = req.params;
  console.log(`[adminController:deleteMotorista] Solicitando exclusão do motorista ${id}...`);

  try {
    // Validar ownership (super-admin pula) — ANTES de qualquer delete
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      const { data: pertence, error: pertenceError } = await supabase
        .from('usuarios')
        .select('id, empresa_id, is_super_admin, permission_template_id')
        .eq('id', id)
        .eq('empresa_id', req.empresa_id)
        .eq('tipo', 'motorista')
        .single();

      if (pertenceError || !pertence || await alvoPlataformaParaCliente(req, pertence)) {
        return res.status(403).json({ message: 'Acesso negado: motorista não pertence a esta empresa.' });
      }
    }

    // 1. Verificar se há fretes ativos (não pode excluir motorista em viagem ativa)
    const { data: fretesAtivos, error: fretesError } = await supabase
      .from('fretes')
      .select('id')
      .eq('motorista_id', id)
      .in('status', ['pendente', 'ativo', 'em_andamento']);

    if (fretesError) throw fretesError;

    if (fretesAtivos && fretesAtivos.length > 0) {
      console.warn(`[adminController:deleteMotorista] Impedindo exclusão do motorista ${id} - Viagem ativa em curso.`);
      return res.status(400).json({
        message: `Não é possível excluir este motorista. Ele possui ${fretesAtivos.length} viagem(ns) ativa(s). Finalize ou cancele as viagens antes de excluir.`
      });
    }

    // 2. Excluir dados vinculados para resolver Foreign Key Constraints
    console.log(`[adminController:deleteMotorista] Excluindo registros vinculados (despesas, abastecimentos, vales, fretes)...`);

    const { error: despesasError } = await supabase.from('despesas').delete().eq('motorista_id', id);
    if (despesasError) {
      console.error('[adminController:deleteMotorista] Falha ao deletar despesas:', despesasError);
      throw despesasError;
    }

    const { error: abastecimentosError } = await supabase.from('abastecimentos').delete().eq('motorista_id', id);
    if (abastecimentosError) {
      console.error('[adminController:deleteMotorista] Falha ao deletar abastecimentos:', abastecimentosError);
      throw abastecimentosError;
    }

    const { error: valesError } = await supabase.from('vales').delete().eq('motorista_id', id);
    if (valesError) {
      console.error('[adminController:deleteMotorista] Falha ao deletar vales:', valesError);
      throw valesError;
    }

    const { error: fretesErrorDel } = await supabase.from('fretes').delete().eq('motorista_id', id);
    if (fretesErrorDel) {
      console.error('[adminController:deleteMotorista] Falha ao deletar fretes:', fretesErrorDel);
      throw fretesErrorDel;
    }

    // 3. Remover da tabela motoristas
    console.log(`[adminController:deleteMotorista] Removendo motorista ${id} da tabela motoristas...`);
    const { error: motError } = await supabase
      .from('motoristas')
      .delete()
      .eq('id', id);

    if (motError) throw motError;

    // 4. Remover da tabela usuarios
    console.log(`[adminController:deleteMotorista] Removendo motorista ${id} da tabela usuarios...`);
    const { error: userError } = await supabase
      .from('usuarios')
      .delete()
      .eq('id', id);

    if (userError) throw userError;

    // 5. Remover do Supabase Auth
    console.log(`[adminController:deleteMotorista] Removendo motorista ${id} do Supabase Auth...`);
    let comp = null;
    try {
      const { error: authError } = await supabase.auth.admin.deleteUser(id);
      if (authError) throw authError;
    } catch (authErr) {
      console.error('[adminController:deleteMotorista] registros removidos do banco, mas exclusão no Auth falhou id=' + id + ':',
        authErr?.message || authErr, '— preservar para recuperação');
      comp = { completa: false, falhas: [{ etapa: 'auth', id }] };
    }

    console.log(`[adminController:deleteMotorista] Motorista ${id} deletado em definitivo do sistema.`);
    res.status(200).json({
      message: mensagemComCompensacao('Motorista excluído com sucesso.', comp),
      ...camposCompensacaoIncompleta(comp, { incluirIds: true }),
    });
  } catch (error) {
    console.error('[adminController:deleteMotorista] Erro detalhado ao excluir motorista:', error);
    res.status(500).json({ message: 'Erro ao excluir motorista.' });
  }
};
