// backend/services/auth/sessionService.js — serviço de sessões (SEC-1).
//
// INDEPENDENTE de Express e de transporte. Recebe supabase (service_role) + cfg
// validada + auditor injetados. Orquestra crypto + RPCs 062 + erros de domínio.
// O refresh ABERTO só sai dentro de um RefreshDelivery (não serializável/logável),
// entregue ao ADAPTER de transporte — nunca em objetos genéricos/logs.

const util = require('util');
const crypto = require('./authCrypto');
const E = require('./authErrors');
const { comCacheAutoridade, invalidarCacheAutoridade } = require('../permissions/authorityCache');

// Envelope do refresh aberto: valor NÃO-enumerável; toJSON/inspect redigem.
class RefreshDelivery {
  constructor(token, expiresAt) {
    Object.defineProperty(this, '_token', { value: token, enumerable: false, writable: false });
    this.expiresAt = expiresAt;
  }
  reveal() { return this._token; }            // o adapter chama para setar cookie/body móvel
  toJSON() { return { refresh: '[REDACTED]', expiresAt: this.expiresAt }; }
  toString() { return '[RefreshDelivery REDACTED]'; }
  [util.inspect.custom]() { return '[RefreshDelivery REDACTED]'; }
}

function segundosDepois(n) { return new Date(Date.now() + n * 1000); }
function menorDataIso(a, b) {
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  return new Date(Math.min(ta, tb)).toISOString();
}

const STATUS_USUARIO_AUTENTICAVEL = new Set(['ativo']);

// Timeout fail-fast das leituras de autoridade: sem ele, um Supabase
// pendurado segura a requisição por minutos. 2s ≈ várias vezes o RTT típico
// (centenas de ms); o desfecho é o mesmo 503 fail-closed, só antes.
// AUTH_DB_TIMEOUT_MS permite ajustar (clamp 1–10s) sem deploy de código.
// Incidente 2026-12-15 22:51: um soluço único do Supabase estourou o timeout
// de 3s e virou 503 em /notificacoes/nao-lidas/count. A validação de sessão
// é leitura idempotente: um retry curto após falha de dependência absorve o
// soluço transitório sem afrouxar o fail-closed (persistindo, continua 503).
function timeoutAuthMs() {
  const bruto = Number(process.env.AUTH_DB_TIMEOUT_MS);
  if (!Number.isFinite(bruto) || bruto <= 0) return 2000;
  return Math.min(10000, Math.max(1000, bruto));
}
function comTimeoutAuth(query) {
  if (query && typeof query.abortSignal === 'function' && typeof AbortSignal !== 'undefined'
    && typeof AbortSignal.timeout === 'function') {
    return query.abortSignal(AbortSignal.timeout(timeoutAuthMs()));
  }
  return query;
}
const WEB_IDLE_TTL_SECONDS = 1800;

function obterIdleTtlSegundosParaCliente(clientType, cfg) {
  if (clientType === 'web') {
    return cfg?.webIdleTtlSeconds ?? WEB_IDLE_TTL_SECONDS;
  }
  return cfg?.refreshIdleTtlSeconds;
}

function calcularPrazoEfetivoIdle(sess, cfg) {
  if (!sess) return null;
  if (sess.client_type === 'web') {
    const webTtl = cfg?.webIdleTtlSeconds ?? WEB_IDLE_TTL_SECONDS;
    if (!sess.last_activity_at) {
      return sess.idle_expires_at || null;
    }
    const tAtividade = new Date(sess.last_activity_at).getTime();
    if (Number.isNaN(tAtividade)) return null;
    const deadlineAtividadeIso = new Date(tAtividade + webTtl * 1000).toISOString();
    return sess.idle_expires_at ? menorDataIso(sess.idle_expires_at, deadlineAtividadeIso) : deadlineAtividadeIso;
  }
  return sess.idle_expires_at;
}

/**
 * Factory. deps: { supabase (service_role), cfg (authConfig validada), auditar(evento) }.
 * `auditar` é opcional (login/logout auditados fora da RPC); rotação/reuse já são
 * auditados atomicamente pela RPC 062/087.
 */
