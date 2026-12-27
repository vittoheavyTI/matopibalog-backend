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
    erroDownload: null, // { error } do storage.download
    excecaoDownload: false,
    erroRemove: null, // { error } do storage.remove
    excecaoRemove: false,
    erroDeleteTabela: {}, // tabela -> { error }
    excecaoDeleteTabela: {}, // tabela -> true
    erroDeleteAuth: null,
    excecaoDeleteAuth: false,
    erroUpdateFotoUrl: null,
    headFalha: false,
    erroRevogacao: null, // objeto httpStatus lançado pela revogação
    excecaoEmailCadastro: false, // falha síncrona pós-foto (createMotorista)
    membershipAutorizacao: null, // membership devolvido pela autorização
    membershipFalha: false, // aplicarMembershipEscopo lança
    erroRestauracaoPerfil: null, // { error } no update de restauração (M1)
    excecaoUpdateFotoUrl: false,
    excecaoRestauracaoPerfil: false,
    eventosAuditoria: [], // inserts em permission_change_events (M1 residual)
    erroEventoAuditoria: null, // { error } no insert do evento
    rpcRestaurar155: 'ausente', // 'ausente' (pré-155) | 'ok' | { error }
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
    single() { return Promise.resolve().then(() => resolver(q, 'single')); },
    maybeSingle() { return Promise.resolve().then(() => resolver(q, 'maybeSingle')); },
    then(f, r) { return Promise.resolve().then(() => resolver(q)).then(f, r); },
  };
  return b;
}

function resolver(q, modo) {
  const mapa = q.table === 'usuarios' ? estado.usuarios
    : q.table === 'motoristas' ? estado.motoristas : null;
  if (q.op === 'insert') {
    estado.eventos.push(`insert:${q.table}`);
    if (q.table === 'permission_change_events') {
      if (estado.erroEventoAuditoria) return { data: null, error: estado.erroEventoAuditoria };
      estado.eventosAuditoria.push({ ...q.payload });
      return { data: null, error: null };
    }
    if (mapa) mapa.set(q.payload.id, { ...q.payload });
    return { data: null, error: null };
  }
  if (q.op === 'update') {
    estado.eventos.push(`update:${q.table}:${Object.keys(q.payload).join(',')}`);
    if (estado.erroUpdateFotoUrl && 'foto_url' in q.payload) {
      return { data: null, error: estado.erroUpdateFotoUrl };
    }
    if (estado.excecaoUpdateFotoUrl && 'foto_url' in q.payload) {
      throw new Error('update foto_url excepcionou');
    }
    if ('permission_template_id' in q.payload && q.payload.permission_template_id === null
      || 'permission_template_id' in q.payload && 'tipo' in q.payload) {
      if (estado.excecaoRestauracaoPerfil) throw new Error('restauração excepcionou');
      if (estado.erroRestauracaoPerfil) return { data: null, error: estado.erroRestauracaoPerfil };
    }
    const alvo = aplicarFiltros(linhas(q.table), q.filtros);
    for (const row of alvo) Object.assign(row, q.payload);
    return { data: q.selectCols ? alvo.map((r) => ({ id: r.id })) : null, error: null };
  }
  if (q.op === 'delete') {
    estado.eventos.push(`delete:${q.table}`);
    if (estado.excecaoDeleteTabela[q.table]) throw new Error(`delete ${q.table} excepcionou`);
    if (estado.erroDeleteTabela[q.table]) {
      return { data: null, error: estado.erroDeleteTabela[q.table] };
    }
    for (const row of aplicarFiltros(linhas(q.table), q.filtros)) {
      if (mapa) mapa.delete(row.id);
    }
    return { data: null, error: null };
  }
  const rows = aplicarFiltros(linhas(q.table), q.filtros);
  // Cópias, como o banco real: quem lê não vê mutações posteriores na
  // mesma referência (o snapshot do perfil anterior em M1 depende disso).
  if (modo === 'single') {
    return rows[0]
      ? { data: { ...rows[0] }, error: null }
      : { data: null, error: { code: 'PGRST116', message: 'not found' } };
  }
  if (modo === 'maybeSingle') return { data: rows[0] ? { ...rows[0] } : null, error: null };
  return { data: rows.map((r) => ({ ...r })), error: null };
}

