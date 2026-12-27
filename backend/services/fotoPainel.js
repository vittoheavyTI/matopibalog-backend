'use strict';

// Foto enviada pelo painel administrativo (Usuários/Motoristas) no
// criar/editar usuário e motorista — integração #914 × #915
// (auditoria 2026-12-27).
//
// O painel lê o arquivo com FileReader.readAsDataURL e manda
// `foto_url: "data:image/...;base64,..."` no JSON. Antes, esse valor era
// gravado cru em `usuarios.foto_url`: EXIF/GPS persistido em texto,
// servido a painel/app, fora do Storage e fora da migração de avatar —
// contorno completo do sanitizador Sharp da #915, que só protegia o
// upload de foto de perfil (authController.uploadFotoPerfil).
//
// Fluxo agora, idêntico nos três pontos de escrita do adminController
// (createMotorista, createUsuario, updateUsuario — a edição de motorista
// passa por updateUsuario):
//
//  1. prepararFotoPainel() roda ANTES de qualquer escrita (antes até de
//     criar a identidade no Auth): valida o transporte, decodifica e
//     sanitiza com o MESMO Sharp da #915. Imagem inválida/não
//     decodificável falha fechado aqui, sem gravar nada. Os bytes
//     originais são descartados; só o buffer sanitizado segue.
//  2. publicarFotoPainel() grava SÓ os bytes sanitizados no Storage
//     (bucket `avatars`, fallback legado `comprovantes/avatars` enquanto
//     a migration 151 não é aplicada — mesmo comportamento do
//     uploadFotoPerfil) e confere leitura pública (HEAD) antes de
//     devolver a URL.
//  3. O controller grava em `usuarios.foto_url` apenas a URL pública
//     devolvida. Data URL nunca é persistido nem publicado.
//
// Referência https NOVA (valor diferente do já gravado) nunca é aceita
// como veio — nem a do próprio usuário: propriedade do objeto não prova
// ausência de metadados (objeto legado em comprovantes/avatars, ou
// publicado antes da sanitização, pode ainda carregar EXIF/GPS).
// Referência nova só é aceita se for avatar do próprio Storage E do
// próprio usuário alvo (uid do path == id editado; apontar para objeto
// alheio seria copiar a foto de outra pessoa), e mesmo assim os bytes
// são BAIXADOS, validados (magic bytes + teto), sanitizados com o mesmo
// Sharp e republicados em objeto NOVO — o objeto antigo não é
// sobrescrito nem apagado por este caminho. No criar, referência é
// sempre recusada (o uid ainda não existe; foto nova entra como data
// URL e é sanitizada). Valor antigo repetido idêntico no update segue
// pelo grandfather do controller, sem baixar, republicar nem apagar:
// foto antiga não alterada é preservada como está.

const crypto = require('node:crypto');
const avatarStorage = require('./avatarStorage');
const {
  extrairDataUrlFoto,
  analisarUrlAvatarStorage,
  MENSAGEM_FOTO_URL_INVALIDA,
} = require('./fotoUrlValidacao');

class ErroFotoPainel extends Error {
  constructor(status, message, extras = {}) {
    super(message);
    this.name = 'ErroFotoPainel';
    this.status = status;
    // Compensação de objeto recém-publicado que falhou: o controller
    // informa compensacao_incompleta em vez de declarar rollback
    // integral; bucket/path ficam preservados para recuperação.
    if (extras.compensacaoIncompleta) {
      this.compensacaoIncompleta = true;
      this.objetoOrfao = extras.objetoOrfao || null;
    }
  }
}

// Teto dos bytes baixados de uma referência nova: mesmo teto de saída
// do sanitizador/bucket (10 MiB). Objeto maior não é avatar válido
// deste fluxo e é recusado antes de decodificar.
const MAX_BYTES_REFERENCIA = 10 * 1024 * 1024;

