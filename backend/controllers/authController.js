const supabase = require('../config/supabase');
const { senhaValida } = require('../utils/senha');
const { createClient } = require('@supabase/supabase-js');
const jwt = require('jsonwebtoken');
const { criarEmpresaCompleta } = require('../services/empresaService');
const notificacaoService = require('../services/notificacaoService');
const planoLimiteService = require('../services/planoLimiteService');
const termsAuthorityService = require('../services/termsAuthorityService');
const { iniciarTrialV2PorAceiteTermos, usuarioPodeIniciarTrial } = require('../services/trialV2Service');
const { gerarSenhaTemporaria } = require('../utils/senhaTemporaria');
const { getAuthRuntime } = require('../services/auth/authRuntime');
const { revogarSessoesDoUsuarioSeSec1, revogarOutrasSessoesDoUsuarioSeSec1, responderErroRevogacao } = require('../services/auth/sessionRevocationEvents');
const { montarServerTime } = require('../services/serverTimeService');
const { cpfValido } = require('../utils/documento');
const motoristaCodigoService = require('../services/motoristaCodigoService');
const confirmacaoOtpService = require('../services/confirmacaoOtpService');
const { buscarMotoristaPreCadastro, enviarCodigoValidacaoMotorista } = require('../services/motoristaCadastroEmailService');
const { resolverTipoRemuneracao } = require('../utils/comissao');
const { tipoContaDoMotorista, cadastroMotoristaBloqueadoNaWeb } = require('../utils/tipoConta');
const { registrarEventoAuth } = require('../services/authMonitorService');
const { sanitizarPerfil } = require('../utils/perfilContato');
const avatarStorage = require('../services/avatarStorage');
const shipperOnboarding = require('../services/shipperPortal/shipperOnboardingService');
const {
  compensarIdentidade, camposCompensacaoIncompleta, mensagemComCompensacao,
  registrarEmailDuplicadoParaReconciliacao,
} = require('../services/compensacaoCadastro');

// Falha de cadastro público após compensação: informa
// compensacao_incompleta sem expor identificadores ao chamador não
// autenticado (ids ficam no log de compensacaoCadastro p/ recuperação).
function corpoFalhaCadastro(message, compensacao, extras = {}) {
  return {
    ...extras,
    message: mensagemComCompensacao(message, compensacao),
    ...camposCompensacaoIncompleta(compensacao),
  };
}

// Erro vindo do empresaService (M3): a flag compensacao_incompleta não
// pode desaparecer no controller — vai na resposta pública (sem ids) e
// os ids de recuperação vão só para o log do servidor. A mensagem do
// service já traz o aviso de reversão incompleta; não duplicar.
function corpoErroEmpresaService(message, resultadoEmpresa, contexto) {
  if (!resultadoEmpresa || !resultadoEmpresa.compensacao_incompleta) {
    return { message };
  }
  console.error(
    `[${contexto}] compensação do empresaService incompleta; `
    + `recuperação=${JSON.stringify(resultadoEmpresa.recuperacao || [])} `
    + '— preservar para reconciliação');
  return { message, compensacao_incompleta: true };
}

// Monitoramento de autenticação (Saúde da Operação): best-effort, nunca
// atrasa nem derruba login/cadastro e nunca muda a resposta ao cliente.
function monitorarAuth(entrada) {
  try { registrarEventoAuth({ ...entrada, supabase }).catch(() => {}); } catch (_) { /* fail-open */ }
}

// Tipo de remuneração do motorista p/ o app decidir o que mostrar
// (autonomo | vinculado_comissao | vinculado_salario); null p/ não-motorista.
async function tipoRemuneracaoDoMotorista(userData, motoristaRow) {
  if (!userData || userData.tipo !== 'motorista') return null;
  let mot = motoristaRow || null;
  if (!mot) {
    try {
      let { data, error } = await supabase.from('motoristas')
        .select('percentual_comissao, paga_comissao').eq('id', userData.id).maybeSingle();
      if (error && /paga_comissao/.test(error.message || '')) {
        ({ data } = await supabase.from('motoristas')
          .select('percentual_comissao').eq('id', userData.id).maybeSingle());
      }
      mot = data || null;
    } catch (_) { mot = null; }
  }
  return resolverTipoRemuneracao({
    empresaTipo: userData.empresas?.tipo ?? null,
    pagaComissao: mot?.paga_comissao,
    percentualComissao: mot?.percentual_comissao,
  });
}

const REFRESH_COOKIE = 'refresh_token';
const CLIENT_TYPES = new Set(['web', 'android', 'ios', 'api']);

function noStoreAuth(res) {
  if (typeof res.set === 'function') {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
  } else if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
}

function clientTypeAuth(req) {
  const raw = req.body && req.body.client_type;
  const tipo = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return CLIENT_TYPES.has(tipo) ? tipo : 'web';
}

// Motorista (tipo='motorista', vinculado ou autônomo) NÃO acessa a
// plataforma/painel web — a entrada dele é só pelo app. O login do painel
// se identifica por client_type='web' (explícito) ou pela Origin do painel
// (bundle antigo em cache, que não enviava client_type). App atual envia
// android/ios e APK legado não envia client_type nem Origin de navegador:
// nenhum dos dois é barrado aqui. A UI já barrava no ProtectedRoute; esta
// trava impede a própria sessão web de motorista ser emitida.
function ehLoginDoPainelWeb(req) {
  const raw = req.body && req.body.client_type;
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'web') return true;
  const origin = req.headers && req.headers.origin;
  if (typeof origin === 'string' && origin) {
    try {
      const host = new URL(origin).hostname.toLowerCase();
      return host === 'matopibalog.com.br' || host.endsWith('.matopibalog.com.br')
        || host === 'localhost' || host === '127.0.0.1';
    } catch { return false; }
  }
  return false;
}

function setRefreshCookie(res, delivery, cfg = {}) {
  res.cookie(REFRESH_COOKIE, delivery.reveal(), {
    httpOnly: true,
    secure: true,
    sameSite: cfg.refreshCookieSameSite || 'none',
    path: '/auth',
    expires: new Date(delivery.expiresAt),
  });
}

// Client ISOLADO só para autenticação (signInWithPassword no login). Mantido
// separado do client admin (config/supabase.js) de propósito: assim a sessão do
// usuário criada no login fica neste client e NUNCA contamina o client admin
// usado por DB/Storage — evitando que uploads (foto/comprovantes) sejam rebaixados
// de service_role para 'authenticated' e batam em RLS. Não usar para DB/Storage.
const supabaseAuth = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// Client ANÔNIMO (anon/public key) — usado só para disparar e-mails transacionais
// do Auth que NÃO exigem service_role, como o reenvio do e-mail de confirmação de
// cadastro (resend type:'signup'). Fica null quando SUPABASE_ANON_KEY não está
// configurada; nesse caso o envio é silenciosamente pulado (não-fatal).
const supabaseAnon = process.env.SUPABASE_ANON_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

// URL de destino do link de confirmação após o clique. Precisa bater com a
// Redirect URL cadastrada no Supabase e com FRONTEND_URL no Railway.
function urlConfirmacao() {
  return `${process.env.FRONTEND_URL || 'https://matopibalog.com.br'}/confirmado`;
}

// Envia (ou reenvia) o e-mail de confirmação de cadastro. NÃO-FATAL: qualquer
// falha é apenas logada — o cadastro segue e o usuário pode pedir o reenvio
// depois. Usa o client anônimo (resend signup não precisa de service_role).
async function enviarConfirmacaoEmail(email) {
  if (!supabaseAnon || !email) return;
  try {
    // NÃO usar signInWithOtp aqui: confirmar pelo magic-link/OTP de login
    // limpa a senha de usuário ainda não confirmado (proteção anti
    // pré-takeover do Supabase Auth) e a senha definida no cadastro deixa
    // de autenticar. A confirmação de cadastro é o resend type:'signup',
    // que confirma o e-mail preservando a senha.
    const { error } = await supabaseAnon.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: urlConfirmacao() },
    });
    if (error) console.error('[auth] Falha ao enviar código de confirmação (não-fatal):', error.message);
  } catch (e) {
    console.error('[auth] Exceção ao enviar código de confirmação (não-fatal):', e.message || e);
  }
}

