'use strict';

// Integração #914 × #915 (auditoria 2026-12-27): foto enviada pelo
// painel administrativo (data URL base64) no cadastro e na edição de
// usuário e de motorista passa pelo MESMO sanitizador Sharp do upload
// de foto de perfil, é publicada no Storage e `usuarios.foto_url` só
// recebe a URL pública — nunca o data URL cru com EXIF/GPS.
//
// Exercita os handlers reais do adminController com Supabase em memória
// (padrão Module._load dos demais testes) e Sharp real: a fixture é um
// JPEG decodificável com EXIF GPS + orientação 6, e os bytes capturados
// no upload mock são conferidos sem metadados e com orientação aplicada.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const sharp = require('sharp');
const { MAX_BYTES_DATA_URL } = require('../services/fotoUrlValidacao');

process.env.SUPABASE_URL = 'https://projeto-exemplo.supabase.co';
const HOST = 'projeto-exemplo.supabase.co';

// ─── Estado em memória (trocado por teste) ───────────────────────────────
let estado;
function novoEstado() {
  estado = {
    usuarios: new Map(),
    motoristas: new Map(),
    empresas: new Map([['e1', { id: 'e1', tipo: 'transportadora' }]]),
    authCriados: [],
    authDeletados: [],
    objetos: [], // { bucket, path, buffer, contentType }
    objetosRemovidos: [],
    eventos: [],
    rpcCalls: [],
    seq: 0,
    bucketAvatarsAusente: false,
    erroUpload: null,
    erroRpc: null,
  };
  return estado;
}
novoEstado();

function linhas(table) {
  if (table === 'usuarios') return [...estado.usuarios.values()];
  if (table === 'motoristas') return [...estado.motoristas.values()];
  if (table === 'empresas') return [...estado.empresas.values()];
  return [];
}
function aplicarFiltros(rows, filtros) {
  return rows.filter((row) => filtros.every(([col, val]) => row[col] === val));
}

function builder(table) {
  const q = { table, op: 'select', filtros: [], payload: null, selectCols: null };
  const b = {
    select(cols) { q.selectCols = cols; return b; },
    eq(col, val) { q.filtros.push([col, val]); return b; },
    ilike() { return b; },
    in() { return b; },
    order() { return b; },
    insert(payload) { q.op = 'insert'; q.payload = payload; return b; },
    update(payload) { q.op = 'update'; q.payload = payload; return b; },
    delete() { q.op = 'delete'; return b; },
    single() { return Promise.resolve(resolver(q, 'single')); },
    maybeSingle() { return Promise.resolve(resolver(q, 'maybeSingle')); },
    then(f, r) { return Promise.resolve(resolver(q)).then(f, r); },
  };
  return b;
}

function resolver(q, modo) {
  const mapa = q.table === 'usuarios' ? estado.usuarios
    : q.table === 'motoristas' ? estado.motoristas : null;
  if (q.op === 'insert') {
    estado.eventos.push(`insert:${q.table}`);
    if (mapa) mapa.set(q.payload.id, { ...q.payload });
    return { data: null, error: null };
  }
  if (q.op === 'update') {
    estado.eventos.push(`update:${q.table}:${Object.keys(q.payload).join(',')}`);
    const alvo = aplicarFiltros(linhas(q.table), q.filtros);
    for (const row of alvo) Object.assign(row, q.payload);
    return { data: q.selectCols ? alvo.map((r) => ({ id: r.id })) : null, error: null };
  }
  if (q.op === 'delete') {
    estado.eventos.push(`delete:${q.table}`);
    for (const row of aplicarFiltros(linhas(q.table), q.filtros)) {
      if (mapa) mapa.delete(row.id);
    }
    return { data: null, error: null };
  }
  const rows = aplicarFiltros(linhas(q.table), q.filtros);
  if (modo === 'single') {
    return rows[0]
      ? { data: rows[0], error: null }
      : { data: null, error: { code: 'PGRST116', message: 'not found' } };
  }
  if (modo === 'maybeSingle') return { data: rows[0] || null, error: null };
  return { data: rows, error: null };
}