const supabaseMock = {
  from: (table) => builder(table),
  rpc: async (nome, args) => {
    estado.rpcCalls.push({ nome, args });
    estado.eventos.push(`rpc:${nome}`);
    if (estado.erroRpc) return { data: null, error: estado.erroRpc };
    const row = estado.usuarios.get(args.p_usuario_id);
    if (nome === 'restaurar_template_anterior_guardando_ultimo_admin') {
      // Espelha o ambiente pré-155 por padrão: função inexistente no
      // schema cache -> backend cai no fallback. 'ok' simula a RPC
      // aplicada (restaura template+tipo e grava o evento na transação).
      if (estado.rpcRestaurar155 === 'ausente') {
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.restaurar_template_anterior_guardando_ultimo_admin in the schema cache' } };
      }
      if (estado.rpcRestaurar155 && estado.rpcRestaurar155.error) {
        return { data: null, error: estado.rpcRestaurar155.error };
      }
      if (row) {
        if (row.permission_template_id !== args.p_template_esperado) {
          return { data: null, error: { message: 'restauracao_template_divergente' } };
        }
        row.permission_template_id = args.p_template_id;
        if (args.p_tipo_anterior) row.tipo = args.p_tipo_anterior;
        estado.eventosAuditoria.push({
          action: 'user.template_changed',
          before_value: args.p_template_esperado,
          after_value: args.p_template_id,
          metadata: { restauracao_compensatoria: true, motivo: args.p_motivo },
        });
      }
      return { data: row || null, error: null };
    }
    if (nome === 'atribuir_template_guardando_ultimo_admin') {
      // Espelha a RPC real (072): recusa template null e sobrescreve tipo.
      if (!args.p_template_id) return { data: null, error: { message: 'guarda_admin_payload_invalido' } };
      if (row) {
        row.permission_template_id = args.p_template_id;
        row.tipo = args.p_template_id === 't-administrador' ? 'admin' : 'operador';
      }
      return { data: row || null, error: null };
    }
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
        estado.eventos.push('auth:delete');
        if (estado.excecaoDeleteAuth) throw new Error('deleteUser excepcionou');
        if (estado.erroDeleteAuth) return { data: null, error: estado.erroDeleteAuth };
        estado.authDeletados.push(id);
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
      download: async (path) => {
        estado.eventos.push(`storage:download:${bucket}`);
        if (estado.excecaoDownload) throw new Error('download excepcionou');
        if (estado.erroDownload) return { data: null, error: estado.erroDownload };
        const objeto = estado.objetos.find((o) => o.bucket === bucket && o.path === path);
        if (!objeto) return { data: null, error: { message: 'Object not found' } };
        return { data: new Blob([objeto.buffer]), error: null };
      },
      remove: async (paths) => {
        estado.eventos.push(`storage:remove:${bucket}`);
        if (estado.excecaoRemove) throw new Error('remove excepcionou');
        if (estado.erroRemove) return { data: null, error: estado.erroRemove };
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
  if (estado.headFalha) return { ok: false, status: 404 };
  return { ok: true, status: 200 };
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  switch (request) {
    case '../config/supabase': return supabaseMock;
    case '../services/auth/sessionRevocationEvents':
      return {
        revogarSessoesDoUsuarioSeSec1: async () => {
          if (estado.erroRevogacao) throw estado.erroRevogacao;
        },
        // Espelha o helper real (testado à parte em
        // sessionRevocationEvents.test.js): status/corpo originais +
        // extras mesclados.
        responderErroRevogacao: (res, error, extras = {}) => {
          if (error && typeof error.httpStatus === 'number' && typeof error.toPublic === 'function') {
            return res.status(error.httpStatus).json({ ...error.toPublic(), ...extras });
          }
          return res.status(500).json({ message: 'Erro ao revogar sessoes do usuario.', ...extras });
        },
      };
    case '../middlewares/requirePermission':
      return { ensureEffective: async () => ({ permissions: { 'users.manage': true } }) };
    case '../services/notificacaoService':
      return { criarParaEmpresa: async () => {}, criarParaUsuario: async () => {} };
    case '../services/planoLimiteService':
      return { avaliarLimiteMotoristas: async () => ({ ok: true }), montarErroLimiteMotoristas: () => ({}) };
    case '../services/motoristaCadastroEmailService':
      return {
        enviarEmailCadastroMotorista: () => {
          if (estado.excecaoEmailCadastro) throw new Error('email excepcionou pós-foto');
          return Promise.resolve({ enviado: true, confirmacao_enviada: true });
        },
      };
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
          membership: estado.membershipAutorizacao,
          escopo_rotulo: null,
        }),
      };
    case '../services/permissions/perfilPlanoEstrutura':
      return {
        aplicarMembershipEscopo: async () => {
          if (estado.membershipFalha) throw new Error('vínculo de escopo falhou');
        },
      };
    default:
      return originalLoad.call(this, request, parent, isMain);
  }
};
const admin = require('../controllers/adminController');