// Normaliza um código de convite para comparação tolerante: maiúsculas, sem
// espaços e sem traços/separadores. O backend é a defesa principal — aceita o
// código com ou sem traço, em qualquer caixa, com espaços acidentais.
// Ex.: 'mato-a1b2c3', ' MATO A1B2C3 ', 'MATOA1B2C3' → 'MATOA1B2C3'.
function normalizarCodigoConvite(valor) {
  return String(valor || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function apenasDigitos(valor) {
  return String(valor || '').replace(/\D+/g, '');
}

// Admin recém-criado PRECISA do template 'administrador' atribuído: desde a
// Frente B, interno sem template é default-deny no resolver (não há mais
// dual-read por tipo='admin'). Sem esta atribuição, o dono do tenant limpo
// entra e recebe 403 em tudo (usuários, motoristas, fretes, contratação) —
// defeito provado no E2E de tenant limpo em produção (2026-12-17). Retorna
// true só com a atribuição confirmada; quem chama faz rollback se false,
// porque admin travado é pior que cadastro recusado com erro claro.
async function atribuirTemplateAdministrador(usuarioId, empresaId) {
  try {
    const { assignTemplateByTipo } = require('../services/permissions/permissionProvisioning');
    const r = await assignTemplateByTipo(supabase, usuarioId, empresaId, 'admin');
    return r?.ok === true;
  } catch (e) {
    console.error('[auth] atribuir template administrador falhou:', e?.message || e);
    return false;
  }
}

// Cria, de forma NÃO-FATAL, um administrador vinculado à empresa autônoma recém
// criada. Retorna um objeto de status para o app orientar o usuário:
//   { criado: true,  email, senha_temporaria }  → exibir a senha UMA vez
//   { criado: false, motivo }                   → conta criada, admin não; usar painel
// Nunca lança: qualquer falha vira { criado:false } para não derrubar o cadastro
// do autônomo (que já está concluído neste ponto). empresa_id vem SEMPRE do
// backend (empresa do autônomo), nunca do body.
async function criarAdministradorAutonomo({ empresa_id, administrador, emailAutonomo }) {
  const nomeAdmin = String(administrador?.nome || '').trim();
  const emailAdmin = String(administrador?.email || '').trim().toLowerCase();
  if (!nomeAdmin || !emailAdmin) {
    return { criado: false, motivo: 'Dados do administrador incompletos.' };
  }
  // O admin precisa ser uma pessoa diferente do autônomo (mesmo e-mail colidiria
  // no Auth e confundiria os acessos app x painel).
  if (emailAdmin === String(emailAutonomo || '').trim().toLowerCase()) {
    return { criado: false, motivo: 'O e-mail do administrador deve ser diferente do seu.' };
  }

  let adminUid = null;
  try {
    const senhaTemporaria = gerarSenhaTemporaria();
    const { data: adminAuth, error: adminAuthError } = await supabase.auth.admin.createUser({
      email: emailAdmin,
      password: senhaTemporaria,
      email_confirm: true,
    });
    if (adminAuthError || !adminAuth?.user) {
      const msg = (adminAuthError?.message || '').toLowerCase();
      if (adminAuthError?.status === 422 || msg.includes('already') || msg.includes('registered')) {
        return { criado: false, motivo: 'Este e-mail de administrador já está cadastrado. Adicione o administrador pelo painel.' };
      }
      return { criado: false, motivo: 'Não foi possível criar o administrador. Adicione pelo painel.' };
    }
    adminUid = adminAuth.user.id;

    const { error: adminUserError } = await supabase.from('usuarios').insert({
      id: adminUid,
      nome: nomeAdmin,
      email: emailAdmin,
      tipo: 'admin',
      status: 'ativo',
      empresa_id, // derivado do backend (empresa do autônomo), nunca do body
      // Nasce com senha provisória → login força troca no 1º acesso.
      senha_temporaria: true,
      permissoes: { dashboard: true, motoristas: true, relatorios: true, usuarios: false, configuracoes: false },
    });
    if (adminUserError) {
      // Rollback do Auth para não deixar admin órfão (sem linha em usuarios).
      const comp = await compensarIdentidade(supabase, {
        contexto: 'criarAdministradorAutonomo', uid: adminUid,
      });
      return {
        criado: false,
        motivo: mensagemComCompensacao(
          'Não foi possível vincular o administrador. Adicione pelo painel.', comp),
        ...camposCompensacaoIncompleta(comp),
      };
    }

    // Sem template o admin nasce default-deny (403 em tudo): desfaz e orienta
    // adicionar pelo painel, em vez de entregar um acesso travado.
    if (!await atribuirTemplateAdministrador(adminUid, empresa_id)) {
      const comp = await compensarIdentidade(supabase, {
        contexto: 'criarAdministradorAutonomo', uid: adminUid, tabelas: ['usuarios'],
      });
      return {
        criado: false,
        motivo: mensagemComCompensacao(
          'Não foi possível liberar as permissões do administrador. Adicione pelo painel.', comp),
        ...camposCompensacaoIncompleta(comp),
      };
    }

    return { criado: true, email: emailAdmin, senha_temporaria: senhaTemporaria };
  } catch (e) {
    console.error('[register] criarAdministradorAutonomo falhou (não-fatal):', e.message);
    const comp = adminUid
      ? await compensarIdentidade(supabase, {
        contexto: 'criarAdministradorAutonomo', uid: adminUid, tabelas: ['usuarios'],
      })
      : null;
    return {
      criado: false,
      motivo: mensagemComCompensacao(
        'Não foi possível criar o administrador. Adicione pelo painel.', comp),
      ...camposCompensacaoIncompleta(comp),
    };
  }
}

// Rollback da empresa autônoma recém-criada quando o cadastro falha DEPOIS da
// criação (Auth/usuarios/motoristas): sem isto sobrava empresa órfã — sem
// usuário, ocupando documento/código e poluindo billing-health. Best-effort
// com log: falha do delete não mascara o erro original do cadastro.
async function rollbackEmpresaAutonoma(empresaId) {
  if (!empresaId) return { completa: true, falhas: [] };
  return compensarIdentidade(supabase, {
    contexto: 'register-empresa-autonoma', apagarAuth: false, empresaId,
    empresaCriadaNestaRequisicao: true,
  });
}

// Status de empresa que NÃO aceitam novo motorista por convite. 'suspenso'
// (inadimplência) faltava: motorista entrava numa conta suspensa e só
// descobria no gate de escrita. Trial/ativo seguem aceitando normalmente.
const STATUS_EMPRESA_SEM_CONVITE = new Set(['expirado', 'bloqueado', 'suspenso', 'cancelado', 'cancelada']);

exports.register = async (req, res) => {
  // Cadastro de motorista é só pelo app (autônomo puro, autônomo com
  // administrador e vinculado por código da empresa) — nunca pela
  // plataforma web, cujo cadastro público é só de empresa
  // (/auth/register-empresa). Cliente web explícito é recusado aqui.
  if (cadastroMotoristaBloqueadoNaWeb(req)) {
    return res.status(403).json({
      code: 'cadastro_motorista_somente_app',
      message: 'O cadastro de motorista (autônomo ou vinculado) é feito somente pelo aplicativo Matopiba Log.',
    });
  }
  const { nome, email, senha, codigo_convite, plano_id, cpf, placa_veiculo, administrador } = req.body;

  if (!nome || !email || !senha) {
    return res.status(400).json({ message: 'Campos obrigatórios: nome, email, senha.' });
  }

  // Empresa autônoma criada NESTA requisição (rollback em falha posterior) e
  // marco de conclusão: após o motorista existir, a empresa não é mais órfã.
  let empresaAutonomaCriadaId = null;
  let cadastroConcluido = false;
  let uidCriado = null;
  try {
    let empresa_id = null;
    const comConvite = Boolean(codigo_convite && codigo_convite.trim() !== '');
    if (comConvite) {
      // Segurança (2026-12-20): código da empresa sozinho NÃO cria nem
      // libera motorista. A empresa precisa cadastrar antes (individual ou
      // lote); o motorista valida o e-mail e reivindica em
      // /auth/motorista-codigo com código + e-mail + CPF.
      return res.status(403).json({
        code: 'cadastro_vinculado_somente_empresa',
        message: 'Motorista vinculado não se cadastra só com o código. Peça para a empresa cadastrar você antes; depois valide seu e-mail e use "Tenho código da empresa" no app.',
      });
    }
    const cpfMotoristaInformado = apenasDigitos(cpf);
    if (cpfMotoristaInformado && !cpfValido(cpfMotoristaInformado)) {
      return res.status(400).json({ message: 'Informe um CPF válido ou deixe o campo em branco.' });
    }
    let cpfMotorista = cpfMotoristaInformado || null;

    if (comConvite) {
      // --- Fluxo com código de convite: vincular à empresa ---
      // Busca tolerante a traço/caixa/espaços. Os códigos salvos têm formato
      // 'MATO-XXXXXX' (sempre com traço); o usuário pode digitar com ou sem.
      // Como o volume é pequeno e o código é curto, comparamos a versão
      // normalizada em memória (apenas as colunas necessárias, sem select *).
      const alvo = normalizarCodigoConvite(codigo_convite);

      const { data: empresas, error: empresaError } = await supabase
        .from('empresas')
        // `*` deploy-safe: arquivada_em só vem se a coluna existir.
        .select('*')
        .not('codigo_convite', 'is', null);

      if (empresaError) {
        console.error('[register] Falha ao buscar empresa por convite:', empresaError.message);
        return res.status(500).json({ message: 'Erro ao validar código. Tente novamente.' });
      }

      const empresa = (empresas || []).find(
        (e) => normalizarCodigoConvite(e.codigo_convite) === alvo
      );

      if (!alvo || !empresa) {
        return res.status(400).json({ message: 'Código de empresa inválido. Confira o código recebido e tente novamente.' });
      }

      if (STATUS_EMPRESA_SEM_CONVITE.has(empresa.status) || empresa.arquivada_em != null) {
        return res.status(400).json({ message: 'Esta empresa está com o plano inativo. Contate o suporte.' });
      }

      empresa_id = empresa.id;

      // Frente #7: trava de limite de motoristas por plano, SÓ no auto-cadastro
      // por convite (empresa já existente). Avaliada antes de criar no Auth para
      // não deixar órfão. O ramo autônomo (else) cria a 1a vaga da própria empresa
      // e NUNCA passa por aqui. Fail-open: erro de infra da trava não bloqueia.
      try {
        const avaliacao = await planoLimiteService.avaliarLimiteMotoristas(supabase, empresa_id);
        if (!avaliacao.ok) {
          return res.status(409).json(planoLimiteService.montarErroLimiteMotoristas(avaliacao));
        }
      } catch (limiteErr) {
        console.error('[register] Falha ao avaliar limite de motoristas (fail-open):', limiteErr.message);
      }
    } else {
      // --- Fluxo autônomo: criar empresa própria ---
      const documentoBilling = apenasDigitos(
        req.body.documento_billing || req.body.documento || req.body.cnpj || cpf
      );

      if (documentoBilling.length !== 11 && documentoBilling.length !== 14) {
        return res.status(400).json({ message: 'Informe um CPF ou CNPJ valido para o documento de cobranca.' });
      }

      // CNPJ/MEI: o documento de cobranca NAO serve como CPF do motorista.
      // Exigimos o CPF do responsavel (11 digitos) ANTES de criar a empresa,
      // para nao cair na constraint NOT NULL de motoristas.cpf nem deixar
      // empresa orfa. Para CPF, o proprio documento ja e o CPF do motorista.
      if (documentoBilling.length === 14 && cpfMotoristaInformado.length !== 11) {
        return res.status(400).json({ message: 'Para CNPJ/MEI, informe o CPF do motorista responsavel.' });
      }
      cpfMotorista = documentoBilling.length === 11 ? documentoBilling : cpfMotoristaInformado;

      // Selecao do plano do autonomo:
      //  - com plano_id: valida o plano escolhido (precisa existir e estar ativo).
      //  - sem plano_id: fallback para o 1o plano ATIVO elegivel a autonomo
      //    (categoria 'autonomo' ou 'ambos'). NUNCA cai em plano de empresa;
      //    se nao houver plano elegivel, bloqueia o cadastro com 400 amigavel.
      let planoData = null;
      if (plano_id) {
        const { data, error: planoError } = await supabase
          .from('planos')
          .select('id, dias_trial, ativo')
          .eq('id', plano_id)
          .maybeSingle();
        if (planoError) {
          console.error('[register] Falha ao validar plano do autônomo:', planoError.message);
          return res.status(500).json({ message: 'Erro ao validar plano. Tente novamente.' });
        }
        // Preço, limite e trial nunca vêm do cliente — só validamos o id.
        if (!data || data.ativo !== true) {
          return res.status(400).json({ message: 'Plano selecionado inválido ou indisponível.' });
        }
        planoData = data;
      } else {
        const { data, error: planoError } = await supabase
          .from('planos')
          .select('id, dias_trial, ativo, categoria')
          .eq('ativo', true)
          .in('categoria', ['autonomo', 'ambos'])
          .order('preco_mensal', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (planoError) {
          console.error('[register] Falha ao buscar plano autônomo:', planoError.message);
          return res.status(500).json({ message: 'Erro ao validar plano. Tente novamente.' });
        }
        if (!data) {
          return res.status(400).json({ message: 'Nenhum plano para autônomo disponível no momento. Contate o suporte.' });
        }
        planoData = data;
      }

      // Criacao da conta autonoma com documento de billing para Asaas.
      const resultadoEmpresa = await criarEmpresaCompleta({
        nome: `${nome} (Autonomo)`,
        cnpj: documentoBilling,
        email_contato: email,
        plano_id: planoData?.id || null,
        tipo: 'autonomo',
        // Fluxo v2: trial nao inicia na criacao; comeca apos e-mail confirmado,
        // login valido e aceite de Termos de Uso/Privacidade.
        commercialFlowV2: true,
      });
      const { empresa: novaEmpresa, error: empresaError, status: empresaStatus } = resultadoEmpresa;
      if (empresaError || !novaEmpresa) {
        return res.status(empresaStatus || 500).json(corpoErroEmpresaService(
          empresaError || 'Erro ao criar perfil autônomo. Tente novamente.', resultadoEmpresa, 'register'));
      }

      empresa_id = novaEmpresa.id;
      empresaAutonomaCriadaId = novaEmpresa.id;
    }

    // Criar usuário no Supabase Auth.
    // Auto-confirma SÓ quem entra por convite válido (a empresa é a autorização).
    // Cadastro self-service (autônomo) nasce NÃO confirmado: precisa confirmar o
    // e-mail antes do 1º login — o link é enviado logo após criar o perfil.
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: comConvite
    });

    if (authError) {
      // Empresa autônoma criada acima não pode sobrar órfã (ex.: e-mail já
      // cadastrado → 409): desfaz antes de responder. No fluxo convite a
      // empresa é pré-existente e nunca é apagada aqui.
      const comp = await rollbackEmpresaAutonoma(empresaAutonomaCriadaId);
      // E-mail já cadastrado no Auth → mensagem específica (não vazar texto cru em inglês).
      const authMsg = (authError.message || '').toLowerCase();
      if (authError.status === 422 || authMsg.includes('already') || authMsg.includes('registered')) {
        // B3: pode ser conta completa OU órfão de compensação
        // incompleta (Auth sem perfil), caso em que login/senha não
        // resolvem. Protocolo citável + classificação só no log; a
        // resposta é a mesma nos dois casos e nada é apagado ou
        // reaproveitado automaticamente (retomada exige prova de posse
        // do e-mail — decisão de produto, não correção de branch).
        const { protocolo } = await registrarEmailDuplicadoParaReconciliacao(
          supabase, { contexto: 'register', email, protocolo: comp?.protocolo || null });
        const base = comConvite
          ? 'Este e-mail já está cadastrado. Se a empresa já cadastrou você, use "Tenho código da empresa" na tela de entrada.'
          : 'Este e-mail já está cadastrado. Faça login ou use "Esqueci minha senha".';
        return res.status(409).json(corpoFalhaCadastro(
          `${base} Se você acabou de tentar se cadastrar e não consegue entrar, contate o suporte citando o protocolo ${protocolo}.`,
          comp, { protocolo_compensacao: protocolo }));
      }
      return res.status(400).json(corpoFalhaCadastro(
        'Não foi possível criar a conta. Verifique o e-mail informado.', comp));
    }
    uidCriado = authData.user.id;

    // Acesso imediato em ambos os fluxos:
    //  - Autônomo (sem convite): empresa própria em trial, nasce ativo/aprovado.
    //  - Motorista com convite VÁLIDO: autoaprovado — o convite é a autorização da
    //    empresa (já validada acima: existe e não está expirada/bloqueada).
    const statusUsuario = 'ativo';
    const statusCadastro = 'aprovado';

    // Criar perfil na tabela usuarios
    const { error: insertError } = await supabase.from('usuarios').insert({
      id: authData.user.id,
      nome,
      email,
      tipo: 'motorista',
      status: statusUsuario,
      empresa_id,
    });

    if (insertError) {
      console.error('[register] Falha ao inserir em usuarios, revertendo Auth:', insertError.message);
      const comp = await compensarIdentidade(supabase, {
        contexto: 'register', uid: authData.user.id, empresaId: empresaAutonomaCriadaId,
        empresaCriadaNestaRequisicao: Boolean(empresaAutonomaCriadaId),
      });
      return res.status(500).json(corpoFalhaCadastro('Erro ao criar perfil. Tente novamente.', comp));
    }

    // Criar registro na tabela motoristas (cpf vazio → null para não colidir no UNIQUE)
    const { error: motoristaError } = await supabase.from('motoristas').insert({
      id: authData.user.id,
      empresa_id,
      cpf: cpfMotorista,
      placa_veiculo: placa_veiculo || '',
      status_cadastro: statusCadastro
    });

    if (motoristaError) {
      console.error('[register] Falha ao inserir em motoristas, revertendo:', motoristaError.message);
      const comp = await compensarIdentidade(supabase, {
        contexto: 'register', uid: authData.user.id, tabelas: ['usuarios'],
        empresaId: empresaAutonomaCriadaId,
        empresaCriadaNestaRequisicao: Boolean(empresaAutonomaCriadaId),
      });
      // 23502 = not_null_violation em motoristas.cpf (banco pré-migration 100,
      // que torna o CPF opcional como o painel/app já assumem): mensagem
      // acionável em vez de 500 genérico.
      if (motoristaError.code === '23502') {
        return res.status(400).json(corpoFalhaCadastro(
          'Informe o CPF do motorista para concluir o cadastro.', comp));
      }
      // 23505 = unique_violation (Postgres) → CPF já cadastrado
      if (motoristaError.code === '23505' || (motoristaError.message || '').toLowerCase().includes('duplicate')) {
        return res.status(409).json(corpoFalhaCadastro(
          'Este CPF já está cadastrado. Verifique os dados ou contate o suporte.', comp,
          { code: 'cpf_duplicado' }));
      }
      // Frente #7: trigger legado de limite (corrida com o pré-check) → 409 amigável,
      // nunca 500 genérico.
      if (planoLimiteService.ehErroTriggerLimiteMotoristas(motoristaError)) {
        try {
          const avaliacao = await planoLimiteService.avaliarLimiteMotoristas(supabase, empresa_id);
          const corpoLimite = planoLimiteService.montarErroLimiteMotoristas(avaliacao);
          return res.status(409).json(corpoFalhaCadastro(corpoLimite.message, comp, corpoLimite));
        } catch (_) {
          return res.status(409).json(corpoFalhaCadastro(
            'Limite de motoristas do plano atingido. Contate a empresa para fazer upgrade do plano.',
            comp, { limiteMotoristasAtingido: true }));
        }
      }
      return res.status(500).json(corpoFalhaCadastro(
        'Não foi possível concluir o cadastro. Tente novamente.', comp));
    }

    cadastroConcluido = true;

    notificacaoService.criarParaUsuario(authData.user.id, {
      empresa_id,
      tipo: comConvite ? 'conta_vinculada' : 'conta_criada',
      titulo: comConvite ? 'Conta vinculada' : 'Conta criada',
      mensagem: comConvite
        ? 'Sua conta foi vinculada à empresa.'
        : 'Confirme seu e-mail e aceite os termos para iniciar o teste gratuito.',
      entidade_tipo: 'usuario',
      entidade_id: authData.user.id,
      dedupe_key: `cadastro:${authData.user.id}`,
    }).catch(() => {});

    // Motorista entrou por convite → os admins da empresa também são avisados no painel.
    if (comConvite) {
      notificacaoService.criarParaEmpresa(empresa_id, {
        tipo: 'conta_vinculada',
        titulo: 'Novo motorista vinculado',
        mensagem: `${nome} entrou na empresa.`,
        entidade_tipo: 'usuario',
        entidade_id: authData.user.id,
        dedupe_key: `conta_vinculada_admin:${authData.user.id}`,
      }, { permissao: 'drivers.view', excluir_usuario_id: authData.user.id }).catch(() => {});
    }

    // Fluxo "Autônomo com administrador": o autônomo já está criado acima. Se veio
    // um administrador no payload E não é fluxo vinculado, tenta criar o admin
    // (não-fatal). A senha temporária volta UMA vez para a tela de boas-vindas.
    const resposta = { message: 'Usuário criado com sucesso!' };

    // Cadastro self-service (sem convite) → dispara o e-mail de confirmação e
    // sinaliza ao cliente que o acesso depende de confirmar o e-mail.
    if (!comConvite) {
      await enviarConfirmacaoEmail(email);
      resposta.email_confirmacao_pendente = true;
      resposta.confirmacao_por_codigo = true;
      monitorarAuth({ tipo: 'cadastro_pendente_confirmacao', email, usuarioId: authData.user.id, empresaId: empresa_id, clientType: clientTypeAuth(req), detalhe: 'Cadastro de autônomo aguardando confirmação de e-mail.', req });

      // Cadastro self-service nao gera contrato comercial automaticamente;
      // a contratacao nasce somente por decisao explicita de aquisicao.
      resposta.contratacao = null;
    }

    if (!comConvite && administrador && administrador.email) {
      resposta.administrador = await criarAdministradorAutonomo({
        empresa_id,
        administrador,
        emailAutonomo: email,
      });
    }

    res.status(201).json(resposta);
  } catch (error) {
    console.error('Erro no registro:', error.message);
    // Exceção antes de concluir: compensa identidade/linhas/empresa
    // criadas nesta requisição (antes só a empresa era desfeita e a
    // identidade Auth/usuarios sobrava órfã). Depois de concluído, a
    // conta existe e não é desfeita por erro posterior.
    const comp = !cadastroConcluido
      ? await compensarIdentidade(supabase, {
        contexto: 'register', uid: uidCriado,
        tabelas: uidCriado ? ['motoristas', 'usuarios'] : [],
        empresaId: empresaAutonomaCriadaId,
        empresaCriadaNestaRequisicao: Boolean(empresaAutonomaCriadaId),
      })
      : null;
    res.status(500).json(corpoFalhaCadastro(
      'Erro ao cadastrar. Verifique os dados e tente novamente.', comp));
  }
};

exports.login = async (req, res) => {
  const { email, senha } = req.body;
  noStoreAuth(res);

  try {
    // 1. Autenticar no Supabase Auth (client isolado — não contamina o admin)
    const { data: authData, error: authError } = await supabaseAuth.auth.signInWithPassword({
      email,
      password: senha
    });

    if (authError) {
      // Supabase sinaliza e-mail não confirmado por code 'email_not_confirmed'
      // (ou mensagem "Email not confirmed"). Isso NÃO é senha errada: devolvemos
      // 403 { naoConfirmado } para o cliente orientar a confirmação e oferecer o
      // reenvio — sem confundir com credenciais inválidas (401).
      const codigo = authError.code || '';
      const msg = (authError.message || '').toLowerCase();
      if (codigo === 'email_not_confirmed' || msg.includes('not confirmed')) {
        monitorarAuth({ tipo: 'login_email_nao_confirmado', email, clientType: clientTypeAuth(req), detalhe: 'Tentou entrar antes de confirmar o e-mail.', req });
        return res.status(403).json({
          naoConfirmado: true,
          message: 'Confirme seu e-mail antes de entrar. Verifique sua caixa de entrada ou reenvie a confirmação.',
        });
      }
      monitorarAuth({ tipo: 'login_falha', email, clientType: clientTypeAuth(req), detalhe: 'Credenciais recusadas no login.', req });
      return res.status(401).json({ message: 'Credenciais inválidas.' });
    }

    const uid = authData.user.id;

    // 2. Buscar perfil detalhado com tipo da empresa.
    // FK explícita (usuarios.empresa_id → empresas.id): a migration 024 criou
    // empresas.suspended_by → usuarios.id, tornando o embed genérico empresas()
    // ambíguo (PGRST201). Sem o hint, o login inteiro quebra.
    // Só as colunas que o login usa (incidente de lentidão 2026-12-16):
    // select('*') arrastava a linha inteira à toa em toda entrada.
    const { data: userData, error: userError } = await supabase
      .from('usuarios')
      .select('id, nome, email, tipo, status, foto_url, is_super_admin, senha_temporaria, empresa_id, permissoes, empresas!usuarios_empresa_id_fkey(nome, tipo)')
      .eq('id', uid)
      .single();

    // Erro real de banco/PostgREST (≠ PGRST116 "zero linhas do .single()"):
    // NÃO mascarar como perfil ausente — é falha interna ao carregar o perfil.
    if (userError && userError.code !== 'PGRST116') {
      console.error(`[login] Erro ao carregar perfil para uid ${uid}:`, userError.code || userError.message);
      return res.status(500).json({ message: 'Erro ao carregar perfil. Tente novamente em instantes.' });
    }

    // Login único: sem perfil interno (ou perfil externo de embarcador), a
    // identidade pode ser de um embarcador do Portal. O sistema identifica
    // pelo vínculo ativo e devolve só a sessão do Portal — nenhum token
    // interno, nenhum tenant herdado. Interno ativo segue para o painel.
    if (!userData || userData.tipo === 'embarcador') {
      if (ehLoginDoPainelWeb(req)) {
        const portal = await shipperOnboarding.loginPorIdentidadeAutenticada(supabase, { portalUserId: uid });
        if (portal) {
          return res.status(200).json({
            destino: 'portal_embarcador',
            portal_token: portal.token,
            usuario: portal.usuario,
            embarcador: portal.embarcador,
            transportadoras: portal.transportadoras,
          });
        }
      }
      if (!userData) {
        monitorarAuth({ tipo: 'login_perfil_incompleto', email, usuarioId: uid, clientType: clientTypeAuth(req), detalhe: 'Autenticou, mas não há perfil em usuarios.', req });
        console.error(`[login] Perfil ausente na tabela usuarios para uid ${uid}`);
        return res.status(409).json({
          message: 'Perfil incompleto. Entre em contato com o suporte.'
        });
      }
    }

    if (userData.status !== 'ativo') {
      monitorarAuth({ tipo: 'login_conta_inativa', email, usuarioId: uid, empresaId: userData.empresa_id, clientType: clientTypeAuth(req), detalhe: `Conta com status ${userData.status || 'desconhecido'} tentou entrar.`, req });
      return res.status(403).json({ message: 'Sua conta não está habilitada para login. Entre em contato com o suporte.' });
    }

    if (userData.tipo === 'motorista' && ehLoginDoPainelWeb(req)) {
      monitorarAuth({ tipo: 'login_motorista_painel', email, usuarioId: uid, empresaId: userData.empresa_id, clientType: 'web', detalhe: 'Motorista tentou entrar pelo painel web (orientado a usar o app).', req });
      return res.status(403).json({
        message: 'Motoristas devem utilizar o aplicativo Matopiba Log. O painel web é só para a equipe da empresa.',
      });
    }

    // Independentes entre si: em paralelo, não em série (motorista pagava
    // 2 round-trips sequenciais a mais no login).
    const [tipoRemuneracao, tipoConta] = await Promise.all([
      tipoRemuneracaoDoMotorista(userData),
      tipoContaDoMotorista(supabase, userData),
    ]);
    const userResponse = {
      uid: userData.id,
      tipo_remuneracao: tipoRemuneracao,
      tipo_conta: tipoConta,
      nome: userData.nome,
      email: userData.email,
      role: userData.tipo,
      status: userData.status,
      foto_url: userData.foto_url,
      is_super_admin: userData.is_super_admin ?? false,
      senha_temporaria: userData.senha_temporaria ?? false,
      empresa_id: userData.empresa_id,
      empresa_tipo: userData.empresas?.tipo ?? null,
      empresa_nome: userData.empresas?.nome ?? null,
      permissoes: userData.permissoes ?? null,
    };

    const { cfg, sessionService } = getAuthRuntime();
    const client_type = clientTypeAuth(req);

    if (cfg.sessionsEnabled && sessionService) {
      const deviceIdEntrada = req.body?.device_id || null;
      const sessao = await sessionService.criarSessao({
        usuario_id: userData.id,
        empresa_id: userData.empresa_id,
        client_type,
        device_id: deviceIdEntrada,
        device_label: req.body?.device_label || null,
        role: userData.tipo,
        is_super_admin: userData.is_super_admin ?? false,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 512),
      });

      // Observabilidade de login SANITIZADA (SEC-1 hardening): permite correlacionar
      // qual client_type foi RESOLVIDO pelo backend e se o device binding chegou, sem
      // NUNCA registrar token, refresh ou senha. Usado no diagnóstico do achado
      // client_type=web em UA mobile (ver docs/sec-1 forensic).
      console.info('[auth.login]', JSON.stringify({
        event: 'sessao_criada',
        session_id: sessao.session?.id || null,
        resolved_client_type: client_type,
        has_device_id: Boolean(deviceIdEntrada),
        user_agent: String(req.headers['user-agent'] || '').slice(0, 120),
        uid8: String(userData.id || '').slice(0, 8),
      }));

      if (client_type === 'web') {
        setRefreshCookie(res, sessao.refreshDelivery, cfg);
        // resolved_client_type explícito na resposta (sem segredo): o cliente mobile
        // usa isso para FAIL-CLOSED quando recebe um contrato web indevido.
        return res.status(200).json({
          destino: 'painel',
          token: sessao.accessToken,
          resolved_client_type: client_type,
          user: userResponse,
        });
      }

      return res.status(200).json({
        destino: 'painel',
        token: sessao.accessToken,
        refresh_token: sessao.refreshDelivery.reveal(),
        refresh_expires_at: sessao.refreshDelivery.expiresAt,
        resolved_client_type: client_type,
        user: userResponse,
      });
    }

    // 3. Gerar JWT legado para o backend
    const token = jwt.sign(
      { uid: userData.id, email: userData.email, role: userData.tipo, is_super_admin: userData.is_super_admin ?? false },
      process.env.JWT_SECRET,
      { expiresIn: '7d' } // Token expira em 7 dias
    );

    // 4. Salvar o token em um cookie seguro (MUDANÇA FEITA AQUI!)
    res.cookie('token', token, {
      httpOnly: true,
      secure: true, // Obriga o uso de HTTPS (necessário para o sameSite 'none')
      sameSite: 'none', // Permite o cookie viajar do seu Netlify/Hostinger para o Render
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    // 5. Retorna os dados do usuário (token incluso para o app Flutter)
    res.status(200).json({
      destino: 'painel',
      token,
      user: userResponse
    });
  } catch (error) {
    if (error && typeof error.httpStatus === 'number' && typeof error.toPublic === 'function') {
      return res.status(error.httpStatus).json(error.toPublic());
    }
    console.error('Erro no login:', error);
    res.status(500).json({ message: 'Erro ao realizar login.' });
  }
};

// NOVA FUNÇÃO: Logout para apagar o cookie (MUDANÇA FEITA AQUI!)
exports.logout = async (req, res) => {
  noStoreAuth(res);
  res.clearCookie('token', {
    httpOnly: true,
    secure: true, // Obriga o uso de HTTPS
    sameSite: 'none' // Permite apagar o cookie cross-domain
  });
  return res.status(200).json({ message: 'Logout realizado com sucesso' });
};

exports.updateMe = async (req, res) => {
  const { update, erros } = sanitizarPerfil(req.body || {});
  if (erros.length) return res.status(422).json({ message: erros[0], erros });
  if (Object.keys(update).length === 0) {
    return res.status(400).json({ message: 'Nenhum campo válido para atualizar.' });
  }
  try {
    const { data, error } = await supabase
      .from('usuarios')
      .update(update)
      .eq('id', req.user.uid)
      .select('*, motoristas(*), empresas!usuarios_empresa_id_fkey(nome, tipo)')
      .single();
    if (error) throw error;
    res.status(200).json(data);
  } catch (error) {
    // Sem expor dado pessoal: so codigo/mensagem do PostgREST no log.
    console.error('[auth.updateMe]', error?.code || '', error?.message || error);
    if (error?.code === 'PGRST204' || error?.code === '42703') {
      return res.status(503).json({ message: 'Perfil aguardando migration 119 (coluna celular). Tente novamente em instantes.', codigo: 'migration_119_pendente' });
    }
    res.status(500).json({ message: 'Erro ao atualizar perfil.' });
  }
};

exports.uploadFotoPerfil = async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ message: 'Foto não enviada.' });
  try {
    // Avatar no bucket público próprio `avatars` (migration 151), fora de
    // `comprovantes` (documento financeiro a privatizar). Filename único
    // por upload evita cache congelado; extensão vem do MIME validado,
    // nunca do nome original.
    if (avatarStorage.detectarMimeAvatar(file.buffer) !== file.mimetype) return res.status(415).json({ message: 'Formato de arquivo não permitido. Use JPEG, PNG ou WebP.' });
    // Só os bytes sanitizados são publicados (orientação EXIF aplicada,
    // metadados/GPS removidos via Sharp): o bucket é público e a foto
    // original de celular carrega geolocalização. Imagem que não decodifica
    // falha fechado, sem gravar nada.
    let fotoPublicar;
    try {
      // Require tardio: se o binário nativo do Sharp faltar no ambiente,
      // só este upload falha — o backend inteiro não cai no boot.
      const { sanitizarAvatar } = require('../services/avatarImagem');
      fotoPublicar = (await sanitizarAvatar(file.buffer, file.mimetype)).buffer;
    } catch (sanitizarErr) {
      console.error('[uploadFotoPerfil] imagem não sanitizável:', sanitizarErr.codigo || sanitizarErr.message);
      if (sanitizarErr.codigo) return res.status(415).json({ message: 'Formato de arquivo não permitido. Use JPEG, PNG ou WebP.' });
      return res.status(500).json({ message: 'Erro ao enviar foto de perfil.' });
    }
    const agora = Date.now();
    const sufixo = require('node:crypto').randomUUID();
    let bucket = avatarStorage.BUCKET_AVATARS;
    let fileName = avatarStorage.pathAvatar(req.user.uid, file.mimetype, agora, sufixo);
    if (!fileName) return res.status(415).json({ message: 'Formato de arquivo não permitido. Use JPEG, PNG ou WebP.' });

    let { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(fileName, fotoPublicar, { contentType: file.mimetype, upsert: false });

    if (uploadError && avatarStorage.bucketInexistente(uploadError) && process.env.AVATAR_BUCKET_MIGRADO !== 'true') {
      // Código subiu antes da migration 151: caminho legado, sem quebrar
      // a foto. Remover este fallback após 151 aplicada + legado copiado.
      console.error('[uploadFotoPerfil] bucket avatars ausente (migration 151 pendente); usando legado comprovantes/avatars');
      bucket = avatarStorage.BUCKET_LEGADO;
      fileName = avatarStorage.pathAvatarLegado(req.user.uid, file.mimetype, agora, sufixo);
      ({ error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(fileName, fotoPublicar, { contentType: file.mimetype, upsert: false }));
    }

    if (uploadError) {
      console.error('[uploadFotoPerfil] Erro Supabase Storage:', uploadError.message);
      return res.status(500).json({ message: 'Erro ao salvar foto no storage.' });
    }

    const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(fileName);
    const publicUrl = urlData.publicUrl;
    // Bucket privado/divergente gera URL pública morta: só grava se ler.
    try {
      const leitura = await fetch(publicUrl, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
      if (!leitura.ok) throw new Error(`leitura pública ${leitura.status}`);
    } catch (leituraErr) {
      const { removerFotoPublicada } = require('../services/fotoPainel');
      const remocao = await removerFotoPublicada(supabase, { bucket, path: fileName });
      console.error('[uploadFotoPerfil] URL pública do avatar não lê:', leituraErr.message);
      return res.status(500).json(corpoFalhaCadastro('Erro ao salvar foto no storage.',
        remocao.ok ? null : { completa: false, falhas: [{ etapa: 'storage', id: fileName }] }));
    }

    const { data: atualizado, error: dbError } = await supabase
      .from('usuarios')
      .update({ foto_url: publicUrl })
      .eq('id', req.user.uid)
      .select('id');

    if (dbError || !Array.isArray(atualizado) || atualizado.length !== 1) {
      // Não deixa objeto órfão apontado por ninguém; remoção apenas do
      // objeto recém-criado, verificando { error } e exceção — falha
      // vira compensacao_incompleta, nunca rollback integral declarado.
      const { removerFotoPublicada } = require('../services/fotoPainel');
      const remocao = await removerFotoPublicada(supabase, { bucket, path: fileName });
      if (!dbError) console.error('[uploadFotoPerfil] foto_url não atualizou exatamente 1 registro.');
      else
      console.error('[uploadFotoPerfil] Erro ao atualizar foto_url no banco:', dbError.message);
      return res.status(500).json(corpoFalhaCadastro(
        'Erro ao atualizar perfil. A foto anterior foi mantida.',
        remocao.ok ? null : { completa: false, falhas: [{ etapa: 'storage', id: fileName }] }));
    }

    res.status(200).json({ foto_url: publicUrl });
  } catch (error) {
    console.error('[uploadFotoPerfil] Erro inesperado:', error.message || error);
    res.status(500).json({ message: 'Erro ao enviar foto de perfil.' });
  }
};

exports.getMe = async (req, res) => {
  try {
    const dbClient = req.supabaseClient || supabase;
    const consultaUsuario = dbClient
      .from('usuarios')
      .select('*, motoristas(*), empresas!usuarios_empresa_id_fkey(nome, tipo)')
      .eq('id', req.user.uid)
      .single();
    // Timeout fail-fast (3s, AUTH_DB_TIMEOUT_MS): Supabase pendurado não
    // segura o login por minutos; o erro segue o caminho atual.
    const { data, error } = await (
      typeof consultaUsuario.abortSignal === 'function' && typeof AbortSignal !== 'undefined'
        && typeof AbortSignal.timeout === 'function'
        ? consultaUsuario.abortSignal(AbortSignal.timeout(
          Math.min(10000, Math.max(1000, Number(process.env.AUTH_DB_TIMEOUT_MS) || 3000))))
        : consultaUsuario
    );

    if (error) throw error;

    // Latência de login (2026-12-14): termos, permissões efetivas e trial
    // eram consultados EM SÉRIE depois da linha do usuário — /auth/me levava
    // 3–4,5s medidos em produção. Termos e permissões são independentes e
    // rodam em paralelo; o trial depende só dos termos e roda em paralelo
    // com as permissões. Semântica preservada: termos fail-closed (503),
    // trial e permissões não-fatais.
    const termsService = req.termsAuthorityService || termsAuthorityService;
    const termosPromise = termsService.verificarTermosObrigatoriosPendentes({
      usuarioId: data.id,
      role: data.tipo,
      isSuperAdmin: data.is_super_admin === true,
      supabaseClient: dbClient,
      cache: !req.supabaseClient && !req.termsAuthorityService,
    });
    const permissoesPromise = (async () => {
      try {
        const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
        return await loadEffectivePermissions(dbClient, {
          uid: data.id,
          tipo: data.tipo,
          is_super_admin: data.is_super_admin === true,
          empresa_id: data.empresa_id,
          empresa_tipo: data.empresas?.tipo ?? null,
          // Perfil já lido acima: evita reler usuarios/motoristas/portal.
          perfil_carregado: true,
          permission_template_id: data.permission_template_id || null,
          permissoes: data.permissoes || null,
          motorista_carregado: Array.isArray(data.motoristas)
            ? (data.motoristas[0] || null)
            : (data.motoristas || null),
          cache: !req.supabaseClient,
        });
      } catch (permErr) {
        console.error('[getMe] Falha ao calcular permissões efetivas:', permErr.message || permErr);
        return null;
      }
    })();

    // R1B-A C1: autoridade de termos fail-closed — falha vira 503, nunca false.
    let termosResult;
    try {
      termosResult = await termosPromise;
    } catch (termosErr) {
      console.error('[getMe] Falha autoritativa ao consultar termos pendentes:', termosErr.message || termosErr);
      return res.status(503).json({
        error: 'SessionDependencyUnavailable',
        code: 'AUTH_DEPENDENCY_UNAVAILABLE',
        message: 'Serviço de autenticação temporariamente indisponível. Tente novamente em instantes.',
      });
    }

    const termos_pendentes = termosResult.temPendentes === true;
    const termos_pendentes_count = termosResult.count || 0;

    // Trial V2: separado da autoridade de termos, não-fatal, em paralelo
    // com as permissões que ainda estiverem carregando.
    const trialPromise = (async () => {
      if (!(termos_pendentes_count === 0 && data.empresa_id && data.is_super_admin !== true)) return null;
      // Skip sem autoridade com dados já lidos (tipo + empresas.tipo do embed):
      // gestor/operador/financeiro/motorista de transportadora pagavam 1 RTT
      // por /auth/me só para o serviço descartar. trial_v2 vira null (sem
      // consumidor no painel/app); quem pode iniciar segue o fluxo intacto.
      const podeIniciar = typeof usuarioPodeIniciarTrial === 'function'
        ? usuarioPodeIniciarTrial({
          usuario: { uid: data.id, empresa_id: data.empresa_id, role: data.tipo, tipo: data.tipo, is_super_admin: data.is_super_admin === true },
          empresa: { id: data.empresa_id, tipo: data.empresas?.tipo ?? null },
        })
        : true;
      if (!podeIniciar) return null;
      try {
        const trialFn = req.iniciarTrialV2PorAceiteTermos || iniciarTrialV2PorAceiteTermos;
        return await trialFn({
          supabase: dbClient,
          empresaId: data.empresa_id,
          usuario: {
            uid: data.id,
            empresa_id: data.empresa_id,
            role: data.tipo,
            tipo: data.tipo,
            is_super_admin: data.is_super_admin === true,
          },
        });
      } catch (trialErr) {
        console.error('[getMe] Falha não-fatal ao iniciar trial v2:', trialErr.message || trialErr);
        return null;
      }
    })();

    const [trial_v2, eff] = await Promise.all([trialPromise, permissoesPromise]);
    const effective_permissions = eff ? eff.permissions : null;
    const driver_financial_visibility = eff ? eff.driverFinancialVisibility : null;
    const permission_template = eff ? eff.templateStableKey : null;

    const motoristaRowMe = Array.isArray(data.motoristas)
      ? (data.motoristas[0] || null)
      : (data.motoristas || null);
    const [tipoRemuneracaoMe, tipoContaMe] = await Promise.all([
      tipoRemuneracaoDoMotorista(data, motoristaRowMe),
      tipoContaDoMotorista(dbClient, data),
    ]);
    res.status(200).json({
      ...data,
      tipo_remuneracao: tipoRemuneracaoMe,
      tipo_conta: tipoContaMe,
      termos_pendentes,
      termos_pendentes_count,
      trial_v2,
      effective_permissions,
      driver_financial_visibility,
      permission_template,
    });
  } catch (error) {
    res.status(500).json({ message: 'Erro ao buscar dados do usuário.' });
  }
};

// Relógio do servidor + fuso da operação: saudação/data do painel não podem
// depender do relógio do computador do operador.
exports.getServerTime = async (req, res) => {
  noStoreAuth(res);
  try {
    const dbClient = req.supabaseClient || supabase;
    const unidadeSelecionadaId = req.headers?.['x-operational-unit-id'] || null;
    const payload = await montarServerTime(dbClient, {
      usuarioId: req.user?.uid,
      unidadeSelecionadaId,
    });
    return res.status(200).json(payload);
  } catch (error) {
    console.error('[getServerTime] Erro:', error.message || error);
    return res.status(500).json({ message: 'Erro ao obter o horário do servidor.' });
  }
};

exports.trocarSenha = async (req, res) => {
  noStoreAuth(res);
  const { nova_senha, senha_atual } = req.body;

  if (!nova_senha || typeof nova_senha !== 'string' || !senhaValida(nova_senha)) {
    return res.status(400).json({ message: 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.' });
  }
  if (senha_atual && String(senha_atual) === nova_senha) {
    return res.status(400).json({ message: 'A nova senha precisa ser diferente da atual.' });
  }

  try {
    // Só o próprio usuário (req.user.uid): sem permissão extra e sem
    // aceitar id de outro usuário. Senha atual, quando informada, é provada.
    if (senha_atual) {
      const { data: eu, error: euErro } = await supabase
        .from('usuarios').select('email').eq('id', req.user.uid).single();
      if (euErro || !eu?.email) return res.status(500).json({ message: 'Erro ao atualizar senha. Tente novamente.' });
      const { data: prova, error: provaErro } = await supabaseAuth.auth.signInWithPassword({
        email: String(eu.email).trim().toLowerCase(), password: String(senha_atual),
      });
      if (provaErro || prova?.user?.id !== req.user.uid) {
        // 422, nunca 401: é erro de formulário, não sessão expirada. O 401 fazia
        // o interceptor do painel deslogar o usuário no meio da troca de senha.
        return res.status(422).json({ message: 'Senha atual incorreta.', code: 'current_password_invalid' });
      }
    }
    const { error: authError } = await supabase.auth.admin.updateUserById(req.user.uid, {
      password: nova_senha
    });

    if (authError) {
      console.error('[trocarSenha] Erro no Supabase Auth:', authError.message);
      return res.status(500).json({ message: 'Erro ao atualizar senha. Tente novamente.' });
    }

    const { error: dbError } = await supabase
      .from('usuarios')
      .update({ senha_temporaria: false })
      .eq('id', req.user.uid);

    if (dbError) {
      console.error('[trocarSenha] Erro ao atualizar usuarios:', dbError.message);
    }

    // Preserva a sessão atual: revogar todas derrubava o fluxo seguinte
    // (termos pendentes no app) com 401 disfarçado de erro de conexão.
    const sidAtual = req.user.sid
      || jwt.decode(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''))?.sid
      || null;
    await revogarOutrasSessoesDoUsuarioSeSec1(req.user.uid, sidAtual, 'senha_alterada');

    res.status(200).json({ message: 'Senha atualizada com sucesso.' });
  } catch (error) {
    if (error && typeof error.httpStatus === 'number') return responderErroRevogacao(res, error);
    console.error('[trocarSenha] Erro inesperado:', error.message || error);
    res.status(500).json({ message: 'Erro inesperado ao atualizar senha.' });
  }
};

// Resposta SEMPRE genérica e idêntica (200), exista ou não a conta e
// funcione ou não o envio: revelar erro do provedor permitia enumerar
// e-mails cadastrados. O detalhe fica só no log do servidor. E-mail é
// normalizado (trim/caixa baixa) antes do envio, como no rate limit.
const MENSAGEM_ESQUECEU_SENHA = 'Se houver uma conta para este e-mail, enviamos um link de recuperação.';

exports.esqueceuSenha = async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  monitorarAuth({ tipo: 'esqueceu_senha', email, clientType: clientTypeAuth(req), detalhe: 'Pediu recuperação de senha.', req });
  try {
    const redirectTo = `${process.env.FRONTEND_URL || 'https://matopibalog.com.br'}/reset-password`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) {
      console.error('[esqueceuSenha] Supabase error:', error.status, error.message);
    }
  } catch (err) {
    console.error('[esqueceuSenha] Exceção:', err.message || err);
  }
  return res.status(200).json({ message: MENSAGEM_ESQUECEU_SENHA });
};

// Reenvio do e-mail de confirmação de cadastro (self-service). Resposta SEMPRE
// genérica: não revela se o e-mail existe nem se há cadastro pendente (evita
// enumeração de contas). O envio em si é não-fatal.
exports.reenviarConfirmacao = async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  monitorarAuth({ tipo: 'reenvio_confirmacao', email, clientType: clientTypeAuth(req), detalhe: 'Pediu reenvio do e-mail de confirmação.', req });
  await enviarConfirmacaoEmail(email);
  return res.status(200).json({
    message: 'Se houver um cadastro pendente para este e-mail, enviamos um novo link de confirmação.',
  });
};