async function sanitizarBytes(buffer, mime, sanitizar) {
  try {
    return await sanitizar(buffer, mime);
  } catch (err) {
    // ErroImagemAvatar (codigo) = imagem do cliente inválida/grande.
    // Sem codigo = falha de infra (ex.: binário Sharp ausente) — 500,
    // nunca publicar o original como fallback.
    if (err && (err.codigo === 'imagem_fila_cheia' || err.codigo === 'imagem_fila_timeout')) {
      throw new ErroFotoPainel(503, 'Serviço ocupado processando fotos. Tente novamente em instantes.');
    }
    if (err && err.codigo === 'imagem_sanitizada_excede_limite') {
      throw new ErroFotoPainel(400, 'Foto muito grande: envie uma imagem menor.');
    }
    if (err && err.codigo) {
      throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
    }
    console.error('[fotoPainel] sanitização indisponível:', err && err.message);
    throw new ErroFotoPainel(500, 'Erro ao processar a foto. Tente novamente.');
  }
}

// fotoUrl: valor cru do corpo. opcoes: { supabaseUrl, uidAlvo (null no
// criar), supabase (obrigatório para baixar referência nova), sanitizar
// (injeção p/ teste; padrão: Sharp real, require tardio para o backend
// não cair no boot se o binário faltar) }.
// Retorna { acao: 'nenhuma' } | { acao: 'publicar', buffer, mime,
// origemReferencia? } — buffer JÁ sanitizado, seja de data URL novo,
// seja de referência nova baixada do Storage. Não existe mais ação
// 'referencia' que grave a URL informada sem sanitizar os bytes.
// Lança ErroFotoPainel com status HTTP pronto para o controller.
async function prepararFotoPainel(fotoUrl, opcoes = {}) {
  if (fotoUrl === undefined || fotoUrl === null || fotoUrl === '') {
    return { acao: 'nenhuma' };
  }
  if (typeof fotoUrl !== 'string' || fotoUrl !== fotoUrl.trim()) {
    throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  }

  const sanitizar = opcoes.sanitizar
    || require('./avatarImagem').sanitizarAvatar;

  if (fotoUrl.startsWith('data:')) {
    const extraido = extrairDataUrlFoto(fotoUrl);
    if (extraido.erro) throw new ErroFotoPainel(400, extraido.erro);
    const sanitizada = await sanitizarBytes(extraido.buffer, extraido.mime, sanitizar);
    return { acao: 'publicar', buffer: sanitizada.buffer, mime: sanitizada.mime };
  }

  const supabaseUrl = opcoes.supabaseUrl !== undefined
    ? opcoes.supabaseUrl
    : process.env.SUPABASE_URL;
  const referencia = analisarUrlAvatarStorage(fotoUrl, supabaseUrl);
  if (!referencia || !opcoes.uidAlvo || referencia.uid !== opcoes.uidAlvo) {
    throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  }
  // Referência nova do próprio usuário: baixar, validar e sanitizar
  // ANTES de qualquer escrita; republicar em objeto novo (publicar*).
  // O objeto referenciado nunca é sobrescrito nem removido aqui.
  if (!opcoes.supabase || !opcoes.supabase.storage) {
    console.error('[fotoPainel] referência nova sem client de Storage para baixar/sanitizar');
    throw new ErroFotoPainel(500, 'Erro ao processar a foto. Tente novamente.');
  }
  let baixado;
  try {
    const { data, error } = await opcoes.supabase.storage
      .from(referencia.bucket)
      .download(referencia.path);
    if (error) {
      const msg = String(error.message || error);
      console.error(
        `[fotoPainel] download da referência nova falhou bucket=${referencia.bucket} path=${referencia.path}: ${msg}`);
      if (/not found|não encontrado/i.test(msg)) {
        throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
      }
      throw new ErroFotoPainel(500, 'Erro ao processar a foto. Tente novamente.');
    }
    baixado = data;
  } catch (err) {
    if (err instanceof ErroFotoPainel) throw err;
    console.error('[fotoPainel] download da referência nova excepcionou:', err && err.message);
    throw new ErroFotoPainel(500, 'Erro ao processar a foto. Tente novamente.');
  }
  let buffer;
  if (Buffer.isBuffer(baixado)) buffer = baixado;
  else if (baixado && typeof baixado.arrayBuffer === 'function') {
    if (typeof baixado.size === 'number' && baixado.size > MAX_BYTES_REFERENCIA) {
      throw new ErroFotoPainel(400, 'Foto muito grande: envie uma imagem menor.');
    }
    buffer = Buffer.from(await baixado.arrayBuffer());
  } else if (baixado instanceof Uint8Array) buffer = Buffer.from(baixado);
  if (!buffer || buffer.length === 0) {
    throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  }
  if (buffer.length > MAX_BYTES_REFERENCIA) {
    throw new ErroFotoPainel(400, 'Foto muito grande: envie uma imagem menor.');
  }
  const mime = avatarStorage.detectarMimeAvatar(buffer);
  if (!mime) throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  const sanitizada = await sanitizarBytes(buffer, mime, sanitizar);
  return {
    acao: 'publicar',
    buffer: sanitizada.buffer,
    mime: sanitizada.mime,
    origemReferencia: { bucket: referencia.bucket, path: referencia.path },
  };
}

