'use strict';
// Conversas QR de suporte embutido no backend (piloto 2026-12-16).
// Somente canal de suporte: cliente/campanha ficam bloqueados ate a VPS.
// Riscos assumidos e mitigados aqui:
// - deploy com duas instancias: lease no banco, so a dona abre o socket;
// - filesystem efemero: auth Baileys por registro no Supabase, AES-256-GCM;
// - restart: reconecta sozinho apenas se ja havia sessao registrada;
// - memoria: sem historico completo, sem preview, caches pequenos;
// - protocolo nao oficial: backoff, pausa em restricao e kill-switch;
// - logs: somente codigos/status, nunca QR, telefone, corpo ou sessao.
const crypto = require('crypto');
const QRCode = require('qrcode');
const supabasePadrao = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY ? require('../config/supabase') : null;
const d = require('./conversasDomain');

const OWNER = `${process.pid}-${crypto.randomUUID()}`;
const LEASE_SECONDS = 45;
const HEARTBEAT_MS = 15000;

function inteiroEnv(nome, padrao, min, max) {
  const n = Number(process.env[nome]);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
function qrHabilitadoEnv() {
  return String(process.env.CONVERSAS_QR_ENABLED || 'true').toLowerCase() !== 'false';
}
function chaveCriptografia(canalId) {
  const material = process.env.CONVERSAS_QR_ENCRYPTION_KEY || process.env.JWT_SECRET || '';
  if (material.length < 32) {
    const e = new Error('conversas_qr_chave_ausente');
    e.codigo = 'chave_ausente';
    throw e;
  }
  return crypto.hkdfSync(
    'sha256',
    Buffer.from(material),
    Buffer.from(`matopiba-conversas-qr:${canalId}`),
    Buffer.from('auth-state-v1'),
    32,
  );
}
function criptografar(canalId, texto, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', chaveCriptografia(canalId), iv);
  cipher.setAAD(Buffer.from(`conversa-auth:${canalId}:v1:${aad}`));
  const ciphertext = Buffer.concat([cipher.update(String(texto), 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    auth_tag: cipher.getAuthTag().toString('base64'),
    key_version: 1,
  };
}
function descriptografar(canalId, registro, aad = '') {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    chaveCriptografia(canalId),
    Buffer.from(registro.iv, 'base64'),
  );
  decipher.setAAD(Buffer.from(`conversa-auth:${canalId}:v1:${aad}`));
  decipher.setAuthTag(Buffer.from(registro.auth_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(registro.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
function telefoneDoJid(jid) {
  const numero = String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
  return d.normalizarTelefoneBR(numero);
}
function jidDoTelefone(telefone) {
  const numero = d.normalizarTelefoneBR(telefone);
  return numero ? `${numero}@s.whatsapp.net` : null;
}
function candidatosJid(telefone) {
  const numero = d.normalizarTelefoneBR(telefone);
  if (!numero) return [];
  const candidatos = [numero];
  // Celular BR: o JID registrado pode ser com ou sem o nono digito,
  // conforme DDD/idade da conta. Enviar para a forma errada nao entrega
  // e o servidor pode nao devolver erro claro: quem decide e o onWhatsApp.
  if (numero.length === 13 && numero[4] === '9') candidatos.push(numero.slice(0, 4) + numero.slice(5));
  if (numero.length === 12) candidatos.push(`${numero.slice(0, 4)}9${numero.slice(4)}`);
  return [...new Set(candidatos)].map((n) => `${n}@s.whatsapp.net`);
}
async function resolverJidDestino(sock, telefone) {
  const candidatos = candidatosJid(telefone);
  if (!candidatos.length) throw Object.assign(new Error('telefone'), { codigo: 'telefone_invalido' });
  if (typeof sock?.onWhatsApp !== 'function') return candidatos[0];
  let resultados;
  try {
    resultados = await sock.onWhatsApp(...candidatos);
  } catch (e) {
    throw Object.assign(new Error('verificacao_destino'), { codigo: 'verificacao_destino', causa: codigoErro(e) });
  }
  const achado = (resultados || []).find((r) => r?.exists && r?.jid);
  if (!achado) throw Object.assign(new Error('sem_whatsapp'), { codigo: 'sem_whatsapp' });
  return achado.jid;
}
function ehAutoEnvio(numeroDestino, sock, canal) {
  const proprio = telefoneDoJid(sock?.user?.id);
  if (proprio && d.normalizarTelefoneBR(numeroDestino) === proprio) return true;
  return !!canal?.numero_hash && d.hashTelefone(numeroDestino) === canal.numero_hash;
}
function statusDoAck(statusNumero) {
  // proto.WebMessageInfo.Status: ERROR=0 PENDING=1 SERVER_ACK=2
  // DELIVERY_ACK=3 READ=4 PLAYED=5. Sem ack do servidor nao e "enviada".
  if (statusNumero === 0) return 'falhou';
  if (statusNumero === 2) return 'enviada';
  if (statusNumero === 3) return 'entregue';
  if (statusNumero >= 4) return 'lida';
  return null;
}
// Reenvio manual: falhou/bloqueada sempre; aguardando (na fila, enviando
// ou enviada sem ack de entrega) so depois do limite, para nao duplicar
// uma entrega que ainda esta a caminho. Mensagem antiga do ML-1004 ficou
// "enviada — aguardando entrega" sem botao: esse e o buraco fechado aqui.
const LIMITE_REENVIO_MS = 5 * 60 * 1000;
function podeReenviar(mensagem, agoraMs = Date.now()) {
  if (!mensagem || mensagem.direcao !== 'saida') return false;
  if (['falhou', 'bloqueada'].includes(mensagem.status)) return true;
  if (!['enfileirada', 'enviando', 'enviada'].includes(mensagem.status)) return false;
  const referencia = Date.parse(mensagem.atualizado_em || mensagem.criado_em || '');
  return Number.isFinite(referencia) && agoraMs - referencia >= LIMITE_REENVIO_MS;
}
function extrairTexto(mensagem) {
  const m = mensagem?.message || {};
  const conteudo = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  return String(
    conteudo.conversation
      || conteudo.extendedTextMessage?.text
      || conteudo.imageMessage?.caption
      || conteudo.videoMessage?.caption
      || conteudo.documentMessage?.caption
      || '',
  ).trim().slice(0, 4000);
}
function tipoMensagem(mensagem) {
  const m = mensagem?.message || {};
  if (m.imageMessage) return 'imagem';
  if (m.audioMessage) return 'audio';
  if (m.documentMessage) return 'documento';
  return 'texto';
}
function codigoErro(erro) {
  const codigo = erro?.output?.statusCode || erro?.statusCode || erro?.codigo || erro?.code;
  if (codigo) return String(codigo).slice(0, 64);
  return String(erro?.name || 'erro_conector').slice(0, 64);
}
function classificarFechamento(codigo) {
  if (codigo === 401) return { acao: 'logout', status: 'desconectado' };
  if (codigo === 403) return { acao: 'pausar', status: 'restrito' };
  if (codigo === 440) return { acao: 'reconectar', status: 'conectando', atrasoMs: 15000, limiteTentativas: 5 }; // deploy/sessao substituida
  if (codigo === 515) return { acao: 'reconectar', status: 'conectando', atrasoMs: 1000 };
  return { acao: 'reconectar', status: 'conectando' };
}
function sessaoRegistrada(creds, canal = null) {
  // Baileys v7 pode emitir connection:open sem marcar creds.registered.
  // creds.me.id e a identidade confirmada pelo servidor apos o pareamento;
  // numero_mascarado so e gravado nesse mesmo open. Sem um dos sinais, o
  // boot nao gera QR sozinho.
  return creds?.registered === true || !!creds?.me?.id || !!canal?.numero_mascarado;
}
function inicioDiaSaoPaulo(agora = new Date()) {
  const local = new Date(agora.getTime() - 3 * 60 * 60 * 1000);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() + 3 * 60 * 60 * 1000).toISOString();
}

class ConversasQrRuntime {
  constructor({ supabase = supabasePadrao, importarBaileys = null, logger = console } = {}) {
    this.supabase = supabase || { from() { throw new Error('supabase_nao_configurado'); }, rpc() { throw new Error('supabase_nao_configurado'); } };
    this.importarBaileys = importarBaileys || (() => import('@whiskeysockets/baileys'));
    this.logger = logger;
    this.owner = OWNER;
    this.sock = null;
    this.canal = null;
    this.status = 'desconectado';
    this.qrDataUrl = null;
    this.qrExpiraEm = null;
    this.ultimoErro = null;
    this.desejado = false;
    this.iniciando = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.queueTimer = null;
    this.enviando = false;
    this.ultimoEnvioEm = 0;
    this.tentativasConexao = 0;
    this.baileys = null;
    this.leaseGeneration = null;
    this.escritaAuth = Promise.resolve();
    this.authAtual = null;
    this.bootTimer = null;
    this.bootTentativas = 0;
  }

  async controle() {
    const { data, error } = await this.supabase
      .from('conversa_controle_qr').select('habilitado').eq('id', 1).maybeSingle();
    if (error) throw error;
    return data?.habilitado !== false;
  }

  async canalSuporte() {
    const { data, error } = await this.supabase
      .from('conversa_canais').select('*').eq('escopo', 'suporte').maybeSingle();
    if (error) throw error;
    if (data) { this.canal = data; return data; }
    const criado = await this.supabase.from('conversa_canais')
      .insert({ escopo: 'suporte', nome: 'Suporte Matopiba Log', status: 'desconectado' })
      .select('*').single();
    if (criado.error) throw criado.error;
    this.canal = criado.data;
    return criado.data;
  }

  async atualizarCanal(patch) {
    if (!this.canal?.id) return;
    const { data } = await this.supabase.from('conversa_canais')
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq('id', this.canal.id).select('*').maybeSingle();
    if (data) this.canal = data;
  }

  async atualizarCanalSeDono(patch) {
    if (!this.canal?.id || this.leaseGeneration == null || this.leaseGeneration < 0) return false;
    const { data } = await this.supabase.from('conversa_canais')
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq('id', this.canal.id).eq('lease_owner', this.owner)
      .eq('lease_generation', this.leaseGeneration).select('*').maybeSingle();
    if (data) this.canal = data;
    return !!data;
  }

  async evento(tipo, detalhe = {}) {
    await this.supabase.from('conversa_eventos')
      .insert({ tipo, detalhe }).then(() => {}, () => {});
  }

  async statusPublico({ incluirQr = false } = {}) {
    let canal = this.canal;
    let habilitado = qrHabilitadoEnv();
    let migrationPendente = false;
    try {
      habilitado = habilitado && await this.controle();
      canal = await this.canalSuporte();
    } catch (e) {
      migrationPendente = /conversa_controle_qr|conversa_auth_registros|lease_|schema cache|does not exist/i
        .test(e.message || '');
      if (!migrationPendente) this.ultimoErro = codigoErro(e);
    }
    // O socket vive numa unica instancia (lease), mas qualquer instancia do
    // backend pode responder status/capabilities. Conectado e o estado do
    // canal com lease vigente no banco, nao apenas o socket local: sem isso
    // a aba Conexao mostrava Conectado e o composer, via capabilities de
    // outra instancia, dizia canal desconectado.
    const leaseVigente = !!canal?.lease_owner && !!canal?.lease_expires_at
      && new Date(canal.lease_expires_at).getTime() > Date.now();
    const conectadoLocal = this.status === 'conectado' && !!this.sock;
    const conectado = conectadoLocal || (canal?.status === 'conectado' && leaseVigente);
    let qrDataUrl = this.qrDataUrl && this.qrExpiraEm > Date.now() ? this.qrDataUrl : null;
    let qrExpiraEm = qrDataUrl ? this.qrExpiraEm : null;
    if (incluirQr && !conectado && !qrDataUrl && canal?.id && leaseVigente) {
      const persistido = await this.qrPersistido(canal.id).catch(() => null);
      if (persistido) { qrDataUrl = persistido.qr_data_url; qrExpiraEm = persistido.expira_em; }
    }
    const status = conectado ? 'conectado'
      : leaseVigente && canal?.status === 'conectando' ? 'conectando'
      : this.status;
    return {
      configurado: habilitado && !migrationPendente,
      habilitado,
      migration_pendente: migrationPendente,
      status,
      conectado,
      numero_mascarado: canal?.numero_mascarado || null,
      ultimo_erro: this.ultimoErro || canal?.ultimo_erro || null,
      qr_data_url: incluirQr && !conectado ? qrDataUrl : null,
      qr_expira_em: incluirQr && !conectado && qrExpiraEm ? new Date(qrExpiraEm).toISOString() : null,
      escopo: 'suporte',
      cliente_campanha_bloqueados: true,
    };
  }

  // QR atual criptografado no mesmo cofre da sessao (sem migration nova):
  // quem gera e a dona do lease; qualquer instancia responde o status sem
  // apagar o QR da tela no polling. Expira junto com o codigo.
  async salvarQrPersistido() {
    if (!this.canal?.id || !this.qrDataUrl || !this.qrExpiraEm) return;
    const cifrado = criptografar(this.canal.id, JSON.stringify({
      qr_data_url: this.qrDataUrl, expira_em: this.qrExpiraEm,
    }), 'qr-atual:current');
    const { data: ok, error } = await this.supabase.rpc('conversa_qr_upsert_auth', {
      p_canal_id: this.canal.id, p_owner: this.owner, p_generation: this.leaseGeneration,
      p_tipo: 'qr-atual', p_registro_id: 'current',
      p_ciphertext: cifrado.ciphertext, p_iv: cifrado.iv,
      p_auth_tag: cifrado.auth_tag, p_key_version: cifrado.key_version,
    });
    if (error || ok !== true) throw Object.assign(new Error('lease'), { codigo: 'lease_perdido' });
  }

  async qrPersistido(canalId) {
    const { data, error } = await this.supabase.from('conversa_auth_registros')
      .select('ciphertext,iv,auth_tag,key_version')
      .eq('canal_id', canalId).eq('tipo', 'qr-atual').eq('registro_id', 'current').maybeSingle();
    if (error || !data) return null;
    const valor = JSON.parse(descriptografar(canalId, data, 'qr-atual:current'));
    if (!valor?.qr_data_url || !(valor.expira_em > Date.now())) return null;
    return valor;
  }

  async limparQrPersistido() {
    if (!this.canal?.id) return;
    await this.supabase.rpc('conversa_qr_delete_auth', {
      p_canal_id: this.canal.id, p_owner: this.owner, p_generation: this.leaseGeneration,
      p_tipo: 'qr-atual', p_registro_id: 'current',
    }).then(() => {}, () => {});
  }

  async carregarAuth(canalId) {
    const baileys = this.baileys;
    const { data, error } = await this.supabase.from('conversa_auth_registros')
      .select('tipo,registro_id,ciphertext,iv,auth_tag,key_version')
      .eq('canal_id', canalId).eq('tipo', 'creds').eq('registro_id', 'main').maybeSingle();
    if (error) throw error;
    const creds = data
      ? JSON.parse(descriptografar(canalId, data, 'creds:main'), baileys.BufferJSON.reviver)
      : baileys.initAuthCreds();
    const hashRegistro = (tipo, registroId) => tipo === 'creds'
      ? registroId
      : crypto.createHmac('sha256', chaveCriptografia(canalId)).update(`${tipo}:${registroId}`).digest('hex');
    const salvar = (tipo, registroId, valor) => {
      const registroHash = hashRegistro(tipo, registroId);
      const tarefa = this.escritaAuth.then(async () => {
        if (valor == null) {
          const { data: ok, error: e } = await this.supabase.rpc('conversa_qr_delete_auth', {
            p_canal_id: canalId, p_owner: this.owner, p_generation: this.leaseGeneration,
            p_tipo: tipo, p_registro_id: registroHash,
          });
          if (e || ok !== true) throw Object.assign(new Error('lease'), { codigo: 'lease_perdido' });
          return;
        }
        const texto = JSON.stringify(valor, baileys.BufferJSON.replacer);
        const cifrado = criptografar(canalId, texto, `${tipo}:${registroHash}`);
        const { data: ok, error: e } = await this.supabase.rpc('conversa_qr_upsert_auth', {
          p_canal_id: canalId, p_owner: this.owner, p_generation: this.leaseGeneration,
          p_tipo: tipo, p_registro_id: registroHash,
          p_ciphertext: cifrado.ciphertext, p_iv: cifrado.iv,
          p_auth_tag: cifrado.auth_tag, p_key_version: cifrado.key_version,
        });
        if (e || ok !== true) throw Object.assign(new Error('lease'), { codigo: 'lease_perdido' });
      });
      this.escritaAuth = tarefa.catch(() => {});
      return tarefa;
    };
    const keys = {
      get: async (tipo, ids) => {
        if (!ids.length) return {};
        const { data: rows, error: e } = await this.supabase.from('conversa_auth_registros')
          .select('registro_id,ciphertext,iv,auth_tag,key_version')
          .eq('canal_id', canalId).eq('tipo', tipo).in('registro_id', ids.map((id) => hashRegistro(tipo, id)));
        if (e) throw e;
        const resultado = {};
        for (const row of rows || []) {
          let valor = JSON.parse(descriptografar(canalId, row, `${tipo}:${row.registro_id}`), baileys.BufferJSON.reviver);
          if (tipo === 'app-state-sync-key' && baileys.proto?.Message?.AppStateSyncKeyData?.fromObject) {
            valor = baileys.proto.Message.AppStateSyncKeyData.fromObject(valor);
          }
          resultado[ids.find((id) => hashRegistro(tipo, id) === row.registro_id) || row.registro_id] = valor;
        }
        return resultado;
      },
      set: async (dados) => {
        const tarefas = [];
        for (const [tipo, registros] of Object.entries(dados || {})) {
          for (const [registroId, valor] of Object.entries(registros || {})) {
            tarefas.push(salvar(tipo, registroId, valor));
          }
        }
        await Promise.all(tarefas);
      },
      clear: async () => {
        const { error: e } = await this.supabase.from('conversa_auth_registros')
          .delete().eq('canal_id', canalId).neq('tipo', 'creds');
        if (e) throw e;
      },
    };
    return {
      state: { creds, keys: baileys.makeCacheableSignalKeyStore(keys, undefined) },
      saveCreds: () => salvar('creds', 'main', creds),
      registrada: sessaoRegistrada(creds, this.canal),
    };
  }

  async claimLease() {
    const { data, error } = await this.supabase.rpc('conversa_qr_claim_lease', {
      p_canal_id: this.canal.id,
      p_owner: this.owner,
      p_seconds: LEASE_SECONDS,
    });
    if (error) throw error;
    this.leaseGeneration = Number(data);
    return Number.isFinite(this.leaseGeneration) && this.leaseGeneration >= 0;
  }

  iniciarHeartbeat() {
    this.pararHeartbeat();
    this.heartbeatTimer = setInterval(async () => {
      try {
        const { data, error } = await this.supabase.rpc('conversa_qr_heartbeat_lease', {
          p_canal_id: this.canal.id,
          p_owner: this.owner,
          p_generation: this.leaseGeneration,
          p_seconds: LEASE_SECONDS,
        });
        if (error || data !== true || !await this.controle()) await this.fecharSocket('lease_perdido', { liberar: false });
        else if (this.status === 'conectado' && this.sock) {
          // Shutdown da instancia antiga nao pode deixar o canal como
          // desconectado se esta instancia segue dona e conectada.
          await this.atualizarCanalSeDono({ status: 'conectado', ultimo_erro: null });
          // A rota que enfileira pode cair em outra instancia (sem socket):
          // a dona do lease varre a fila no heartbeat, sem depender de
          // quem recebeu o POST nem de cadeia de timers viva.
          this.agendarFila(0);
        }
      } catch {
        await this.fecharSocket('lease_erro', { liberar: false });
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }
  pararHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  agendarReconexao(atrasoMs) {
    if (!this.desejado || this.reconnectTimer) return;
    const atraso = atrasoMs || Math.min(60000, 5000 * (2 ** Math.min(4, this.tentativasConexao)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.conectar().catch((e) => this.logger.error('[conversas-qr] reconectar', codigoErro(e)));
    }, atraso);
    this.reconnectTimer.unref?.();
  }

  async conectar() {
    if (this.sock) return this.statusPublico({ incluirQr: true });
    if (this.iniciando) return this.iniciando;
    this.desejado = true;
    this.iniciando = (async () => {
      if (!qrHabilitadoEnv() || !await this.controle()) {
        this.status = 'desconectado';
        this.ultimoErro = 'kill_switch';
        const e = new Error('conversas_qr_desabilitado');
        e.codigo = 'kill_switch';
        throw e;
      }
      await this.canalSuporte();
      if (!await this.claimLease()) {
        this.status = 'conectando';
        this.ultimoErro = 'aguardando_lease';
        this.agendarReconexao(10000);
        return this.statusPublico({ incluirQr: true });
      }
      this.baileys = this.baileys || await this.importarBaileys();
      const auth = await this.carregarAuth(this.canal.id);
      const makeWASocket = this.baileys.default || this.baileys.makeWASocket;
      const version = undefined; // fingerprint estavel da versao fixada
      const logger = { level: 'silent', child: () => logger, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: auth.state,
        logger,
        browser: this.baileys.Browsers?.ubuntu ? this.baileys.Browsers.ubuntu('Matopiba Log') : undefined,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        fireInitQueries: false,
        connectTimeoutMs: 30000,
        keepAliveIntervalMs: 25000,
        qrTimeout: 60000,
        maxMsgRetryCount: 2,
        recentMessageCache: { maxMessages: 64, ttlMs: 10 * 60 * 1000 },
        shouldIgnoreJid: (jid) => /@g\.us$|@broadcast$|@newsletter$|status@broadcast$/.test(String(jid || '')),
        getMessage: async () => undefined,
      });
      this.sock = sock;
      this.authAtual = auth;
      this.status = 'conectando';
      this.ultimoErro = null;
      this.iniciarHeartbeat();
      await this.atualizarCanalSeDono({ status: 'conectando', ultimo_erro: null });
      sock.ev.on('creds.update', () => {
        auth.saveCreds().catch((e) => {
          this.ultimoErro = codigoErro(e);
          this.logger.error('[conversas-qr] salvar sessao', this.ultimoErro);
        });
      });
      sock.ev.on('connection.update', (update) => {
        this.aoAtualizarConexao(update).catch((e) => {
          this.ultimoErro = codigoErro(e);
          this.logger.error('[conversas-qr] conexao', this.ultimoErro);
        });
      });
      sock.ev.on('messages.upsert', (evento) => {
        this.aoReceber(evento).catch((e) => this.logger.error('[conversas-qr] receber', codigoErro(e)));
      });
      sock.ev.on('messages.update', (updates) => {
        this.aoAtualizarMensagens(updates).catch(() => {});
      });
      sock.ev.on('message-receipt.update', (recibos) => {
        this.aoAtualizarRecibos(recibos).catch(() => {});
      });
      await this.evento('qr_conexao_iniciada', { registrada: auth.registrada });
      return this.statusPublico({ incluirQr: true });
    })();
    try {
      return await this.iniciando;
    } finally {
      this.iniciando = null;
    }
  }

  async aoAtualizarConexao(update) {
    if (update.qr) {
      this.qrDataUrl = await QRCode.toDataURL(update.qr, { width: 320, margin: 2, errorCorrectionLevel: 'M' });
      this.qrExpiraEm = Date.now() + 55000;
      this.status = 'conectando';
      await this.salvarQrPersistido().catch((e) => {
        this.ultimoErro = codigoErro(e);
        this.logger.error('[conversas-qr] persistir qr', this.ultimoErro);
      });
      return;
    }
    if (update.connection === 'open') {
      this.status = 'conectado';
      this.qrDataUrl = null;
      this.qrExpiraEm = null;
      this.tentativasConexao = 0;
      this.ultimoErro = null;
      await this.limparQrPersistido();
      if (this.authAtual?.state?.creds && this.authAtual.state.creds.registered !== true) {
        this.authAtual.state.creds.registered = true;
        await this.authAtual.saveCreds().catch((e) => {
          this.ultimoErro = codigoErro(e);
          this.logger.error('[conversas-qr] registrar sessao', this.ultimoErro);
        });
      }
      const telefone = telefoneDoJid(this.sock?.user?.id);
      await this.atualizarCanalSeDono({
        status: 'conectado',
        numero_mascarado: d.mascararTelefone(telefone),
        numero_hash: d.hashTelefone(telefone),
        conectado_em: new Date().toISOString(),
        desconectado_em: null,
        ultimo_erro: null,
      });
      await this.evento('qr_conectado', {});
      this.agendarFila(500);
      return;
    }
    if (update.connection === 'close') {
      const codigo = Number(update.lastDisconnect?.error?.output?.statusCode || 0);
      const classe = classificarFechamento(codigo);
      this.ultimoErro = codigo ? `fechamento_${codigo}` : 'fechamento';
      this.qrDataUrl = null;
      this.qrExpiraEm = null;
      await this.limparQrPersistido();
      const podeReconectar = classe.acao === 'reconectar'
        && (!classe.limiteTentativas || this.tentativasConexao < classe.limiteTentativas);
      // Atualiza ainda como dona do lease: instancia antiga/zumbi nao
      // sobrescreve status da instancia que ja assumiu apos o deploy.
      if (classe.acao === 'logout') {
        await this.atualizarCanalSeDono({ status: 'desconectado', numero_mascarado: null, numero_hash: null, desconectado_em: new Date().toISOString(), ultimo_erro: this.ultimoErro });
      } else {
        await this.atualizarCanalSeDono({ status: podeReconectar ? classe.status : 'erro', desconectado_em: new Date().toISOString(), ultimo_erro: this.ultimoErro });
      }
      await this.fecharSocket(this.ultimoErro, { liberar: true, manterDesejado: podeReconectar });
      if (classe.acao === 'logout') await this.limparSessao();
      await this.evento('qr_desconectado', { codigo, acao: podeReconectar ? classe.acao : 'pausar' });
      if (podeReconectar && this.desejado) {
        this.tentativasConexao += 1;
        this.agendarReconexao(classe.atrasoMs);
      }
    }
  }

  async fecharSocket(motivo, { liberar = true, manterDesejado = false } = {}) {
    const sock = this.sock;
    this.sock = null;
    this.authAtual = null;
    if (!manterDesejado) this.desejado = false;
    this.status = manterDesejado ? 'conectando' : 'desconectado';
    this.qrDataUrl = null;
    this.qrExpiraEm = null;
    this.pararHeartbeat();
    if (this.reconnectTimer && !manterDesejado) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try { sock?.ev?.removeAllListeners?.(); } catch {}
    try { sock?.end?.(new Error(motivo)); } catch {}
    try { sock?.ws?.close?.(); } catch {}
    if (liberar && this.canal?.id) {
      await this.supabase.rpc('conversa_qr_release_lease', {
        p_canal_id: this.canal.id,
        p_owner: this.owner,
        p_generation: this.leaseGeneration,
      }).then(() => {}, () => {});
    }
  }

  async limparSessao() {
    if (!this.canal?.id) return;
    await this.supabase.from('conversa_auth_registros').delete().eq('canal_id', this.canal.id);
  }

  async desconectar({ apagarSessao = true } = {}) {
    const canal = await this.canalSuporte().catch(() => this.canal);
    if (!this.sock && canal?.lease_owner && canal.lease_owner !== this.owner
      && canal.lease_expires_at && new Date(canal.lease_expires_at) > new Date()) {
      const e = new Error('conversas_qr_outra_instancia');
      e.codigo = 'outra_instancia';
      throw e;
    }
    this.desejado = false;
    const sock = this.sock;
    if (apagarSessao && sock?.logout) {
      await Promise.race([
        sock.logout().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    // Shutdown/pausa so altera o canal se esta instancia ainda e a dona.
    // Se outra ja assumiu no deploy, nao marca desconectado por cima dela.
    const eraDona = canal?.lease_owner === this.owner;
    const leaseVigente = !!canal?.lease_owner && !!canal?.lease_expires_at
      && new Date(canal.lease_expires_at).getTime() > Date.now();
    const podeAlterar = eraDona || !leaseVigente;
    if (podeAlterar) {
      const patch = {
        status: 'desconectado',
        ...(apagarSessao ? { numero_mascarado: null, numero_hash: null } : {}),
        desconectado_em: new Date().toISOString(),
        ultimo_erro: null,
      };
      if (eraDona) await this.atualizarCanalSeDono(patch);
      else await this.atualizarCanal(patch);
    }
    await this.fecharSocket(apagarSessao ? 'logout' : 'pausa', { liberar: true });
    if (apagarSessao && podeAlterar) await this.limparSessao();
    await this.evento(apagarSessao ? 'qr_logout' : 'qr_pausado', {});
    return this.statusPublico();
  }

  async definirHabilitado(habilitado, atorId) {
    const { error } = await this.supabase.from('conversa_controle_qr').upsert({
      id: 1,
      habilitado: habilitado === true,
      atualizado_por: atorId || null,
      atualizado_em: new Date().toISOString(),
    }, { onConflict: 'id' });
    if (error) throw error;
    if (!habilitado) await this.desconectar({ apagarSessao: false });
    await this.evento(habilitado ? 'qr_habilitado' : 'qr_kill_switch', {});
    return this.statusPublico();
  }

  async iniciarSeSessaoExistente() {
    try {
      if (!qrHabilitadoEnv() || !await this.controle()) return;
      const canal = await this.canalSuporte();
      const { data, error } = await this.supabase.from('conversa_auth_registros')
        .select('ciphertext,iv,auth_tag,key_version')
        .eq('canal_id', canal.id).eq('tipo', 'creds').eq('registro_id', 'main').maybeSingle();
      if (error || !data) return;
      this.baileys = this.baileys || await this.importarBaileys();
      const creds = JSON.parse(descriptografar(canal.id, data, 'creds:main'), this.baileys.BufferJSON.reviver);
      if (sessaoRegistrada(creds, canal)) await this.conectar();
    } catch (e) {
      this.ultimoErro = codigoErro(e);
      this.logger.error('[conversas-qr] boot', this.ultimoErro);
      if (this.bootTentativas < 10 && !this.bootTimer) {
        this.bootTentativas += 1;
        this.bootTimer = setTimeout(() => {
          this.bootTimer = null;
          this.iniciarSeSessaoExistente().catch(() => {});
        }, 15000);
        this.bootTimer.unref?.();
      }
    }
  }

  agendarFila(atrasoMs = 0) {
    if (this.queueTimer) return;
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null;
      this.processarFila().catch((e) => this.logger.error('[conversas-qr] fila', codigoErro(e)));
    }, atrasoMs);
    this.queueTimer.unref?.();
  }

  async processarFila() {
    if (this.enviando || this.status !== 'conectado' || !this.sock) return;
    this.enviando = true;
    try {
      const intervalo = inteiroEnv('CONVERSAS_QR_INTERVALO_MS', 3000, 1000, 60000);
      const espera = Math.max(0, intervalo - (Date.now() - this.ultimoEnvioEm));
      if (espera) await new Promise((resolve) => setTimeout(resolve, espera));
      const limiteDia = inteiroEnv('CONVERSAS_QR_LIMITE_DIA', 100, 1, 1000);
      const { count } = await this.supabase.from('conversa_mensagens')
        .select('id', { count: 'exact', head: true })
        .eq('direcao', 'saida').in('status', ['enviada', 'entregue', 'lida'])
        .gte('atualizado_em', inicioDiaSaoPaulo());
      if ((count || 0) >= limiteDia) {
        this.ultimoErro = 'limite_dia';
        return;
      }
      const agora = new Date().toISOString();
      const { data: candidatas } = await this.supabase.from('conversa_mensagens')
        .select('*').eq('direcao', 'saida')
        .or(`status.eq.enfileirada,and(status.eq.enviando,processando_ate.lt.${agora})`)
        .lt('tentativas', 3).order('criado_em').limit(1);
      const mensagem = candidatas?.[0];
      if (!mensagem) return;
      const externalId = mensagem.external_id || crypto.randomUUID().replace(/-/g, '').toUpperCase();
      const leaseAte = new Date(Date.now() + 60000).toISOString();
      const { data: reivindicada } = await this.supabase.from('conversa_mensagens')
        .update({
          status: 'enviando',
          external_id: externalId,
          processando_por: this.owner,
          processando_ate: leaseAte,
          tentativas: (mensagem.tentativas || 0) + 1,
          atualizado_em: agora,
        })
        .eq('id', mensagem.id).eq('status', mensagem.status).eq('tentativas', mensagem.tentativas || 0)
        .select('*').maybeSingle();
      if (!reivindicada) return;
      try {
        const { data: conversa } = await this.supabase.from('conversas')
          .select('*').eq('id', mensagem.conversa_id).maybeSingle();
        if (!conversa || conversa.escopo !== 'suporte') throw Object.assign(new Error('escopo'), { codigo: 'escopo_bloqueado' });
        let usuario = null;
        if (conversa.contato_usuario_id) {
          const q = (cols) => this.supabase.from('usuarios').select(cols).eq('id', conversa.contato_usuario_id).maybeSingle();
          const r = await q('id,telefone,celular,conversas_optout_em');
          usuario = r.error ? (await q('id,telefone,conversas_optout_em')).data : r.data;
        }
        if (usuario?.conversas_optout_em) throw Object.assign(new Error('optout'), { codigo: 'optout' });
        // Mesmo numero do abrir-ticket: celular valido vence telefone.
        // Antes a fila lia so `telefone` e podia enviar para fixo/antigo
        // enquanto a conversa mostrava o celular recem-cadastrado.
        const numero = require('../utils/perfilContato').telefoneWhatsApp(usuario || {});
        if (!numero) throw Object.assign(new Error('telefone'), { codigo: 'telefone_invalido' });
        // Trava anti-autoenvio: destino igual ao numero conectado do
        // suporte vira conversa consigo mesmo e o contato nunca recebe
        // (evidencia ML-1004). Falha visivel, nunca "enviada".
        if (ehAutoEnvio(numero, this.sock, this.canal)) {
          throw Object.assign(new Error('autoenvio'), { codigo: 'autoenvio_bloqueado' });
        }
        const jid = await resolverJidDestino(this.sock, numero);
        // Ack tardio da tentativa anterior pode ter confirmado entrega
        // depois do reenfileiramento: se ja entregou/leu, nao envia de
        // novo (sem duplicar para o contato).
        const { data: atual } = await this.supabase.from('conversa_mensagens')
          .select('status').eq('id', mensagem.id).maybeSingle();
        if (atual && ['entregue', 'lida'].includes(atual.status)) return;
        const resultado = await Promise.race([
          this.sock.sendMessage(jid, { text: mensagem.corpo }, { messageId: externalId }),
          new Promise((_, reject) => {
            const timer = setTimeout(
              () => reject(Object.assign(new Error('timeout_envio'), { codigo: 'timeout_envio' })), 30000);
            timer.unref?.();
          }),
        ]);
        if (!resultado?.key?.id) throw Object.assign(new Error('sem_confirmacao'), { codigo: 'sem_confirmacao' });
        this.ultimoEnvioEm = Date.now();
        await this.supabase.from('conversa_mensagens').update({
          status: 'enviada',
          external_id: resultado?.key?.id || externalId,
          processando_por: null,
          processando_ate: null,
          erro: null,
          atualizado_em: new Date().toISOString(),
        }).eq('id', mensagem.id).eq('status', 'enviando');
        await this.supabase.from('conversas').update({
          canal_id: this.canal.id,
          telefone_mascarado: d.mascararTelefone(numero),
          telefone_hash: d.hashTelefone(numero),
          atualizado_em: new Date().toISOString(),
          ultima_mensagem_em: new Date().toISOString(),
        }).eq('id', conversa.id);
      } catch (e) {
        const tentativas = (mensagem.tentativas || 0) + 1;
        const definitivo = tentativas >= 3 || ['escopo_bloqueado', 'optout', 'telefone_invalido', 'sem_whatsapp', 'autoenvio_bloqueado'].includes(e.codigo);
        await this.supabase.from('conversa_mensagens').update({
          status: definitivo ? 'falhou' : 'enfileirada',
          processando_por: null,
          processando_ate: null,
          erro: codigoErro(e),
          atualizado_em: new Date().toISOString(),
        }).eq('id', mensagem.id).eq('status', 'enviando');
      }
    } finally {
      this.enviando = false;
      if (this.status === 'conectado') this.agendarFila(inteiroEnv('CONVERSAS_QR_INTERVALO_MS', 3000, 1000, 60000));
    }
  }

  async aoReceber(evento) {
    if (evento?.type !== 'notify') return;
    for (const mensagem of evento.messages || []) {
      if (!mensagem?.key || mensagem.key.fromMe) continue;
      const jid = /@s\.whatsapp\.net$/.test(mensagem.key.remoteJid || '') ? mensagem.key.remoteJid : (mensagem.key.remoteJidAlt || mensagem.key.remoteJid || '');
      if (!/@s\.whatsapp\.net$/.test(jid)) continue;
      const telefone = telefoneDoJid(jid);
      if (!telefone) continue;
      const externalId = mensagem.key.id ? `qr:${this.canal.id}:${telefone}:${mensagem.key.id}` : null;
      if (externalId) {
        const { data: existente } = await this.supabase.from('conversa_mensagens')
          .select('id').eq('external_id', externalId).maybeSingle();
        if (existente) continue;
        const { data: quarentena } = await this.supabase.from('conversa_quarentena')
          .select('id').eq('external_id', externalId).maybeSingle();
        if (quarentena) continue;
      }
      const corpo = extrairTexto(mensagem);
      const tipo = tipoMensagem(mensagem);
      const hash = d.hashTelefone(telefone);
      const { data: conversa } = await this.supabase.from('conversas')
        .select('*').eq('escopo', 'suporte').eq('telefone_hash', hash)
        .in('status', ['aberta', 'aguardando']).order('atualizado_em', { ascending: false })
        .limit(1).maybeSingle();
      if (!conversa) {
        const usuario = await this.usuarioPorTelefone(telefone);
        await this.supabase.from('conversa_quarentena').insert({
          canal_id: this.canal.id,
          empresa_id: usuario?.empresa_id || null,
          contato_usuario_id: usuario?.id || null,
          telefone_mascarado: d.mascararTelefone(telefone),
          telefone_hash: hash,
          corpo: corpo || null,
          tipo,
          external_id: externalId,
          motivo: usuario ? 'sem_conversa_iniciada_pelo_suporte' : 'desconhecido',
        }).then(() => {}, () => {});
        continue;
      }
      const { error } = await this.supabase.from('conversa_mensagens').insert({
        conversa_id: conversa.id,
        empresa_id: conversa.empresa_id,
        direcao: 'entrada',
        tipo,
        corpo: corpo || `[${tipo} recebido]`,
        status: 'registrada',
        external_id: externalId,
        metadados: { canal: 'whatsapp_qr_suporte' },
      });
      if (error) continue;
      await this.supabase.from('conversas').update({
        canal_id: this.canal.id,
        nao_lidas: (conversa.nao_lidas || 0) + 1,
        status: d.ehOptout(corpo) ? 'encerrada' : conversa.status,
        atualizado_em: new Date().toISOString(),
        ultima_mensagem_em: new Date().toISOString(),
      }).eq('id', conversa.id);
      if (d.ehOptout(corpo)) {
        await this.supabase.from('conversa_optouts').insert({
          empresa_id: conversa.empresa_id,
          usuario_id: conversa.contato_usuario_id,
          telefone_hash: hash,
          escopo: 'tudo',
          motivo: 'SAIR',
        }).then(() => {}, () => {});
        await this.supabase.from('conversa_mensagens')
          .update({ status: 'bloqueada', erro: 'optout', atualizado_em: new Date().toISOString() })
          .eq('conversa_id', conversa.id).eq('direcao', 'saida').in('status', ['enfileirada', 'enviando']);
        if (conversa.contato_usuario_id) {
          await this.supabase.from('usuarios')
            .update({ conversas_optout_em: new Date().toISOString() })
            .eq('id', conversa.contato_usuario_id).then(() => {}, () => {});
        }
      }
    }
  }

  async usuarioPorTelefone(telefone) {
    const sufixo = telefone.slice(-8);
    const buscar = (cols, campo) => this.supabase.from('usuarios').select(cols).ilike(campo, `%${sufixo}`).limit(20);
    let { data, error } = await buscar('id,empresa_id,telefone,celular', 'telefone');
    if (error) ({ data } = await buscar('id,empresa_id,telefone', 'telefone'));
    const achado = (data || []).find((u) => require('../utils/perfilContato').telefoneWhatsApp(u) === telefone);
    if (achado) return achado;
    if (!error) {
      const r = await buscar('id,empresa_id,telefone,celular', 'celular');
      return (r.data || []).find((u) => require('../utils/perfilContato').telefoneWhatsApp(u) === telefone) || null;
    }
    return null;
  }

  async aplicarAck(externalId, status) {
    if (!externalId || !status) return;
    // Nunca rebaixa: ack fora de ordem nao desfaz entregue/lida, e erro
    // tardio nao apaga uma entrega ja confirmada.
    const anteriores = {
      enviada: ['enfileirada', 'enviando'],
      entregue: ['enfileirada', 'enviando', 'enviada'],
      lida: ['enfileirada', 'enviando', 'enviada', 'entregue'],
      falhou: ['enfileirada', 'enviando', 'enviada'],
    }[status];
    if (!anteriores) return;
    await this.supabase.from('conversa_mensagens')
      .update({
        status,
        erro: status === 'falhou' ? 'ack_erro' : null,
        processando_por: null,
        processando_ate: null,
        atualizado_em: new Date().toISOString(),
      })
      .eq('external_id', externalId).eq('direcao', 'saida').in('status', anteriores);
  }

  async aoAtualizarMensagens(updates) {
    for (const update of updates || []) {
      const status = statusDoAck(Number(update?.update?.status));
      await this.aplicarAck(update?.key?.id, status);
    }
  }

  async aoAtualizarRecibos(recibos) {
    for (const recibo of recibos || []) {
      const status = recibo?.receipt?.readTimestamp ? 'lida'
        : recibo?.receipt?.receiptTimestamp ? 'entregue' : null;
      await this.aplicarAck(recibo?.key?.id, status);
    }
  }
}

const runtime = new ConversasQrRuntime();
module.exports = {
  runtime,
  ConversasQrRuntime,
  criptografar,
  descriptografar,
  telefoneDoJid,
  jidDoTelefone,
  candidatosJid,
  resolverJidDestino,
  ehAutoEnvio,
  statusDoAck,
  podeReenviar,
  LIMITE_REENVIO_MS,
  extrairTexto,
  classificarFechamento,
  sessaoRegistrada,
  codigoErro,
  inicioDiaSaoPaulo,
  qrHabilitadoEnv,
};