const supabaseMock = {
  from: (table) => builder(table),
  rpc: async (nome, args) => {
    estado.rpcCalls.push({ nome, args });
    estado.eventos.push(`rpc:${nome}`);
    if (estado.erroRpc) return { data: null, error: estado.erroRpc };
    const row = estado.usuarios.get(args.p_usuario_id);
    if (row) Object.assign(row, args.p_updates);
    return { data: row || null, error: null };
  },
  auth: {
    admin: {
      createUser: async ({ email }) => {
        const id = `uid-${++estado.seq}`;
        estado.authCriados.push(id);
        estado.eventos.push('auth:create');
        return { data: { user: { id, email } }, error: null };
      },
      deleteUser: async (id) => {
        estado.authDeletados.push(id);
        estado.eventos.push('auth:delete');
        return { data: null, error: null };
      },
    },
  },
  storage: {
    from: (bucket) => ({
      upload: async (path, buffer, opts) => {
        estado.eventos.push(`storage:upload:${bucket}`);
        if (estado.erroUpload) return { data: null, error: estado.erroUpload };
        if (bucket === 'avatars' && estado.bucketAvatarsAusente) {
          return { data: null, error: { message: 'Bucket not found' } };
        }
        estado.objetos.push({ bucket, path, buffer, contentType: opts.contentType });
        return { data: { path }, error: null };
      },
      getPublicUrl: (path) => ({
        data: { publicUrl: `https://${HOST}/storage/v1/object/public/${bucket}/${path}` },
      }),
      remove: async (paths) => {
        for (const path of paths) {
          estado.objetosRemovidos.push({ bucket, path });
          estado.objetos = estado.objetos.filter(
            (o) => !(o.bucket === bucket && o.path === path));
        }
        return { data: null, error: null };
      },
    }),
  },
};

// HEAD de leitura pública da URL final (publicarFotoPainel confere antes
// de gravar foto_url).
global.fetch = async (url, opts) => {
  estado.eventos.push(`fetch:${opts && opts.method}`);
  return { ok: true, status: 200 };
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  switch (request) {
    case '../config/supabase': return supabaseMock;
    case '../services/auth/sessionRevocationEvents':
      return { revogarSessoesDoUsuarioSeSec1: async () => {}, responderErroRevogacao: () => {} };
    case '../middlewares/requirePermission':
      return { ensureEffective: async () => ({ permissions: { 'users.manage': true } }) };
    case '../services/notificacaoService':
      return { criarParaEmpresa: async () => {}, criarParaUsuario: async () => {} };
    case '../services/planoLimiteService':
      return { avaliarLimiteMotoristas: async () => ({ ok: true }), montarErroLimiteMotoristas: () => ({}) };
    case '../services/motoristaCadastroEmailService':
      return { enviarEmailCadastroMotorista: async () => ({ enviado: true, confirmacao_enviada: true }) };
    case '../services/operationalScopeService':
      return {
        resolverEscopoOperacional: async () => ({ mode: 'FULL' }),
        recorteUnidade: () => null,
        precisaRecorteUnidade: () => false,
        podeAcessarUnidadeNoRecorte: () => true,
        usuarioAlcancavelNoRecorte: () => true,
      };
    case '../services/permissions/platformUsers':
      return {
        idsUsuariosPlataforma: async () => new Set(),
        usuarioAlvoEhPlataforma: async () => false,
      };
    case '../services/permissions/permissionProvisioning':
      return { assignTemplateByTipo: async () => ({ ok: true }) };
    case '../services/permissions/assignableTemplates':
      return {
        autorizarAtribuicao: async () => ({
          ok: true,
          template: { id: 't1', stable_key: 'administrador' },
          membership: null,
          escopo_rotulo: null,
        }),
      };
    default:
      return originalLoad.call(this, request, parent, isMain);
  }
};
const admin = require('../controllers/adminController');