// Publica os bytes sanitizados e devolve { url, bucket, path }.
// opcoes: { fetchImpl, agora, sufixo } p/ teste. Lança ErroFotoPainel
// 500 em qualquer falha, removendo o objeto recém-criado se a leitura
// pública não confirmar (bucket privado/divergente gera URL morta).
async function publicarFotoPainel(supabase, uid, preparada, opcoes = {}) {
  const agora = opcoes.agora || Date.now();
  const sufixo = opcoes.sufixo || crypto.randomUUID();
  let bucket = avatarStorage.BUCKET_AVATARS;
  let path = avatarStorage.pathAvatar(uid, preparada.mime, agora, sufixo);
  if (!path) throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);

  let uploadError;
  try {
    ({ error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(path, preparada.buffer, { contentType: preparada.mime, upsert: false }));
  } catch (uploadErr) {
    const remocao = await removerFotoPublicada(supabase, { bucket, path });
    console.error('[fotoPainel] upload excepcionou:', uploadErr && uploadErr.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.', {
      compensacaoIncompleta: !remocao.ok,
      objetoOrfao: remocao.ok ? null : { bucket, path },
    });
  }

  if (uploadError && avatarStorage.bucketInexistente(uploadError)
    && process.env.AVATAR_BUCKET_MIGRADO !== 'true') {
    // Código subiu antes da migration 151: caminho legado, sem quebrar
    // a foto (mesmo fallback do uploadFotoPerfil). Os bytes já vão
    // sanitizados também aqui.
    console.error('[fotoPainel] bucket avatars ausente (migration 151 pendente); usando legado comprovantes/avatars');
    bucket = avatarStorage.BUCKET_LEGADO;
    path = avatarStorage.pathAvatarLegado(uid, preparada.mime, agora, sufixo);
    try {
      ({ error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(path, preparada.buffer, { contentType: preparada.mime, upsert: false }));
    } catch (uploadErr) {
      const remocao = await removerFotoPublicada(supabase, { bucket, path });
      console.error('[fotoPainel] upload legado excepcionou:', uploadErr && uploadErr.message);
      throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.', {
        compensacaoIncompleta: !remocao.ok,
        objetoOrfao: remocao.ok ? null : { bucket, path },
      });
    }
  }

  if (uploadError) {
    // Erro de upload é ambíguo: o objeto pode ter sido gravado e a
    // resposta se perdido. Path é único (UUID) e nosso — tenta remover
    // para não deixar órfão silencioso; falha vira compensação
    // incompleta declarada, como nos demais caminhos.
    const remocao = await removerFotoPublicada(supabase, { bucket, path });
    console.error('[fotoPainel] Erro Supabase Storage:', uploadError.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.', {
      compensacaoIncompleta: !remocao.ok,
      objetoOrfao: remocao.ok ? null : { bucket, path },
    });
  }

  const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(path);
  const url = urlData.publicUrl;
  const fetchImpl = opcoes.fetchImpl || fetch;
  try {
    const leitura = await fetchImpl(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!leitura.ok) throw new Error(`leitura pública ${leitura.status}`);
  } catch (leituraErr) {
    const remocao = await removerFotoPublicada(supabase, { bucket, path });
    console.error('[fotoPainel] URL pública do avatar não lê:', leituraErr.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.', {
      compensacaoIncompleta: !remocao.ok,
      objetoOrfao: remocao.ok ? null : { bucket, path },
    });
  }

  return { url, bucket, path };
}

