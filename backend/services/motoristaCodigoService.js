const { normalizarCodigoConvite } = require('../utils/codigoConvite');
const { senhaValida, MENSAGEM_SENHA } = require('../utils/senha');
const { cpfValido } = require('../utils/documento');
const { enviarCodigoValidacaoMotorista } = require('./motoristaCadastroEmailService');

// Entrada do motorista vinculado pelo código da empresa.
//
// Modelo: a empresa cadastra o motorista antes (painel → Motoristas), o que
// cria a conta com senha temporária (senha_temporaria=true) já vinculada.
// O operador envia o código da empresa (Configurações → código de convite,
// leitura/regeneração só com company.settings.manage). O motorista informa
// código + e-mail do cadastro + CPF e define a própria senha: o vínculo é
// reivindicado sem criar duplicidade.
//
// Segurança:
// - O código sozinho NÃO dá acesso: exige e-mail + CPF do cadastro prévio.
// - Conta já ativada (senha_temporaria=false) nunca é tomada por este fluxo;
//   o motorista entra pelo login normal ou recupera a senha.
// - Empresa suspensa/cancelada/arquivada não aceita reivindicação.
// - Rate-limit estrito nas rotas (anti força bruta/enumeração do código).
// - Repetir a reivindicação não duplica nada: cai no "já ativado".

const STATUS_EMPRESA_SEM_VINCULO = new Set(['expirado', 'bloqueado', 'suspenso', 'cancelado', 'cancelada']);

function erro(status, message) {
  return { ok: false, status, message };
}

async function buscarEmpresaPorCodigo(supabase, codigo) {
  const alvo = normalizarCodigoConvite(codigo);
  if (!alvo) return null;
  const { data, error } = await supabase
    .from('empresas')
    // `*` deploy-safe: arquivada_em só vem se a coluna existir.
    .select('*')
    .not('codigo_convite', 'is', null);
  if (error) throw error;
  return (data || []).find((e) => normalizarCodigoConvite(e.codigo_convite) === alvo) || null;
}

function empresaAceitaVinculo(empresa) {
  return empresa && !STATUS_EMPRESA_SEM_VINCULO.has(empresa.status) && empresa.arquivada_em == null;
}

// Passo 1: validar o código e identificar a empresa para o motorista
// confirmar antes de concluir. Só devolve o nome — nenhum dado sensível.
async function validarCodigoEmpresa(supabase, codigo) {
  const empresa = await buscarEmpresaPorCodigo(supabase, codigo);
  if (!empresa) {
    return erro(400, 'Código de empresa inválido. Confira o código recebido e tente novamente.');
  }
  if (!empresaAceitaVinculo(empresa)) {
    return erro(400, 'Esta empresa está com o plano inativo. Contate a empresa ou o suporte.');
  }
  return { ok: true, empresa_nome: empresa.nome };
}