exports.enviarCodigoConfirmacao = async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  monitorarAuth({ tipo: 'reenvio_confirmacao', email, clientType: clientTypeAuth(req), detalhe: 'Pediu código OTP de confirmação.', req });
  // Motorista pré-cadastrado pela empresa: código próprio no
  // nosso e-mail (o mesmo do e-mail de cadastro), sem link de template.
  // Self-service (senha já definida): resend signup, que preserva a senha.
  // Resposta genérica idêntica nos dois casos (anti-enumeração).
  let codigoProprioEnviado = false;
  try {
    const preCadastro = await buscarMotoristaPreCadastro(supabase, email);
    if (preCadastro) {
      const r = await enviarCodigoValidacaoMotorista(supabase, email);
      codigoProprioEnviado = r.enviado === true;
      if (!codigoProprioEnviado) {
        console.error('[auth] Código próprio do motorista não enviado:', r.motivo || 'erro_envio');
      }
    }
  } catch (e) {
    console.error('[auth] Falha ao identificar pré-cadastro de motorista (não-fatal):', e.message || e);
  }
  if (!codigoProprioEnviado) await enviarConfirmacaoEmail(email);
  return res.status(200).json({ message: 'Se houver um cadastro para este e-mail, enviamos um código de validação.' });
};

exports.verificarCodigoConfirmacao = async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const r = await confirmacaoOtpService.verificarCodigoConfirmacao(email, req.body && req.body.codigo);
  if (!r.ok) return res.status(r.status || 401).json({ message: r.message, code: 'otp_invalido' });
  monitorarAuth({ tipo: 'confirmacao_otp_ok', email, clientType: clientTypeAuth(req), detalhe: 'E-mail confirmado por código OTP.', req });
  return res.status(200).json({ message: 'E-mail confirmado. Agora entre com sua senha.', email_confirmado: true });
};