// ─── Fixtures / helpers ──────────────────────────────────────────────────
async function fotoComExifDataUrl() {
  const base = await sharp({
    create: { width: 40, height: 20, channels: 3, background: { r: 180, g: 40, b: 40 } },
  }).jpeg().toBuffer();
  const comExif = await sharp(base)
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Make: 'TestCam', Model: 'X1' },
        IFD3: {
          GPSLatitudeRef: 'S', GPSLatitude: '15/1 5/1 0/1',
          GPSLongitudeRef: 'W', GPSLongitude: '47/1 55/1 0/1',
        },
      },
    })
    .jpeg()
    .toBuffer();
  assert.ok((await sharp(comExif).metadata()).exif, 'fixture precisa ter EXIF/GPS');
  return `data:image/jpeg;base64,${comExif.toString('base64')}`;
}

function mockRes() {
  return {
    code: null, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
const reqAdmin = (body, extra = {}) => ({
  body, empresa_id: 'e1', user: { uid: 'admin-1', is_super_admin: false }, ...extra,
});

async function assertObjetoSanitizado(objeto) {
  const meta = await sharp(objeto.buffer).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.exif, undefined, 'EXIF/GPS removido dos bytes publicados');
  assert.equal(meta.xmp, undefined);
  assert.ok(!meta.orientation || meta.orientation === 1);
  assert.equal(meta.width, 20, 'orientação 6 aplicada aos pixels (40x20 -> 20x40)');
  assert.equal(meta.height, 40);
  assert.ok(!objeto.buffer.includes(Buffer.from('TestCam')));
}

function semearUsuario(id, fotoUrl, tipo = 'admin') {
  estado.usuarios.set(id, {
    id, nome: 'Existente', email: `${id}@e.test`, tipo, status: 'ativo',
    empresa_id: 'e1', foto_url: fotoUrl, is_super_admin: false,
    permission_template_id: 't1',
  });
}

// ─── Cadastro ────────────────────────────────────────────────────────────
test('createUsuario com foto do painel: sanitiza, publica no Storage, grava só a URL', async () => {
  novoEstado();
  const res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 201, JSON.stringify(res.body));
  assert.equal(estado.objetos.length, 1);
  assert.equal(estado.objetos[0].bucket, 'avatars');
  assert.match(estado.objetos[0].path, /^uid-1\/profile_\d+_[0-9a-f-]+\.jpg$/);
  await assertObjetoSanitizado(estado.objetos[0]);
  const usuario = estado.usuarios.get('uid-1');
  assert.equal(usuario.foto_url,
    `https://${HOST}/storage/v1/object/public/avatars/${estado.objetos[0].path}`);
  assert.ok(!usuario.foto_url.startsWith('data:'));
  // Publicação (upload + HEAD) antes de gravar foto_url.
  const iUpload = estado.eventos.indexOf('storage:upload:avatars');
  const iHead = estado.eventos.indexOf('fetch:HEAD');
  const iGrava = estado.eventos.indexOf('update:usuarios:foto_url');
  assert.ok(iUpload >= 0 && iHead > iUpload && iGrava > iHead, estado.eventos.join(' '));
});

test('createMotorista com foto do painel: mesmo comportamento', async () => {
  novoEstado();
  const res = mockRes();
  await admin.createMotorista(reqAdmin({
    nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
    placa_veiculo: 'ABC1D23', paga_comissao: false,
    foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 201, JSON.stringify(res.body));
  assert.ok(estado.motoristas.get('uid-1'), 'linha de motorista criada');
  assert.equal(estado.objetos.length, 1);
  await assertObjetoSanitizado(estado.objetos[0]);
  const usuario = estado.usuarios.get('uid-1');
  assert.match(usuario.foto_url,
    new RegExp(`^https://${HOST}/storage/v1/object/public/avatars/uid-1/profile_`));
});

test('create sem foto e com foto inválida: sem upload; inválida nem cria identidade', async () => {
  novoEstado();
  let res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Sem Foto', email: 'sem@e.test', senha: 'abc12345', perfil_acesso_id: 't1',
  }), res);
  assert.equal(res.code, 201);
  assert.equal(estado.usuarios.get('uid-1').foto_url, null);
  assert.equal(estado.objetos.length, 0);

  for (const foto_url of [
    'https://exemplo.com/foto.jpg', // externa arbitrária
    `https://${HOST}/storage/v1/object/public/avatars/outro/profile_1.jpg`, // referência no criar
    'data:image/gif;base64,R0lGODlhAQABAAAAACw=', // GIF fora da allowlist
    'data:image/jpeg;base64,/9j/2Q==', // magic JPEG mas não decodifica
  ]) {
    novoEstado();
    res = mockRes();
    await admin.createMotorista(reqAdmin({
      nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
      paga_comissao: false, foto_url,
    }), res);
    assert.equal(res.code, 400, foto_url.slice(0, 60));
    assert.equal(estado.authCriados.length, 0, 'nada criado com foto inválida');
    assert.equal(estado.objetos.length, 0);
    assert.equal(estado.usuarios.size, 0);
  }
});