// ─── Fixtures / helpers ──────────────────────────────────────────────────
async function fotoComExifBuffer() {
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
  return comExif;
}
async function fotoComExifDataUrl() {
  return `data:image/jpeg;base64,${(await fotoComExifBuffer()).toString('base64')}`;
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

test('referência NOVA ao próprio avatar (legado e novo): baixa, sanitiza e republica em objeto novo', async () => {
  // Propriedade não prova ausência de metadados: objeto do próprio
  // usuário com EXIF/GPS, referenciado como valor NOVO, não pode ser
  // gravado como veio — baixa, sanitiza e republica; antigo intacto.
  for (const [bucket, path, url] of [
    ['comprovantes', 'avatars/u1/profile_1.jpg',
      `https://${HOST}/storage/v1/object/public/comprovantes/avatars/u1/profile_1.jpg`],
    ['avatars', 'u1/profile_1.jpg',
      `https://${HOST}/storage/v1/object/public/avatars/u1/profile_1.jpg`],
  ]) {
    novoEstado();
    const original = await fotoComExifBuffer();
    estado.objetos.push({ bucket, path, buffer: original, contentType: 'image/jpeg' });
    semearUsuario('u1', null);
    const res = mockRes();
    await admin.updateUsuario(
      reqAdmin({ foto_url: url }, { params: { id: 'u1' } }), res);
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(estado.objetos.length, 2, 'objeto novo publicado, antigo preservado');
    const antigo = estado.objetos.find((o) => o.bucket === bucket && o.path === path);
    assert.ok(antigo.buffer.equals(original), 'objeto antigo não sobrescrito nem alterado');
    const novoObjeto = estado.objetos.find((o) => o !== antigo);
    assert.equal(novoObjeto.bucket, 'avatars');
    assert.match(novoObjeto.path, /^u1\/profile_\d+_[0-9a-f-]+\.jpg$/);
    assert.notEqual(novoObjeto.path, path);
    await assertObjetoSanitizado(novoObjeto);
    const fotoUrl = estado.usuarios.get('u1').foto_url;
    assert.equal(fotoUrl,
      `https://${HOST}/storage/v1/object/public/avatars/${novoObjeto.path}`);
    assert.notEqual(fotoUrl, url, 'URL informada não é gravada como veio');
    assert.ok(estado.eventos.includes(`storage:download:${bucket}`), 'baixou a referência');
  }
});

test('grandfather de referência antiga idêntica: preserva sem baixar nem republicar', async () => {
  novoEstado();
  const antiga = `https://${HOST}/storage/v1/object/public/comprovantes/avatars/u1/profile_1.jpg`;
  estado.objetos.push({
    bucket: 'comprovantes', path: 'avatars/u1/profile_1.jpg',
    buffer: await fotoComExifBuffer(), contentType: 'image/jpeg',
  });
  semearUsuario('u1', antiga);
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ nome: 'Só Nome', foto_url: antiga }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(estado.usuarios.get('u1').foto_url, antiga);
  assert.equal(estado.objetos.length, 1, 'sem republicação');
  assert.ok(!estado.eventos.some((e) => e.startsWith('storage:download')),
    'foto antiga não alterada nem é baixada');
});