exports.registerEmpresa = async (req, res) => {
  const { nome, email, senha, empresa, cnpj, telefone, plano, plano_id } = req.body;

  if (!nome || !email || !senha || !empresa) {
    return res.status(400).json({ message: 'Campos obrigatórios: nome, email, senha, empresa.' });
  }

  // Fora do try: exceção depois de criar empresa/identidade compensa
  // (antes o catch geral não desfazia nada).
  let empresaCriadaId = null;
  let uidCriado = null;
  let cadastroConcluido = false;
  try {
    // Se veio plano_id do catálogo público, exigir que exista e esteja ativo.
    // O alias legado (`plano`) continua aceito como fallback quando não há plano_id.
    if (plano_id) {
      const { data: planoSel, error: planoErr } = await supabase
        .from('planos')
        .select('id, ativo, categoria, requer_negociacao')
        .eq('id', plano_id)
        .maybeSingle();
      if (planoErr) {
        console.error('[registerEmpresa] Erro ao validar plano_id:', planoErr.message);
        return res.status(500).json({ message: 'Erro ao validar plano.' });
      }
      // Cadastro público de empresa: plano ativo, de empresa (nunca autônomo)
      // e self-service (sob negociação é vitrine, não cadastro direto).
      const categoriaOk = !planoSel?.categoria || ['empresa', 'ambos'].includes(planoSel.categoria);
      if (!planoSel || planoSel.ativo !== true || !categoriaOk || planoSel.requer_negociacao === true) {
        return res.status(400).json({ message: 'Plano selecionado inválido ou indisponível.' });
      }
    }

    // 1. Criar empresa via helper (gera código, trial automático). plano_id tem
    // precedência sobre o alias legado dentro do criarEmpresaCompleta.
    const resultadoEmpresa = await criarEmpresaCompleta({
      nome: empresa,
      cnpj,
      email_contato: email,
      telefone,
      plano_id,
      planoAlias: plano,
      planoSelfService: true,
      tipo: 'transportadora',
      // Fluxo v2: trial nao inicia na criacao; comeca apos e-mail confirmado,
      // login valido e aceite de Termos de Uso/Privacidade.
      commercialFlowV2: true,
    });

    const { empresa: empresaData, error: empresaError, status: empresaStatus } = resultadoEmpresa;
    if (empresaError || !empresaData) {
      // Respeita o status do service (ex.: 409 CNPJ duplicado), como o
      // fluxo autônomo já fazia; 500 só para falha de infra.
      return res.status(empresaStatus || 500).json(corpoErroEmpresaService(
        empresaError || 'Erro ao criar empresa.', resultadoEmpresa, 'registerEmpresa'));
    }
    empresaCriadaId = empresaData.id;

    // 2. Criar usuário admin no Supabase Auth.
    // Cadastro self-service da empresa → nasce NÃO confirmado; a confirmação do
    // e-mail é exigida antes do 1º login. O link vai logo após criar o usuário.
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: false
    });

    if (authError) {
      const comp = await compensarIdentidade(supabase, {
        contexto: 'registerEmpresa', apagarAuth: false, empresaId: empresaData.id,
        empresaCriadaNestaRequisicao: true,
      });
      const authMsg = (authError.message || '').toLowerCase();
      if (authMsg.includes('already') || authMsg.includes('registered')) {
        // B3: mesmo protocolo de reconciliação do register (ver lá).
        const { protocolo } = await registrarEmailDuplicadoParaReconciliacao(
          supabase, { contexto: 'registerEmpresa', email, protocolo: comp?.protocolo || null });
        return res.status(400).json(corpoFalhaCadastro(
          'Este e-mail já está cadastrado. Faça login ou recupere sua senha. '
          + `Se você acabou de tentar se cadastrar e não consegue entrar, contate o suporte citando o protocolo ${protocolo}.`,
          comp, { protocolo_compensacao: protocolo }));
      }
      const mensagem = authMsg.includes('password')
        ? 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.'
        : 'Não foi possível criar o usuário. Confira os dados e tente novamente.';
      return res.status(400).json(corpoFalhaCadastro(mensagem, comp));
    }
    uidCriado = authData.user.id;

    // 3. Criar admin na tabela usuarios
    const { error: userError } = await supabase
      .from('usuarios')
      .insert({
        id: authData.user.id,
        nome,
        email,
        tipo: 'admin',
        status: 'ativo',
        empresa_id: empresaData.id,
        telefone: telefone || null
      });

    if (userError) {
      console.error('[registerEmpresa] Erro ao inserir usuario admin:', userError);
      const comp = await compensarIdentidade(supabase, {
        contexto: 'registerEmpresa', uid: authData.user.id, empresaId: empresaData.id,
        empresaCriadaNestaRequisicao: true,
      });
      return res.status(500).json(corpoFalhaCadastro('Erro ao salvar dados do usuário.', comp));
    }

    // Template 'administrador' é o que libera o painel do dono do tenant:
    // interno sem template é default-deny no resolver. Se a atribuição
    // falhar, desfaz tudo (empresa + usuário + Auth) em vez de entregar um
    // tenant limpo travado com 403 em todas as telas.
    if (!await atribuirTemplateAdministrador(authData.user.id, empresaData.id)) {
      console.error('[registerEmpresa] Falha ao atribuir template administrador — rollback do cadastro.');
      const comp = await compensarIdentidade(supabase, {
        contexto: 'registerEmpresa', uid: authData.user.id, tabelas: ['usuarios'],
        empresaId: empresaData.id, empresaCriadaNestaRequisicao: true,
      });
      return res.status(500).json(corpoFalhaCadastro(
        'Erro ao liberar as permissões do administrador. Tente novamente.', comp));
    }
    cadastroConcluido = true;

    // Código promocional (mega-frente comercial): registra um RESGATE pendente
    // (fatura_id NULL) com o snapshot do preço promocional. É consumido quando a
    // 1ª fatura for gerada. Best-effort e DEFENSIVO: código inválido/expirado ou
    // tabela ausente NÃO bloqueia o cadastro (que já foi concluído acima).
    let promocao_aplicada = null;
    const codigoPromo = req.body && req.body.codigo_promocional;
    if (codigoPromo) {
      try {
        const { normalizarCodigo, avaliarResgate, aplicarPromocao, montarResgate } = require('../services/promocaoDomainService');
        const codigo = normalizarCodigo(codigoPromo);
        const { data: cod } = await supabase.from('promocao_codigos').select('*, promocoes(*)').ilike('codigo', codigo).maybeSingle();
        if (cod && cod.promocoes) {
          const promocao = cod.promocoes;
          const { data: planoRow } = await supabase.from('planos').select('id, preco_mensal, valor_implantacao').eq('id', empresaData.plano_id).maybeSingle();
          const aval = avaliarResgate({ promocao, codigoRegistro: cod, empresa: { id: empresaData.id }, planoEscolhidoId: empresaData.plano_id || null, resgatesDaEmpresa: [], agora: new Date(), manual: false });
          if (aval.ok && planoRow) {
            const efeito = aplicarPromocao({ promocao, precoMensalidade: Number(planoRow.preco_mensal), valorImplantacao: planoRow.valor_implantacao != null ? Number(planoRow.valor_implantacao) : null });
            if (efeito.ok) {
              const resgate = montarResgate({ promocao, codigoRegistro: cod, empresa: { id: empresaData.id }, aplicadoPor: null, manual: false, efeito, motivo: 'cadastro', precoOriginal: Number(planoRow.preco_mensal) });
              await supabase.from('promocao_resgates').insert(resgate); // fatura_id NULL = pendente
              // Contadores de uso (best-effort).
              await supabase.from('promocoes').update({ usos_total: (Number(promocao.usos_total) || 0) + 1 }).eq('id', promocao.id);
              if (cod.limite_usos != null) await supabase.from('promocao_codigos').update({ usos: (Number(cod.usos) || 0) + 1 }).eq('id', cod.id);
              promocao_aplicada = { tipo: promocao.tipo, campanha: promocao.nome, preco_promocional: efeito.mensalidade_final, implantacao_promocional: efeito.implantacao_final };
            }
          }
        }
      } catch (promoErr) {
        console.error('[registerEmpresa] promo (não-fatal):', promoErr.message);
      }
    }

    // Dispara o e-mail de confirmação (não-fatal) e sinaliza pendência ao cliente.
    // Cadastro publico nao cria contrato comercial; contrato nasce apenas na aquisicao explicita.

    await enviarConfirmacaoEmail(email);
    monitorarAuth({ tipo: 'cadastro_pendente_confirmacao', email, usuarioId: authData.user.id, empresaId: empresaData.id, clientType: clientTypeAuth(req), detalhe: 'Cadastro de empresa aguardando confirmação de e-mail.', req });

    res.status(201).json({
      message: 'Cadastro realizado com sucesso!',
      empresa_id: empresaData.id,
      email_confirmacao_pendente: true,
      promocao_aplicada,
      contratacao: null,
    });
  } catch (err) {
    console.error('Erro no register-empresa:', err);
    const comp = !cadastroConcluido && (uidCriado || empresaCriadaId)
      ? await compensarIdentidade(supabase, {
        contexto: 'registerEmpresa', uid: uidCriado,
        tabelas: uidCriado ? ['usuarios'] : [], empresaId: empresaCriadaId,
        empresaCriadaNestaRequisicao: Boolean(empresaCriadaId),
      })
      : null;
    res.status(500).json(corpoFalhaCadastro('Erro ao realizar cadastro.', comp));
  }
};