// Limpeza do objeto recém-publicado quando a escrita no banco falha
// depois (não deixa órfão apontado por ninguém). Verifica { error } E
// exceção — o cliente Supabase sinaliza falha de remove retornando
// { error } sem lançar. Retorna { ok } para quem chama informar
// compensação incompleta em vez de declarar rollback integral; o
// identificador do órfão é registrado para recuperação.
async function removerFotoPublicada(supabase, publicada) {
  if (!publicada) return { ok: true };
  try {
    const { error } = await supabase.storage.from(publicada.bucket).remove([publicada.path]);
    if (error) {
      console.error(
        `[fotoPainel] órfão não removido bucket=${publicada.bucket} path=${publicada.path}: ${error.message || error} — preservar para recuperação`);
      return { ok: false, bucket: publicada.bucket, path: publicada.path };
    }
    return { ok: true };
  } catch (e) {
    console.error(
      `[fotoPainel] remoção do órfão excepcionou bucket=${publicada.bucket} path=${publicada.path}: ${(e && e.message) || e} — preservar para recuperação`);
    return { ok: false, bucket: publicada.bucket, path: publicada.path };
  }
}

// Atalho dos fluxos de criação: publica e grava a URL em
// usuarios.foto_url exigindo exatamente 1 registro atualizado; em
// falha, remove o objeto e lança ErroFotoPainel (o controller desfaz a
// criação inteira — cadastro com foto não nasce sem foto em silêncio,
// nem com foto não sanitizada).
async function publicarEGravarFotoPainel(supabase, uid, preparada, opcoes = {}) {
  const publicada = await publicarFotoPainel(supabase, uid, preparada, opcoes);
  let atualizado; let dbError;
  try {
    ({ data: atualizado, error: dbError } = await supabase
      .from('usuarios')
      .update({ foto_url: publicada.url })
      .eq('id', uid)
      .select('id'));
  } catch (dbErr) {
    const remocao = await removerFotoPublicada(supabase, publicada);
    console.error('[fotoPainel] gravar foto_url excepcionou:', dbErr && dbErr.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto. Tente novamente.', {
      compensacaoIncompleta: !remocao.ok,
      objetoOrfao: remocao.ok ? null : { bucket: publicada.bucket, path: publicada.path },
    });
  }
  if (dbError || !Array.isArray(atualizado) || atualizado.length !== 1) {
    const remocao = await removerFotoPublicada(supabase, publicada);
    console.error('[fotoPainel] foto_url não atualizou exatamente 1 registro:',
      dbError ? dbError.message : '0 registros');
    throw new ErroFotoPainel(500, 'Erro ao salvar foto. Tente novamente.', {
      compensacaoIncompleta: !remocao.ok,
      objetoOrfao: remocao.ok ? null : { bucket: publicada.bucket, path: publicada.path },
    });
  }
  return publicada;
}

module.exports = {
  ErroFotoPainel,
  MAX_BYTES_REFERENCIA,
  prepararFotoPainel,
  publicarFotoPainel,
  publicarEGravarFotoPainel,
  removerFotoPublicada,
};