test('remover foto segue funcionando', async () => {
  novoEstado();
  semearUsuario('u1', `https://${HOST}/storage/v1/object/public/avatars/u1/profile_1.jpg`);
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ foto_url: '' }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 200);
  assert.equal(estado.usuarios.get('u1').foto_url, '');
});

test('referência nova inválida no processamento/download: recusa sem escrita', async () => {
  const url = `https://${HOST}/storage/v1/object/public/comprovantes/avatars/u1/profile_1.jpg`;
  // Objeto existe mas não decodifica (magic JPEG, corpo lixo).
  novoEstado();
  estado.objetos.push({
    bucket: 'comprovantes', path: 'avatars/u1/profile_1.jpg',
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]), contentType: 'image/jpeg',
  });
  semearUsuario('u1', null);
  let res = mockRes();
  await admin.updateUsuario(reqAdmin({ foto_url: url }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 400);
  assert.equal(estado.objetos.length, 1, 'nada publicado');
  assert.equal(estado.rpcCalls.length, 0, 'nenhuma escrita');

  // Objeto inexistente ({ error } not found) -> 400.
  novoEstado();
  semearUsuario('u1', null);
  res = mockRes();
  await admin.updateUsuario(reqAdmin({ foto_url: url }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 400);
  assert.equal(estado.rpcCalls.length, 0);

  // Download excepciona (infra) -> 500, sem escrita nem fallback p/ URL crua.
  novoEstado();
  estado.excecaoDownload = true;
  semearUsuario('u1', null);
  res = mockRes();
  await admin.updateUsuario(reqAdmin({ foto_url: url }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 500);
  assert.equal(estado.usuarios.get('u1').foto_url, null);
  assert.equal(estado.rpcCalls.length, 0);
});

test('falha de upload na edição: foto antiga preservada, nada gravado', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroUpload = { message: 'storage indisponível' };
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ foto_url: await fotoComExifDataUrl() }, { params: { id: 'u1' } }), res);
  assert.equal(res.code, 500);
  assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga);
  assert.equal(estado.objetos.length, 0);
  assert.equal(estado.rpcCalls.length, 0);
});

test('falha no banco ao gravar foto_url no cadastro: objeto removido e cadastro desfeito', async () => {
  novoEstado();
  estado.erroUpdateFotoUrl = { message: 'db indisponível' };
  const res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(estado.objetos.length, 0, 'objeto recém-publicado removido');
  assert.equal(estado.objetosRemovidos.length, 1);
  assert.equal(estado.usuarios.size, 0);
  assert.deepEqual(estado.authDeletados, ['uid-1']);
  assert.equal(res.body.compensacao_incompleta, undefined);
});

test('falha na compensação (objeto órfão): informa incompleta com identificador', async () => {
  novoEstado();
  estado.erroUpdateFotoUrl = { message: 'db indisponível' };
  estado.erroRemove = { message: 'remove recusado' }; // { error }, sem exceção
  const res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.ok(res.body.recuperacao.some((r) => r.etapa === 'storage'),
    JSON.stringify(res.body));
  assert.match(res.body.message, /incompleta/);
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação, não some em silêncio');
  assert.equal(estado.usuarios.size, 0);
  assert.deepEqual(estado.authDeletados, ['uid-1']);
});