// Entrada do motorista vinculado pelo código da empresa (cadastro prévio
// feito pela empresa). Passo 1: validar código e identificar a empresa.
exports.validarCodigoMotorista = async (req, res) => {
  noStoreAuth(res);
  try {
    const r = await motoristaCodigoService.validarCodigoEmpresa(supabase, req.body.codigo_convite);
    if (!r.ok) {
      monitorarAuth({ tipo: 'codigo_empresa_falha', clientType: clientTypeAuth(req), detalhe: 'Código da empresa recusado na validação.', req });
      return res.status(r.status).json({ message: r.message });
    }
    return res.status(200).json({ empresa_nome: r.empresa_nome });
  } catch (error) {
    console.error('[validarCodigoMotorista] Erro:', error.message || error);
    return res.status(500).json({ message: 'Erro ao validar o código. Tente novamente.' });
  }
};

// Passo 2: reivindicar o cadastro prévio (código + e-mail + CPF) e definir
// a senha do motorista, sem duplicar conta.
exports.reivindicarMotorista = async (req, res) => {
  noStoreAuth(res);
  try {
    const r = await motoristaCodigoService.reivindicarMotorista(supabase, req.body, notificacaoService);
    if (!r.ok) {
      monitorarAuth({ tipo: 'codigo_empresa_falha', email: req.body && req.body.email, clientType: clientTypeAuth(req), detalhe: 'Vínculo por código da empresa recusado.', req });
      return res.status(r.status).json({ message: r.message, code: r.codigo || null });
    }
    return res.status(200).json({
      message: 'Vínculo concluído. Faça login com seu e-mail e a senha que você definiu.',
      empresa_nome: r.empresa_nome,
      nome: r.nome,
    });
  } catch (error) {
    console.error('[reivindicarMotorista] Erro:', error.message || error);
    return res.status(500).json({ message: 'Erro ao concluir o vínculo. Tente novamente.' });
  }
};
