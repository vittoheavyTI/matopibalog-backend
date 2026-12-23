'use strict';

// Monitoramento de autenticação (Saúde da Operação, exclusivo super-admin):
// cadastro aguardando confirmação de e-mail, login barrado por e-mail não
// confirmado, falhas de login e pedidos de reenvio/recuperação viram evento
// visível para contato imediato e liberação da conta — antes de o motorista
// desistir ou ligar para o suporte.
//
// Privacidade/anti-spam:
// - Nunca grava senha, token ou código. E-mail fica só mascarado + hash
//   (para agrupar); nome/e-mail/telefone de contato vêm de `usuarios` na
//   leitura, e só para o super-admin (rota já é somenteSuperAdmin).
// - Falha de login de e-mail desconhecido não identifica ninguém: só
//   máscara/hash. Respostas ao cliente seguem genéricas (anti-enumeração).
// - Alerta no sino só para evento acionável (pendência de confirmação) com
//   dedupe diário por pessoa/tipo, e falha de login repetida só ao cruzar
//   o limiar — nunca um aviso por tentativa.
// - Fail-open: registrar nunca derruba nem atrasa login/cadastro.

const crypto = require('crypto');

const TIPOS = new Set([
  'cadastro_pendente_confirmacao',
  'login_email_nao_confirmado',
  'login_falha',
  'login_conta_inativa',
  'login_perfil_incompleto',
  'login_motorista_painel',
  'reenvio_confirmacao',
  'esqueceu_senha',
  'codigo_empresa_falha',
  'confirmacao_liberada_manual',
]);

const ACIONAVEIS = new Set(['cadastro_pendente_confirmacao', 'login_email_nao_confirmado']);
const LIMIAR_FALHAS_LOGIN = 5;
const JANELA_FALHAS_MS = 15 * 60 * 1000;

function normalizarEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function hashEmail(email) {
  const norm = normalizarEmail(email);
  if (!norm) return null;
  return crypto.createHash('sha256').update(`auth-monitor:${norm}`).digest('hex').slice(0, 32);
}

function mascararEmail(email) {
  const norm = normalizarEmail(email);
  const arroba = norm.indexOf('@');
  if (arroba < 1) return null;
  const local = norm.slice(0, arroba);
  const dominio = norm.slice(arroba + 1);
  const visivel = local.slice(0, Math.min(2, local.length));
  return `${visivel}${'*'.repeat(Math.max(3, local.length - visivel.length))}@${dominio}`;
}

function hashIp(ip) {
  const valor = String(ip || '').trim();
  if (!valor) return null;
  return crypto.createHash('sha256').update(`auth-monitor-ip:${valor}`).digest('hex').slice(0, 32);
}

function ipDaRequisicao(req) {
  if (!req) return null;
  const forwarded = req.headers && req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || null;
}

function montarEvento(entrada = {}) {
  const tipo = TIPOS.has(entrada.tipo) ? entrada.tipo : null;
  if (!tipo) return null;
  const req = entrada.req || null;
  return {
    tipo,
    severidade: ACIONAVEIS.has(tipo) ? 'alta' : (tipo === 'login_falha' ? 'media' : 'baixa'),
    email_hash: hashEmail(entrada.email),
    email_mascarado: mascararEmail(entrada.email),
    usuario_id: entrada.usuarioId || null,
    empresa_id: entrada.empresaId || null,
    client_type: entrada.clientType ? String(entrada.clientType).slice(0, 20) : null,
    detalhe: entrada.detalhe ? String(entrada.detalhe).slice(0, 300) : null,
    ip_hash: hashIp(ipDaRequisicao(req)),
    user_agent: req && req.headers ? String(req.headers['user-agent'] || '').slice(0, 200) || null : null,
    status: tipo === 'confirmacao_liberada_manual' ? 'resolvido' : 'aberto',
  };
}