// Passo 2: reivindicar o cadastro prévio e definir a senha do motorista.
async function reivindicarMotorista(supabase, { codigo_convite, email, cpf, senha }, notificacaoService) {
  const emailNorm = String(email || '').trim().toLowerCase();
  const cpfDigitos = String(cpf || '').replace(/\D+/g, '');
  if (!cpfValido(cpfDigitos)) {
    return erro(400, 'Informe um CPF válido.');
  }
  if (!senha || !senhaValida(senha)) {
    return erro(400, MENSAGEM_SENHA);
  }

  const empresa = await buscarEmpresaPorCodigo(supabase, codigo_convite);
  if (!empresa) {
    return erro(400, 'Código de empresa inválido. Confira o código recebido e tente novamente.');
  }
  if (!empresaAceitaVinculo(empresa)) {
    return erro(400, 'Esta empresa está com o plano inativo. Contate a empresa ou o suporte.');
  }

  // Cadastro prévio feito pela empresa: usuário motorista desta empresa
  // com o e-mail informado (caixa não importa).
  const emailLike = emailNorm.replace(/[%_\\]/g, '\\$&');
  const { data: usuarios, error: usuariosError } = await supabase
    .from('usuarios')
    .select('id, nome, email, tipo, status, empresa_id, senha_temporaria')
    .eq('empresa_id', empresa.id)
    .eq('tipo', 'motorista')
    .ilike('email', emailLike);
  if (usuariosError) throw usuariosError;

  const usuario = (usuarios || []).find(
    (u) => String(u.email || '').trim().toLowerCase() === emailNorm
  );
  if (!usuario) {
    return erro(404, 'Não encontramos um cadastro de motorista com este e-mail nesta empresa. Confira o e-mail que a empresa cadastrou ou peça para ela cadastrar você antes.');
  }
  if (usuario.status !== 'ativo') {
    return erro(403, 'Seu cadastro está inativo nesta empresa. Contate a empresa.');
  }
  if (usuario.senha_temporaria !== true) {
    return erro(409, 'Este cadastro já foi ativado. Faça login com seu e-mail e senha ou use "Esqueci minha senha".');
  }

  const { data: motorista, error: motoristaError } = await supabase
    .from('motoristas')
    .select('id, empresa_id, cpf, status_cadastro, unidade_operacional_id')
    .eq('id', usuario.id)
    .maybeSingle();
  if (motoristaError) throw motoristaError;
  if (!motorista || motorista.empresa_id !== empresa.id) {
    return erro(404, 'Não encontramos um cadastro de motorista com este e-mail nesta empresa. Confira o e-mail que a empresa cadastrou ou peça para ela cadastrar você antes.');
  }

  const cpfCadastrado = String(motorista.cpf || '').replace(/\D+/g, '');
  if (cpfCadastrado && cpfCadastrado !== cpfDigitos) {
    return erro(400, 'Os dados não conferem com o cadastro feito pela empresa. Confira e-mail e CPF.');
  }

  // Validação de e-mail é obrigatória antes de liberar: cadastro prévio +
  // código + CPF não bastam se a caixa não foi confirmada pelo código de
  // 6 números enviado no cadastro (individual ou lote). Cadastros antigos já
  // confirmados no Auth seguem passando; sem confirmação, reenvia um código
  // novo no e-mail próprio (sem link do template Supabase) e não ativa.
  if (typeof supabase.auth?.admin?.getUserById === 'function') {
    const { data: authUser, error: getError } = await supabase.auth.admin.getUserById(usuario.id);
    if (getError) {
      console.error('[motoristaCodigo] Falha ao conferir e-mail:', getError.message);
      return erro(503, 'Não foi possível conferir a validação do seu e-mail agora. Tente novamente em instantes.');
    }
    const confirmadoEm = authUser?.user?.email_confirmed_at || authUser?.user?.confirmed_at;
    if (!confirmadoEm) {
      const reenvio = await enviarCodigoValidacaoMotorista(supabase, emailNorm).catch(() => ({ enviado: false }));
      return {
        ok: false,
        status: 403,
        codigo: 'email_nao_confirmado',
        message: reenvio.enviado
          ? 'Valide seu e-mail antes de ativar o acesso. Enviamos um código de 6 números para o e-mail cadastrado; informe o código no app e tente novamente.'
          : 'Valide seu e-mail antes de ativar o acesso com o código de 6 números do e-mail de cadastro. Se não encontrar, peça à empresa para reenviar as instruções.',
      };
    }
  }

  // Define a senha do motorista. O e-mail NÃO é auto-confirmado aqui:
  // ele já foi validado pelo código acima.
  const { error: authError } = await supabase.auth.admin.updateUserById(usuario.id, {
    password: senha,
  });
  if (authError) {
    console.error('[motoristaCodigo] Falha ao definir senha:', authError.message);
    return erro(500, 'Não foi possível concluir o vínculo. Tente novamente.');
  }

  const { error: usuarioError } = await supabase
    .from('usuarios')
    .update({ senha_temporaria: false, status: 'ativo' })
    .eq('id', usuario.id);
  if (usuarioError) {
    console.error('[motoristaCodigo] Falha ao ativar usuário:', usuarioError.message);
    return erro(500, 'Não foi possível concluir o vínculo. Tente novamente.');
  }

  const patchMotorista = { status_cadastro: 'aprovado' };
  if (!cpfCadastrado) patchMotorista.cpf = cpfDigitos;
  const { error: patchError } = await supabase
    .from('motoristas')
    .update(patchMotorista)
    .eq('id', usuario.id);
  if (patchError) {
    // CPF já usado por outro cadastro: não derruba o vínculo já ativado,
    // mas registra para reconciliação (a senha já foi definida).
    console.error('[motoristaCodigo] Falha ao atualizar motorista:', patchError.message);
    if (patchError.code === '23505') {
      return erro(409, 'Este CPF já está cadastrado em outra conta. Contate a empresa ou o suporte.');
    }
  }

  if (notificacaoService) {
    notificacaoService.criarParaUsuario(usuario.id, {
      empresa_id: empresa.id,
      tipo: 'conta_vinculada',
      titulo: 'Conta vinculada',
      mensagem: `Sua conta foi vinculada à empresa ${empresa.nome}.`,
      entidade_tipo: 'usuario',
      entidade_id: usuario.id,
      dedupe_key: `reivindicacao:${usuario.id}`,
    }).catch(() => {});
    notificacaoService.criarParaEmpresa(empresa.id, {
      tipo: 'conta_vinculada',
      titulo: 'Motorista ativou o acesso',
      mensagem: `${usuario.nome} ativou o acesso pelo código da empresa.`,
      entidade_tipo: 'usuario',
      entidade_id: usuario.id,
      dedupe_key: `reivindicacao_admin:${usuario.id}`,
    }, { permissao: 'drivers.view', excluir_usuario_id: usuario.id, unidade_operacional_id: motorista.unidade_operacional_id || null }).catch(() => {});
  }

  return { ok: true, empresa_nome: empresa.nome, nome: usuario.nome };
}

module.exports = { validarCodigoEmpresa, reivindicarMotorista, buscarEmpresaPorCodigo };