test('falha na compensação do cadastro: { error } e exceção são detectados', async () => {
  // deleteUser retorna { error } (não lança): antes passava em silêncio.
  novoEstado();
  estado.erroUpload = { message: 'storage indisponível' };
  estado.erroDeleteAuth = { message: 'auth delete recusado' };
  let res = mockRes();
  await admin.createMotorista(reqAdmin({
    nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
    paga_comissao: false, foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'auth', id: 'uid-1' }]);
  assert.equal(estado.usuarios.size, 0, 'demais passos da compensação rodaram');
  assert.equal(estado.motoristas.size, 0);
  assert.deepEqual(estado.authDeletados, [], 'identidade não foi apagada — e isso é informado');

  // delete em usuarios excepciona: idem, demais passos rodam.
  novoEstado();
  estado.erroUpload = { message: 'storage indisponível' };
  estado.excecaoDeleteTabela = { usuarios: true };
  res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'usuarios', id: 'uid-1' }]);
  assert.deepEqual(estado.authDeletados, ['uid-1'], 'Auth apagado apesar da falha anterior');
});

test('falha na compensação da edição (remove excepciona): informa incompleta', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroRpc = { message: 'falha qualquer' };
  estado.excecaoRemove = true;
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ nome: 'X', foto_url: await fotoComExifDataUrl() },
      { params: { id: 'u1' } }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga, 'foto antiga preservada');
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação');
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

// ─── M1: alterarPerfilDeAcesso restaura estado anterior real ─────────────
function semearAlvoPerfil({ templateAnterior, tipoAnterior }) {
  novoEstado();
  estado.usuarios.set('u1', {
    id: 'u1', nome: 'Alvo', email: 'u1@e.test', tipo: tipoAnterior,
    status: 'ativo', empresa_id: 'e1', foto_url: null,
    is_super_admin: false, permission_template_id: templateAnterior,
  });
  estado.membershipAutorizacao = { scope_level: 'filial' };
  estado.membershipFalha = true;
}
const reqPerfil = () => reqAdmin(
  { perfil_acesso_id: 't-operador', escopo: {} }, { params: { id: 'u1' } });

test('M1: vínculo falha e anterior era null -> restaura permission_template_id=null e tipo', async () => {
  semearAlvoPerfil({ templateAnterior: null, tipoAnterior: 'admin' });
  const res = mockRes();
  await admin.alterarPerfilDeAcesso(reqPerfil(), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.match(res.body.message, /perfil anterior foi mantido/);
  assert.equal(res.body.compensacao_incompleta, undefined);
  const alvo = estado.usuarios.get('u1');
  assert.equal(alvo.permission_template_id, null, 'template novo não permanece');
  assert.equal(alvo.tipo, 'admin', 'tipo sobrescrito pela RPC também volta');
  // M1 residual: restauração null grava evento de auditoria (a RPC não
  // roda nesse caminho; sem isto a trilha só teria a atribuição nova).
  assert.equal(estado.eventosAuditoria.length, 1);
  assert.equal(estado.eventosAuditoria[0].action, 'user.template_changed');
  assert.equal(estado.eventosAuditoria[0].before_value, 't-operador');
  assert.equal(estado.eventosAuditoria[0].after_value, null);
  assert.equal(estado.eventosAuditoria[0].metadata.restauracao_compensatoria, true);
});

test('M1 residual: evento de auditoria falha -> restaurado, mas compensação incompleta', async () => {
  semearAlvoPerfil({ templateAnterior: null, tipoAnterior: 'admin' });
  estado.erroEventoAuditoria = { message: 'insert recusado' };
  const res = mockRes();
  await admin.alterarPerfilDeAcesso(reqPerfil(), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(estado.usuarios.get('u1').permission_template_id, null, 'restauração aconteceu');
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'perfil_anterior_auditoria', id: 'u1' }]);
  assert.match(res.body.message, /perfil anterior foi restaurado/);
});

