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
// Referência https já existente só é aceita se for avatar do próprio
// Storage E do próprio usuário alvo (uid do path == id editado): apontar
// o cadastro para o objeto legado de outra pessoa — possivelmente ainda
// com EXIF, aguardando a cópia da #915 — seria contornar a sanitização
// por referência. No criar, referência é sempre recusada (o uid ainda
// não existe; foto nova entra como data URL e é sanitizada). Valor
// antigo repetido idêntico no update segue pelo grandfather do
// controller, sem republicar nem apagar.

const crypto = require('node:crypto');
const avatarStorage = require('./avatarStorage');
const {
  extrairDataUrlFoto,
  analisarUrlAvatarStorage,
  MENSAGEM_FOTO_URL_INVALIDA,
} = require('./fotoUrlValidacao');

class ErroFotoPainel extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ErroFotoPainel';
    this.status = status;
  }
}

// fotoUrl: valor cru do corpo. opcoes: { supabaseUrl, uidAlvo (null no
// criar), sanitizar (injeção p/ teste; padrão: Sharp real, require
// tardio para o backend não cair no boot se o binário faltar) }.
// Retorna { acao: 'nenhuma' } | { acao: 'referencia', url } |
// { acao: 'publicar', buffer, mime } — buffer JÁ sanitizado.
// Lança ErroFotoPainel com status HTTP pronto para o controller.
async function prepararFotoPainel(fotoUrl, opcoes = {}) {
  if (fotoUrl === undefined || fotoUrl === null || fotoUrl === '') {
    return { acao: 'nenhuma' };
  }
  if (typeof fotoUrl !== 'string' || fotoUrl !== fotoUrl.trim()) {
    throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  }

  if (fotoUrl.startsWith('data:')) {
    const extraido = extrairDataUrlFoto(fotoUrl);
    if (extraido.erro) throw new ErroFotoPainel(400, extraido.erro);
    const sanitizar = opcoes.sanitizar
      || require('./avatarImagem').sanitizarAvatar;
    let sanitizada;
    try {
      sanitizada = await sanitizar(extraido.buffer, extraido.mime);
    } catch (err) {
      // ErroImagemAvatar (codigo) = imagem do cliente inválida/grande.
      // Sem codigo = falha de infra (ex.: binário Sharp ausente) — 500,
      // nunca publicar o original como fallback.
      if (err && err.codigo === 'imagem_sanitizada_excede_limite') {
        throw new ErroFotoPainel(400, 'Foto muito grande: envie uma imagem menor.');
      }
      if (err && err.codigo) {
        throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
      }
      console.error('[fotoPainel] sanitização indisponível:', err && err.message);
      throw new ErroFotoPainel(500, 'Erro ao processar a foto. Tente novamente.');
    }
    return { acao: 'publicar', buffer: sanitizada.buffer, mime: sanitizada.mime };
  }

  const supabaseUrl = opcoes.supabaseUrl !== undefined
    ? opcoes.supabaseUrl
    : process.env.SUPABASE_URL;
  const referencia = analisarUrlAvatarStorage(fotoUrl, supabaseUrl);
  if (!referencia || !opcoes.uidAlvo || referencia.uid !== opcoes.uidAlvo) {
    throw new ErroFotoPainel(400, MENSAGEM_FOTO_URL_INVALIDA);
  }
  return { acao: 'referencia', url: fotoUrl };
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

  let { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(path, preparada.buffer, { contentType: preparada.mime, upsert: false });

  if (uploadError && avatarStorage.bucketInexistente(uploadError)
    && process.env.AVATAR_BUCKET_MIGRADO !== 'true') {
    // Código subiu antes da migration 151: caminho legado, sem quebrar
    // a foto (mesmo fallback do uploadFotoPerfil). Os bytes já vão
    // sanitizados também aqui.
    console.error('[fotoPainel] bucket avatars ausente (migration 151 pendente); usando legado comprovantes/avatars');
    bucket = avatarStorage.BUCKET_LEGADO;
    path = avatarStorage.pathAvatarLegado(uid, preparada.mime, agora, sufixo);
    ({ error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(path, preparada.buffer, { contentType: preparada.mime, upsert: false }));
  }

  if (uploadError) {
    console.error('[fotoPainel] Erro Supabase Storage:', uploadError.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.');
  }

  const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(path);
  const url = urlData.publicUrl;
  const fetchImpl = opcoes.fetchImpl || fetch;
  try {
    const leitura = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    if (!leitura.ok) throw new Error(`leitura pública ${leitura.status}`);
  } catch (leituraErr) {
    await removerFotoPublicada(supabase, { bucket, path });
    console.error('[fotoPainel] URL pública do avatar não lê:', leituraErr.message);
    throw new ErroFotoPainel(500, 'Erro ao salvar foto no storage.');
  }

  return { url, bucket, path };
}

// Limpeza best-effort do objeto recém-publicado quando a escrita no
// banco falha depois (não deixa órfão apontado por ninguém).
async function removerFotoPublicada(supabase, publicada) {
  if (!publicada) return;
  try {
    const { error } = await supabase.storage.from(publicada.bucket).remove([publicada.path]);
    if (error) console.error('[fotoPainel] órfão não removido:', error.message);
  } catch (_) { /* best-effort */ }
}

// Atalho dos fluxos de criação: publica e grava a URL em
// usuarios.foto_url exigindo exatamente 1 registro atualizado; em
// falha, remove o objeto e lança ErroFotoPainel (o controller desfaz a
// criação inteira — cadastro com foto não nasce sem foto em silêncio,
// nem com foto não sanitizada).
async function publicarEGravarFotoPainel(supabase, uid, preparada, opcoes = {}) {
  const publicada = await publicarFotoPainel(supabase, uid, preparada, opcoes);
  const { data: atualizado, error: dbError } = await supabase
    .from('usuarios')
    .update({ foto_url: publicada.url })
    .eq('id', uid)
    .select('id');
  if (dbError || !Array.isArray(atualizado) || atualizado.length !== 1) {
    await removerFotoPublicada(supabase, publicada);
    console.error('[fotoPainel] foto_url não atualizou exatamente 1 registro:',
      dbError ? dbError.message : '0 registros');
    throw new ErroFotoPainel(500, 'Erro ao salvar foto. Tente novamente.');
  }
  return publicada;
}

module.exports = {
  ErroFotoPainel,
  prepararFotoPainel,
  publicarFotoPainel,
  publicarEGravarFotoPainel,
  removerFotoPublicada,
};