function criarSessionService({ supabase, cfg, auditar = async () => {}, authorityCache = false }) {
  if (!supabase) throw new Error('supabase obrigatório');
  if (!cfg) throw new Error('cfg obrigatório');

  const atividadeDisparadaEm = new Map(); // sid -> ms (evita update repetido no hit do cache)

  function assinarAccessDaSessao({ session_id, usuario_id, role, is_super_admin }) {
    return crypto.assinarAccessToken({ uid: usuario_id, sid: session_id, role: role ?? null, isSuperAdmin: !!is_super_admin }, cfg);
  }

  /**
   * Cria sessão + 1º refresh (atômico via RPC). Retorna { accessToken, refreshDelivery,
   * session }. `role/is_super_admin` vêm do login (autoridade do banco), só para
   * assinar o access; a validação por request re-consulta o banco.
   */
  async function criarSessao({ usuario_id, empresa_id = null, client_type, device_id = null, device_label = null, role = null, is_super_admin = false, ip_hash = null, user_agent = null, created_by = null }) {
    const pepper = cfg.getPepper();
    if (!pepper) throw new E.SessionDependencyUnavailable('pepper ausente (sessões habilitadas sem pepper)');
    const refreshToken = crypto.gerarRefreshToken();
    const refreshHash = crypto.hashRefreshToken(refreshToken, pepper);
    const familyId = crypto.gerarJti();
    const absoluteExpires = segundosDepois(cfg.refreshAbsoluteTtlSeconds);
    const ttlIdle = obterIdleTtlSegundosParaCliente(client_type, cfg);
    const idleExpiresIso = menorDataIso(segundosDepois(ttlIdle), absoluteExpires);
    // O refresh expira junto com o teto absoluto; o idle é aplicado na sessão.
    const refreshExpires = absoluteExpires;

    const { data, error } = await supabase.rpc('criar_sessao_auth', {
      p_usuario_id: usuario_id, p_empresa_id: empresa_id, p_client_type: client_type,
      p_device_id: device_id, p_device_label: device_label, p_refresh_family_id: familyId,
      p_refresh_token_hash: refreshHash, p_refresh_expires_at: refreshExpires.toISOString(),
      p_idle_expires_at: idleExpiresIso, p_absolute_expires_at: absoluteExpires.toISOString(),
      p_ip_hash: ip_hash, p_user_agent: user_agent, p_created_by: created_by,
    });
    if (error) throw new E.SessionDependencyUnavailable(error.message || 'erro ao criar sessão');
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.session_id) throw new E.SessionDependencyUnavailable('RPC não retornou sessão');

    const accessToken = assinarAccessDaSessao({ session_id: row.session_id, usuario_id, role, is_super_admin });
    return {
      accessToken,
      refreshDelivery: new RefreshDelivery(refreshToken, absoluteExpires.toISOString()),
      session: { id: row.session_id, family_id: row.refresh_family_id },
    };
  }

  /**
   * Rotaciona o refresh apresentado. Mapeia o resultado estruturado da RPC:
   *   ok → { accessToken, refreshDelivery }; demais → lança erro de domínio.
   */
  async function rotacionarRefresh({ refreshToken, request_id = null, origin = null, client_type = null }) {
    const pepper = cfg.getPepper();
    if (!pepper) throw new E.SessionDependencyUnavailable('pepper ausente');
    const apresentadoHash = crypto.hashRefreshToken(refreshToken, pepper);
    const novoToken = crypto.gerarRefreshToken();
    const novoHash = crypto.hashRefreshToken(novoToken, pepper);
    const absoluteExpires = segundosDepois(cfg.refreshAbsoluteTtlSeconds);
    // Idle por cliente: web desliza 30min a partir da atividade (renovação
    // proativa do painel conta como atividade); mobile usa o TTL configurado.
    const novoIdle = segundosDepois(obterIdleTtlSegundosParaCliente(client_type, cfg));

    let data, error;
    try {
      ({ data, error } = await supabase.rpc('rotacionar_refresh_token', {
        p_apresentado_hash: apresentadoHash, p_novo_token_hash: novoHash,
        p_novo_expires_at: absoluteExpires.toISOString(), p_novo_idle_expires_at: novoIdle.toISOString(),
        p_request_id: request_id, p_origin: origin, p_grace_seconds: cfg.refreshReuseGraceSeconds,
      }));
    } catch (e) {
      throw new E.SessionDependencyUnavailable(e.message || 'erro de infraestrutura na rotação');
    }
    if (error) throw new E.SessionDependencyUnavailable(error.message || 'erro na rotação');
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new E.SessionDependencyUnavailable('RPC de rotação não retornou linha');

    const erro = E.erroDeResultadoRotacao(row.resultado, `rotacao ${row.resultado}`);
    if (erro) throw erro;

    const expiresAtEfetivo = row.novo_expires_at || absoluteExpires.toISOString();
    const accessToken = assinarAccessDaSessao({ session_id: row.session_id, usuario_id: row.usuario_id, role: row.role, is_super_admin: row.is_super_admin });
    return {
      accessToken,
      refreshDelivery: new RefreshDelivery(novoToken, expiresAtEfetivo),
      session: { id: row.session_id },
    };
  }

  /**
   * Valida a sessão de um ACCESS token (para o middleware). Fail-CLOSED: qualquer
   * indisponibilidade de infraestrutura → SessionDependencyUnavailable (503), nunca
   * fallback legado nem "válido". Atualiza atividade com throttle (server-side).
   * Retorna dados atuais do banco (fonte de autoridade), NÃO os claims do token.
   */
  async function validarSessaoParaAcessoSemCache({ sid, uid }) {
    if (!sid) throw new E.SessionInvalid('sid ausente');
    // Sessão e usuário são independentes depois da assinatura: o uid já veio
    // verificado do access token e a igualdade sessão×uid×usuário continua
    // conferida abaixo. Em série eram 2 round-trips em TODA requisição.
    let sess, erroSess, user, erroUser;
    try {
      const [resSess, resUser] = await Promise.all([
        comTimeoutAuth(supabase
          .from('auth_sessions')
          .select('id, usuario_id, empresa_id, client_type, revoked_at, idle_expires_at, absolute_expires_at, last_activity_at')
          .eq('id', sid).maybeSingle()),
        uid
          ? comTimeoutAuth(supabase
            .from('usuarios')
            .select('id, tipo, status, is_super_admin, empresa_id, senha_temporaria, permission_template_id, permissoes, empresas!usuarios_empresa_id_fkey(tipo)')
            .eq('id', uid).maybeSingle())
          : Promise.resolve({ data: null, error: null }),
      ]);
      ({ data: sess, error: erroSess } = resSess);
      ({ data: user, error: erroUser } = resUser);
    } catch (e) {
      throw new E.SessionDependencyUnavailable(e.message);
    }
    if (erroSess) throw new E.SessionDependencyUnavailable(erroSess.message);
    if (!sess) throw new E.SessionNotFound(`sid ${sid}`);
    if (uid && String(sess.usuario_id) !== String(uid)) throw new E.SessionInvalid('uid do token difere da sessão');
    const agora = Date.now();
    if (sess.revoked_at) throw new E.SessionRevoked();
    if (new Date(sess.absolute_expires_at).getTime() <= agora) throw new E.SessionAbsoluteExpired();

    const prazoEfetivoIdle = calcularPrazoEfetivoIdle(sess, cfg);
    if (!prazoEfetivoIdle || new Date(prazoEfetivoIdle).getTime() <= agora) {
      throw new E.SessionIdleExpired();
    }

    // Usuário ATUAL do banco (autoridade de papel/tenant), não os claims do token.
    if (!uid) {
      try {
        ({ data: user, error: erroUser } = await comTimeoutAuth(supabase
          .from('usuarios')
          .select('id, tipo, status, is_super_admin, empresa_id, senha_temporaria, permission_template_id, permissoes, empresas!usuarios_empresa_id_fkey(tipo)')
          .eq('id', sess.usuario_id).maybeSingle()));
      } catch (e) {
        throw new E.SessionDependencyUnavailable(e.message);
      }
    }
    if (erroUser) throw new E.SessionDependencyUnavailable(erroUser.message);
    if (!user || String(user.id) !== String(sess.usuario_id)) throw new E.SessionInvalid('usuário da sessão inexistente');
    if (!STATUS_USUARIO_AUTENTICAVEL.has(String(user.status || '').toLowerCase())) {
      throw new E.SessionRevoked(`usuario_status_${user.status || 'ausente'}`);
    }

    // Best-effort de verdade: NÃO aguardar. Idle/absoluto já foram checados
    // acima sobre os valores gravados e o update é condicional atômico
    // (não reativa revogada, clampa no absoluto); aguardar só somava um RTT
    // à primeira requisição após o throttle — e a TODAS se o update falhasse.
    atualizarAtividadeThrottled(sess).catch(() => {});

    return {
      uid: user.id,
      sid: sess.id,
      role: user.tipo,
      is_super_admin: user.is_super_admin === true,
      empresa_id: user.empresa_id,        // autoridade do banco (tenant.js segue no legado)
      client_type: sess.client_type,
      senha_temporaria: user.senha_temporaria === true,
      // Perfil já lido nesta validação: tenant/permissões/escopo reusam sem
      // reler `usuarios` na mesma requisição (latência 2026-12-15).
      _empresa_autoritativa: true,
      _status: user.status,
      _permission_template_id: user.permission_template_id || null,
      _permissoes: user.permissoes || null,
      _empresa_tipo: (Array.isArray(user.empresas) ? user.empresas[0]?.tipo : user.empresas?.tipo) || null,
      // Prazos para o hit do cache conferir expiração sem reler o banco;
      // removido antes de entregar ao middleware.
      _prazos_sessao: {
        id: sess.id, client_type: sess.client_type,
        last_activity_at: sess.last_activity_at,
        idle_expires_at: sess.idle_expires_at,
        absolute_expires_at: sess.absolute_expires_at,
      },
    };
  }

  /**
   * Cache de autoridade (TTL curto, decisão do dono 2026-12-15): só na
   * fiação de produção (authorityCache=true). O hit continua conferindo
   * expiração absoluta/idle a cada requisição sobre os prazos gravados;
   * revogação feita neste processo invalida na hora, e qualquer escrita
   * HTTP bem-sucedida derruba o cache (server.js). Erro nunca é cacheado.
   */
  // Um retry curto só para falha de dependência (leitura idempotente):
  // soluço transitório do Supabase não vira 503 para o usuário; falha
  // persistente continua fail-closed no segundo erro. Erros de domínio
  // (revogada, expirada, inválida) nunca são repetidos.
  async function validarComRetry({ sid, uid }) {
    try {
      return await validarSessaoParaAcessoSemCache({ sid, uid });
    } catch (e) {
      if (!(e instanceof E.SessionDependencyUnavailable)) throw e;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return validarSessaoParaAcessoSemCache({ sid, uid });
    }
  }

  async function validarSessaoParaAcesso({ sid, uid }) {
    if (!authorityCache || !sid) {
      const direto = await validarComRetry({ sid, uid });
      delete direto._prazos_sessao;
      return direto;
    }
    const chave = `sessao:${sid}:${uid || ''}`;
    const pacote = await comCacheAutoridade(chave, async () => {
      const resultado = await validarComRetry({ sid, uid });
      return { resultado, prazos: resultado._prazos_sessao || null };
    });
    const agora = Date.now();
    const prazos = pacote.prazos;
    if (prazos) {
      if (new Date(prazos.absolute_expires_at).getTime() <= agora) throw new E.SessionAbsoluteExpired();
      const prazoIdle = calcularPrazoEfetivoIdle(prazos, cfg);
      if (!prazoIdle || new Date(prazoIdle).getTime() <= agora) throw new E.SessionIdleExpired();
      // Atividade desliza igual ao caminho sem cache (throttle + update
      // condicional atômico que não reativa revogada).
      const ultimoDisparo = atividadeDisparadaEm.get(prazos.id) || 0;
      if (agora - ultimoDisparo >= (cfg.sessionActivityThrottleSeconds || 60) * 1000) {
        atividadeDisparadaEm.set(prazos.id, agora);
        if (atividadeDisparadaEm.size > 2000) atividadeDisparadaEm.delete(atividadeDisparadaEm.keys().next().value);
        atualizarAtividadeThrottled(prazos).catch(() => {});
      }
    }
    const resultado = { ...pacote.resultado };
    delete resultado._prazos_sessao;
    return resultado;
  }

  /** Atualiza last_activity só se passou do throttle; desliza idle; nunca prorroga absoluto. */
  async function atualizarAtividadeThrottled(sess) {
    const throttle = cfg.sessionActivityThrottleSeconds;
    const ultima = new Date(sess.last_activity_at).getTime();
    if (Date.now() - ultima < throttle * 1000) return { atualizado: false };
    const agoraIso = new Date().toISOString();
    const ttlIdle = obterIdleTtlSegundosParaCliente(sess.client_type, cfg);
    const novoIdleIso = menorDataIso(segundosDepois(ttlIdle), sess.absolute_expires_at);
    // Update condicional atômico: só vence uma escrita concorrente; não reativa
    // sessão revogada/expirada (WHERE revoked_at IS NULL e last_activity antiga).
    const corteIso = new Date(Date.now() - throttle * 1000).toISOString();
    const { data } = await supabase
      .from('auth_sessions')
      .update({ last_activity_at: agoraIso, idle_expires_at: novoIdleIso, updated_at: agoraIso })
      .eq('id', sess.id).is('revoked_at', null).lt('last_activity_at', corteIso)
      .select('id');
    return { atualizado: Array.isArray(data) && data.length > 0 };
  }

  async function revogarSessao(sid, motivo = 'logout') {
    invalidarCacheAutoridade();
    const { data, error } = await supabase.rpc('revogar_sessao_auth', {
      p_session_id: sid,
      p_motivo: motivo,
      p_actor_usuario_id: null,
      p_request_id: null,
      p_origin: null,
    });
    if (error) throw new E.SessionDependencyUnavailable(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, revogou: !!(row && row.revogada) };
  }

  async function revogarTodasDoUsuario(uid, motivo = 'logout_global') {
    invalidarCacheAutoridade();
    const { data, error } = await supabase.rpc('revogar_sessoes_usuario', {
      p_usuario_id: uid,
      p_motivo: motivo,
      p_actor_usuario_id: uid,
      p_request_id: null,
      p_origin: null,
    });
    if (error) throw new E.SessionDependencyUnavailable(error.message);
    return { ok: true, revogadas: Number(data || 0) };
  }

  /**
   * Revoga as OUTRAS sessões do usuário, preservando a sessão atual.
   * Troca de senha feita pelo próprio usuário autenticado não pode derrubar
   * a sessão que acabou de trocar: o app segue direto para os termos
   * pendentes e, com a sessão revogada, o GET /termos/pendentes respondia
   * 401 e a tela culpava a conexão (incidente 2026-12-22). As demais
   * sessões continuam revogadas por segurança.
   */
  async function revogarOutrasDoUsuario(uid, sidAtual, motivo = 'senha_alterada') {
    invalidarCacheAutoridade();
    // Sem sid identificável, preservar a sessão atual vale mais que revogar
    // às cegas: revogar todas derrubava quem acabou de trocar a senha.
    if (!sidAtual) return { ok: true, revogadas: 0, preservada: null, skipped: true };
    const { data: ativas, error } = await supabase
      .from('auth_sessions')
      .select('id')
      .eq('usuario_id', uid)
      .is('revoked_at', null)
      .neq('id', sidAtual);
    if (error) throw new E.SessionDependencyUnavailable(error.message);
    let revogadas = 0;
    for (const sessao of ativas || []) {
      const r = await revogarSessao(sessao.id, motivo);
      if (r.revogou) revogadas += 1;
    }
    return { ok: true, revogadas, preservada: sidAtual };
  }

  /** Revoga UMA sessão do PRÓPRIO usuário (impede tenant/usuário alheio). */
  async function revogarUmaDoUsuario(uid, sid, motivo = 'revogacao_usuario') {
    invalidarCacheAutoridade();
    const { data: existente, error: erroBusca } = await supabase.from('auth_sessions')
      .select('id, usuario_id, revoked_at').eq('id', sid).maybeSingle();
    if (erroBusca) throw new E.SessionDependencyUnavailable(erroBusca.message);
    if (!existente) return { ok: false, revogou: false, motivo: 'not_found' };
    if (String(existente.usuario_id) !== String(uid)) throw new E.SessionForbidden('sessao de outro usuario');
    if (existente.revoked_at) return { ok: true, revogou: false, motivo: 'already_revoked' };

    const { data, error } = await supabase.rpc('revogar_sessao_auth', {
      p_session_id: sid,
      p_motivo: motivo,
      p_actor_usuario_id: uid,
      p_request_id: null,
      p_origin: null,
    });
    if (error) throw new E.SessionDependencyUnavailable(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, revogou: !!(row && row.revogada) };
  }

  async function listarSessoesDoUsuario(uid) {
    const { data, error } = await supabase.from('auth_sessions')
      .select('id, client_type, device_label, created_at, last_activity_at, idle_expires_at, absolute_expires_at, revoked_at')
      .eq('usuario_id', uid).order('last_activity_at', { ascending: false });
    if (error) throw new E.SessionDependencyUnavailable(error.message);
    // Sanitizado: nunca token/hash/ip_hash completo. (ip_hash já é mascarado; ainda assim omitido.)
    return (data || []).map((s) => ({
      id: s.id, client_type: s.client_type, device_label: s.device_label,
      created_at: s.created_at, last_activity_at: s.last_activity_at,
      expira_em: calcularPrazoEfetivoIdle(s, cfg), revogada: !!s.revoked_at,
    }));
  }

  return {
    criarSessao, rotacionarRefresh, validarSessaoParaAcesso, atualizarAtividadeThrottled,
    revogarSessao, revogarTodasDoUsuario, revogarOutrasDoUsuario, revogarUmaDoUsuario, listarSessoesDoUsuario,
    RefreshDelivery,
  };
}

module.exports = { criarSessionService, RefreshDelivery, calcularPrazoEfetivoIdle, WEB_IDLE_TTL_SECONDS };