test('M1: vínculo falha e anterior tinha template -> restaura template e tipo anteriores', async () => {
  semearAlvoPerfil({ templateAnterior: 't-administrador', tipoAnterior: 'admin' });
  const res = mockRes();
  await admin.alterarPerfilDeAcesso(reqPerfil(), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(res.body.compensacao_incompleta, undefined);
  const alvo = estado.usuarios.get('u1');
  assert.equal(alvo.permission_template_id, 't-administrador');
  assert.equal(alvo.tipo, 'admin');
});

test('M1: restauração retorna { error } -> compensação incompleta, sem declarar mantido', async () => {
  semearAlvoPerfil({ templateAnterior: null, tipoAnterior: 'admin' });
  estado.erroRestauracaoPerfil = { message: 'update recusado' };
  const res = mockRes();
  await admin.alterarPerfilDeAcesso(reqPerfil(), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'perfil_anterior', id: 'u1' }]);
  assert.match(res.body.message, /nem restaurar o perfil anterior/);
});

test('M1: restauração excepciona -> compensação incompleta', async () => {
  semearAlvoPerfil({ templateAnterior: null, tipoAnterior: 'admin' });
  estado.excecaoRestauracaoPerfil = true;
  const res = mockRes();
  await admin.alterarPerfilDeAcesso(reqPerfil(), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'perfil_anterior', id: 'u1' }]);
});

// ─── M4: exceção depois de publicar a foto no cadastro ───────────────────
test('M4: createMotorista excepciona pós-foto -> objeto removido e cadastro desfeito', async () => {
  novoEstado();
  estado.excecaoEmailCadastro = true;
  // Objeto preexistente de outro usuário: nunca é tocado.
  estado.objetos.push({ bucket: 'avatars', path: 'outro/profile_0.jpg', buffer: Buffer.from('x') });
  const res = mockRes();
  await admin.createMotorista(reqAdmin({
    nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
    placa_veiculo: 'ABC1D23', paga_comissao: false,
    foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(res.body.compensacao_incompleta, undefined, 'compensação integral');
  assert.equal(estado.objetos.length, 1, 'só resta o objeto preexistente');
  assert.equal(estado.objetos[0].path, 'outro/profile_0.jpg');
  assert.equal(estado.usuarios.size, 0);
  assert.deepEqual(estado.authDeletados, ['uid-1']);
});

test('M4: createMotorista pós-foto + remove { error } -> órfão registrado p/ reconciliação', async () => {
  novoEstado();
  estado.excecaoEmailCadastro = true;
  estado.erroRemove = { message: 'remove recusado' };
  const res = mockRes();
  await admin.createMotorista(reqAdmin({
    nome: 'Mot', email: 'mot@e.test', senha: 'abc12345', cpf: '12345678901',
    placa_veiculo: 'ABC1D23', paga_comissao: false,
    foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.match(res.body.recuperacao[0].id, /^avatars\/uid-1\/profile_/);
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação');
});

test('M4: createUsuario excepciona pós-foto + remove excepciona -> órfão registrado', async () => {
  novoEstado();
  estado.excecaoRemove = true;
  let primeiraResposta = true;
  const res = {
    code: null, body: null,
    status(c) { this.code = c; return this; },
    json(b) {
      if (primeiraResposta) { primeiraResposta = false; throw new Error('resposta excepcionou pós-foto'); }
      this.body = b; return this;
    },
  };
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.match(res.body.recuperacao[0].id, /^avatars\/uid-1\/profile_/);
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação');
  assert.equal(estado.usuarios.size, 0, 'cadastro desfeito');
});

// ─── M5: updateUsuario catch específico + geral ──────────────────────────
test('M5: revogação falha DEPOIS da escrita -> foto nova vigente não é removida, erro preservado', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroRevogacao = {
    httpStatus: 503, message: 'revogacao indisponivel',
    toPublic: () => ({ message: 'Sessões não revogadas.' }),
  };
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ status: 'inativo', foto_url: await fotoComExifDataUrl() },
      { params: { id: 'u1' } }), res);
  assert.equal(res.code, 503, JSON.stringify(res.body));
  assert.equal(res.body.message, 'Sessões não revogadas.', 'erro original não mascarado');
  assert.equal(res.body.compensacao_incompleta, undefined, 'sem órfão: escrita concluiu');
  assert.equal(estado.objetos.length, 1, 'foto nova NÃO removida');
  assert.equal(estado.objetosRemovidos.length, 0);
  assert.match(estado.usuarios.get('u1').foto_url, /avatars\/u1\/profile_/);
  assert.equal(estado.usuarios.get('u1').status, 'inativo');
});

test('M5: update recusado 409 (último admin) pós-foto + remove { error } -> flag preservada', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroRpc = { message: 'ultimo_admin_da_empresa' };
  estado.erroRemove = { message: 'remove recusado' };
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ nome: 'X', foto_url: await fotoComExifDataUrl() },
      { params: { id: 'u1' } }), res);
  assert.equal(res.code, 409, JSON.stringify(res.body));
  assert.match(res.body.message, /último administrador/);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga);
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação');
});