test('foto acima do teto de transporte: 400 com mensagem própria, nada criado', async () => {
  novoEstado();
  const gigante = Buffer.alloc(MAX_BYTES_DATA_URL + 1);
  Buffer.from([0xff, 0xd8, 0xff]).copy(gigante);
  const res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345', perfil_acesso_id: 't1',
    foto_url: `data:image/jpeg;base64,${gigante.toString('base64')}`,
  }), res);
  assert.equal(res.code, 400);
  assert.match(res.body.message, /muito grande/);
  assert.equal(estado.authCriados.length, 0);
});

test('bucket avatars ausente (151 pendente): fallback legado, bytes já sanitizados', async () => {
  novoEstado();
  estado.bucketAvatarsAusente = true;
  const res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 201, JSON.stringify(res.body));
  assert.equal(estado.objetos.length, 1);
  assert.equal(estado.objetos[0].bucket, 'comprovantes');
  assert.match(estado.objetos[0].path, /^avatars\/uid-1\/profile_/);
  await assertObjetoSanitizado(estado.objetos[0]);
  assert.match(estado.usuarios.get('uid-1').foto_url,
    /\/object\/public\/comprovantes\/avatars\/uid-1\//);
});

test('falha de Storage no cadastro: 500 e criação desfeita (sem usuário sem foto em silêncio)', async () => {
  novoEstado();
  estado.erroUpload = { message: 'storage indisponível' };
  const res = mockRes();
  await admin.createMotorista(reqAdmin({
    nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
    paga_comissao: false, foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(estado.usuarios.size, 0);
  assert.equal(estado.motoristas.size, 0);
  assert.deepEqual(estado.authDeletados, ['uid-1']);
  assert.equal(estado.objetos.length, 0);
});

// ─── Edição (usuário e motorista passam por updateUsuario) ──────────────
for (const tipo of ['admin', 'motorista']) {
  test(`updateUsuario (${tipo}) com foto nova: sanitiza, publica, grava só a URL`, async () => {
    novoEstado();
    semearUsuario('u1', null, tipo);
    const res = mockRes();
    await admin.updateUsuario(
      reqAdmin({ nome: 'Novo Nome', foto_url: await fotoComExifDataUrl() },
        { params: { id: 'u1' } }), res);
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(estado.objetos.length, 1);
    assert.match(estado.objetos[0].path, /^u1\/profile_/);
    await assertObjetoSanitizado(estado.objetos[0]);
    const usuario = estado.usuarios.get('u1');
    assert.equal(usuario.nome, 'Novo Nome');
    assert.match(usuario.foto_url,
      new RegExp(`^https://${HOST}/storage/v1/object/public/avatars/u1/profile_`));
    // A RPC da guarda de último admin recebeu a URL, nunca o data URL.
    assert.equal(estado.rpcCalls.length, 1);
    assert.equal(estado.rpcCalls[0].args.p_updates.foto_url, usuario.foto_url);
  });
}

test('grandfather: foto antiga idêntica (data URL ou externa) preserva sem republicar', async () => {
  for (const fotoAntiga of [await fotoComExifDataUrl(), 'https://exemplo.com/antiga.jpg']) {
    novoEstado();
    semearUsuario('u1', fotoAntiga);
    const res = mockRes();
    await admin.updateUsuario(
      reqAdmin({ nome: 'Só Nome', foto_url: fotoAntiga }, { params: { id: 'u1' } }), res);
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(estado.objetos.length, 0, 'sem republicação');
    assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga, 'valor antigo intacto');
    assert.equal(estado.usuarios.get('u1').nome, 'Só Nome');
    assert.ok(!('foto_url' in estado.rpcCalls[0].args.p_updates),
      'round-trip idêntico não regrava foto_url');
  }
});

test('grandfather não vira contorno: valor novo inválido/alheio é recusado', async () => {
  const fotoAntiga = 'https://exemplo.com/antiga.jpg';
  for (const foto_url of [
    'https://exemplo.com/nova.jpg', // externa nova
    `https://${HOST}/storage/v1/object/public/comprovantes/avatars/outro/profile_1.jpg`, // legado alheio c/ EXIF
    `https://${HOST}/storage/v1/object/public/avatars/outro/profile_1.jpg`, // avatar alheio
    'data:image/jpeg;base64,/9j/2Q==', // não decodifica
  ]) {
    novoEstado();
    semearUsuario('u1', fotoAntiga);
    const res = mockRes();
    await admin.updateUsuario(
      reqAdmin({ nome: 'X', foto_url }, { params: { id: 'u1' } }), res);
    assert.equal(res.code, 400, foto_url.slice(0, 70));
    assert.equal(estado.objetos.length, 0);
    assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga);
    assert.equal(estado.rpcCalls.length, 0, 'nenhuma escrita');
  }
});

test('referência ao próprio avatar e remover foto seguem funcionando', async () => {
  novoEstado();
  const propria = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_1.jpg`;
  semearUsuario('u1', null);
  let res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ foto_url: propria }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(estado.usuarios.get('u1').foto_url, propria);
  assert.equal(estado.objetos.length, 0);

  res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ foto_url: '' }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 200);
  assert.equal(estado.usuarios.get('u1').foto_url, '');
});

test('update falha depois de publicar: objeto removido e foto antiga preservada', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroRpc = { message: 'falha qualquer' };
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ nome: 'X', foto_url: await fotoComExifDataUrl() },
      { params: { id: 'u1' } }), res);
  assert.equal(res.code, 500);
  assert.equal(estado.objetos.length, 0, 'órfão removido');
  assert.equal(estado.objetosRemovidos.length, 1);
  assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga);
});

test('prepararFotoPainel sanitiza PNG e WebP do painel (não só JPEG)', async () => {
  const { prepararFotoPainel } = require('../services/fotoPainel');
  for (const [formato, mime] of [['png', 'image/png'], ['webp', 'image/webp']]) {
    const base = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 40, g: 120, b: 40 } },
    })[formato]().toBuffer();
    const comExif = await sharp(base)
      .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'TestCam' } } })
      [formato]()
      .toBuffer();
    const preparada = await prepararFotoPainel(
      `data:${mime};base64,${comExif.toString('base64')}`);
    assert.equal(preparada.acao, 'publicar');
    assert.equal(preparada.mime, mime);
    const meta = await sharp(preparada.buffer).metadata();
    assert.equal(meta.exif, undefined, formato);
    assert.equal(meta.width, 20, formato);
    assert.equal(meta.height, 40, formato);
  }
});

test('updateUsuario super-admin: foto nova publica e grava URL; grandfather sem update vazio', async () => {
  novoEstado();
  semearUsuario('u1', null);
  const reqSuper = (body) => ({
    body, params: { id: 'u1' }, empresa_id: 'e1',
    user: { uid: 'super-1', is_super_admin: true },
  });
  let res = mockRes();
  await admin.updateUsuario(reqSuper({ foto_url: await fotoComExifDataUrl() }), res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(estado.objetos.length, 1);
  await assertObjetoSanitizado(estado.objetos[0]);
  assert.match(estado.usuarios.get('u1').foto_url, /\/object\/public\/avatars\/u1\/profile_/);
  assert.equal(estado.rpcCalls.length, 0, 'super-admin não passa pela RPC');

  // Round-trip idêntico sozinho: 200 sem republicar e sem update vazio.
  const urlAtual = estado.usuarios.get('u1').foto_url;
  res = mockRes();
  await admin.updateUsuario(reqSuper({ foto_url: urlAtual }), res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(estado.objetos.length, 1);
  assert.equal(estado.usuarios.get('u1').foto_url, urlAtual);
});