async function notificarSuperAdmins(evento, deps = {}) {
  try {
    const client = deps.supabase || null;
    if (!client) return { notificadas: 0 };
    const agora = deps.agora || Date.now();
    const dia = new Date(agora).toISOString().slice(0, 10);
    const dedupe = `auth-monitor:${evento.tipo}:${evento.email_hash || evento.usuario_id || 'sem-id'}:${dia}`;
    const titulos = {
      cadastro_pendente_confirmacao: 'Cadastro aguardando confirmação de e-mail',
      login_email_nao_confirmado: 'Login barrado: e-mail não confirmado',
      login_falha: 'Falhas repetidas de login',
    };
    const dados = {
      tipo: 'sistema',
      titulo: titulos[evento.tipo] || 'Evento de autenticação',
      mensagem: `${evento.email_mascarado || 'Conta sem e-mail identificado'} — abra a Saúde da Operação para contatar e liberar.`.slice(0, 300),
      entidade_tipo: 'auth_monitor_event',
      entidade_id: deps.eventoId || null,
      metadata: { link: '/saude-operacao', modulo: 'observabilidade', auth_tipo: evento.tipo },
      dedupe_key: dedupe,
      severity: 'S2',
      requires_ack: true,
    };
    const { data: supers } = await client.from('usuarios').select('id')
      .eq('is_super_admin', true).eq('status', 'ativo').limit(20);
    if (!supers || supers.length === 0) return { notificadas: 0 };
    const notificar = deps.notificar || require('./notificacaoService').criarParaUsuario;
    let enviadas = 0;
    for (const u of supers) {
      const r = await notificar(u.id, { ...dados, empresa_id: evento.empresa_id || null });
      if (r) enviadas += 1;
    }
    return { notificadas: enviadas };
  } catch (_) {
    return { notificadas: 0 };
  }
}

// Registra o evento. Nunca lança. `deps` permite injeção em teste.
async function registrarEventoAuth(entrada, deps = {}) {
  const evento = montarEvento(entrada);
  if (!evento) return { registrado: false, motivo: 'tipo_invalido' };
  try {
    // Cliente sempre injetado por quem chama (controller/rota já têm o
    // supabase): nunca require config/supabase aqui — sem env ele encerra
    // o processo e derrubaria login/teste. Sem cliente, fail-open.
    const client = deps.supabase || entrada.supabase || null;
    if (!client) return { registrado: false, motivo: 'sem_cliente', evento };

    // Vincula à conta existente (contato na leitura) sem revelar nada ao
    // cliente: a resposta pública continua genérica.
    if (!evento.usuario_id && entrada.email) {
      try {
        const { data } = await client.from('usuarios')
          .select('id, empresa_id').eq('email', normalizarEmail(entrada.email)).maybeSingle();
        if (data) {
          evento.usuario_id = data.id;
          evento.empresa_id = evento.empresa_id || data.empresa_id || null;
        }
      } catch (_) { /* vínculo é best-effort */ }
    }

    const { data, error } = await client
      .from('auth_monitor_events')
      .insert(evento)
      .select('id, created_at')
      .single();
    if (error) throw error;

    let alerta = null;
    if (ACIONAVEIS.has(evento.tipo)) {
      alerta = await notificarSuperAdmins(evento, { ...deps, supabase: client, eventoId: data && data.id });
    } else if (evento.tipo === 'login_falha' && evento.email_hash) {
      // Só avisa ao cruzar o limiar na janela (e depois a cada 20): tentativa
      // isolada é ruído/erro de digitação, repetição pode ser conta travada
      // ou ataque — nos dois casos o super-admin precisa saber.
      try {
        const desde = new Date((deps.agora || Date.now()) - JANELA_FALHAS_MS).toISOString();
        const { count } = await client.from('auth_monitor_events')
          .select('id', { count: 'exact', head: true })
          .eq('tipo', 'login_falha').eq('email_hash', evento.email_hash).gte('created_at', desde);
        if (count === LIMIAR_FALHAS_LOGIN || (count > LIMIAR_FALHAS_LOGIN && count % 20 === 0)) {
          alerta = await notificarSuperAdmins(evento, { ...deps, supabase: client, eventoId: data && data.id });
        }
      } catch (_) { /* contagem é best-effort */ }
    }
    return { registrado: true, id: data && data.id, evento, alerta };
  } catch (err) {
    // Tabela ausente (migration 112 pendente) ou falha de infra: login e
    // cadastro seguem normalmente, sem falso positivo de monitoramento.
    return { registrado: false, motivo: err && err.message, evento };
  }
}