test('M5: catch geral com remove { error } -> flag + recuperação (sem exceção)', async () => {
  novoEstado();
  const fotoAntiga = `https://${HOST}/storage/v1/object/public/avatars/u1/profile_0.jpg`;
  semearUsuario('u1', fotoAntiga);
  estado.erroRpc = { message: 'falha qualquer' };
  estado.erroRemove = { message: 'remove recusado' };
  const res = mockRes();
  await admin.updateUsuario(
    reqAdmin({ nome: 'X', foto_url: await fotoComExifDataUrl() },
      { params: { id: 'u1' } }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.match(res.body.recuperacao[0].id, /^avatars\/u1\/profile_/);
  assert.equal(estado.usuarios.get('u1').foto_url, fotoAntiga);
});

test('M4: gravar foto_url excepciona (não { error }) -> objeto removido/registrado', async () => {
  novoEstado();
  estado.excecaoUpdateFotoUrl = true;
  let res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500, JSON.stringify(res.body));
  assert.equal(estado.objetos.length, 0, 'objeto recém-publicado removido');
  assert.equal(estado.usuarios.size, 0, 'cadastro desfeito');

  novoEstado();
  estado.excecaoUpdateFotoUrl = true;
  estado.erroRemove = { message: 'remove recusado' };
  res = mockRes();
  await admin.createUsuario(reqAdmin({
    nome: 'Ana', email: 'ana@e.test', senha: 'abc12345',
    perfil_acesso_id: 't1', foto_url: await fotoComExifDataUrl(),
  }), res);
  assert.equal(res.code, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao[0].etapa, 'storage');
  assert.equal(estado.objetos.length, 1, 'órfão preservado p/ recuperação');
});

// Mapeamento 503 da fila do Sharp (sequência #915/#918, 2026-12-27):
// fila cheia/timeout é serviço ocupado, não imagem inválida — perfil e
// painel respondem 503, nunca 415/429.
test('fila Sharp cheia/timeout → 503 no painel e no perfil', async () => {
  const { prepararFotoPainel, ErroFotoPainel } = require('../services/fotoPainel');
  const dataUrl = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff]).toString('base64');
  for (const codigo of ['imagem_fila_cheia', 'imagem_fila_timeout']) {
    await assert.rejects(
      prepararFotoPainel(dataUrl, {
        sanitizar: async () => { const e = new Error(codigo); e.codigo = codigo; throw e; },
      }),
      (e) => e instanceof ErroFotoPainel && e.status === 503,
      `painel: ${codigo} deve mapear 503`);
  }
  // Perfil: assert de fonte do mapeamento no handler real (mesmo padrão
  // dos testes de fonte deste repo) — os dois códigos, status 503.
  const fonte = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'controllers', 'authController.js'), 'utf8');
  assert.match(fonte,
    /imagem_fila_cheia' \|\| sanitizarErr\.codigo === 'imagem_fila_timeout'\) \{\s*\n\s*return res\.status\(503\)/,
    'perfil: fila cheia/timeout deve mapear 503');
  assert.doesNotMatch(fonte, /imagem_fila_cheia'\) return res\.status\(429\)/,
    'perfil: 429 antigo da fila não pode voltar');
});