// Agrupa por pessoa/tipo/status para a fila não virar uma linha por tentativa.
function agruparEventosAuth(lista = []) {
  const grupos = new Map();
  for (const ev of lista) {
    const chave = `${ev.tipo}|${ev.email_hash || ev.usuario_id || ev.id}|${ev.status}`;
    const g = grupos.get(chave);
    if (!g) {
      grupos.set(chave, { ...ev, ocorrencias: 1, primeira_em: ev.created_at, ultima_em: ev.created_at });
      continue;
    }
    g.ocorrencias += 1;
    if (ev.created_at < g.primeira_em) g.primeira_em = ev.created_at;
    if (ev.created_at > g.ultima_em) {
      g.ultima_em = ev.created_at;
      g.id = ev.id; // ação (contatar/resolver/liberar) mira a ocorrência mais recente
      g.usuario_id = g.usuario_id || ev.usuario_id;
      g.empresa_id = g.empresa_id || ev.empresa_id;
    }
  }
  return [...grupos.values()].sort((a, b) => String(b.ultima_em).localeCompare(String(a.ultima_em)));
}

// Reenvio da confirmação para a conta do evento (ação do super-admin na
// Saúde da Operação). E-mail vem do cadastro no servidor, nunca do cliente.
// Motorista pré-cadastrado recebe o código próprio de 6 números (o que o app
// pede); os demais, o link do resend signup, que preserva a senha definida.
async function reenviarConfirmacaoPara(email, deps = {}) {
  const destino = normalizarEmail(email);
  if (!destino) return { enviado: false, motivo: 'sem_email' };
  const usuario = deps.usuario || null;
  if (deps.supabase && usuario && usuario.tipo === 'motorista' && usuario.senha_temporaria === true) {
    try {
      const { enviarCodigoValidacaoMotorista } = require('./motoristaCadastroEmailService');
      const r = await enviarCodigoValidacaoMotorista(deps.supabase, destino, deps.codigoDeps || {});
      if (r.enviado) return { enviado: true, canal: 'codigo' };
      // Sem código próprio, cai para o link abaixo: confirmar pelo link
      // também libera a reivindicação, melhor que deixar o motorista travado.
    } catch (_) { /* fallback para o link */ }
  }
  try {
    let anon = deps.supabaseAnon || null;
    if (!anon) {
      if (!process.env.SUPABASE_ANON_KEY) return { enviado: false, motivo: 'sem_chave_anon' };
      const { createClient } = require('@supabase/supabase-js');
      anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    const redirectTo = `${process.env.FRONTEND_URL || 'https://matopibalog.com.br'}/confirmado`;
    const { error } = await anon.auth.resend({ type: 'signup', email: destino, options: { emailRedirectTo: redirectTo } });
    if (error) return { enviado: false, motivo: error.message };
    return { enviado: true, canal: 'link' };
  } catch (err) {
    return { enviado: false, motivo: err && err.message };
  }
}

// Liberação manual da confirmação (super-admin, após contato e conferência
// de identidade fora do sistema): confirma o e-mail no Auth. Auditada na rota.
async function liberarConfirmacao(usuarioId, deps = {}) {
  if (!usuarioId) return { liberado: false, motivo: 'sem_usuario' };
  try {
    const client = deps.supabase || null;
    if (!client) return { liberado: false, motivo: 'sem_cliente' };
    const { error } = await client.auth.admin.updateUserById(usuarioId, { email_confirm: true });
    if (error) return { liberado: false, motivo: error.message };
    return { liberado: true };
  } catch (err) {
    return { liberado: false, motivo: err && err.message };
  }
}

module.exports = {
  reenviarConfirmacaoPara,
  liberarConfirmacao,
  TIPOS,
  ACIONAVEIS,
  LIMIAR_FALHAS_LOGIN,
  normalizarEmail,
  hashEmail,
  mascararEmail,
  montarEvento,
  registrarEventoAuth,
  agruparEventosAuth,
  notificarSuperAdmins,
};
