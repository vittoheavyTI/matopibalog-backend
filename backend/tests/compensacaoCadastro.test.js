'use strict';

// Compensação de cadastro (auditoria 2026-12-27, PR #918): exclusão
// compensatória que retorna { error } SEM lançar (padrão do cliente
// Supabase) não pode passar em silêncio — antes, rollbacks com
// try/catch ou .catch(() => {}) declaravam reversão integral e
// sobrava órfão. Aqui: helper unitário (exceção E { error }) +
// integração nos fluxos que criam usuário/motorista/Auth/empresa
// (register autônomo, registerEmpresa, upload de foto de perfil,
// importação em lote, provisionamento de empresa).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const sharp = require('sharp');
const {
  executarCompensacao, compensarIdentidade,
  camposCompensacaoIncompleta, mensagemComCompensacao,
} = require('../services/compensacaoCadastro');

const loggerSilencioso = { error: () => {} };
// B1: passo com falha permanente repete até 3x; a ORDEM dos passos é a
// sequência sem repetições consecutivas.
const ordemPassos = (lista) => lista.filter((v, i) => v !== lista[i - 1]);

// ─── Helper ──────────────────────────────────────────────────────────────
test('executarCompensacao detecta { error } e exceção, sem parar nos demais passos', async () => {
  const rodaram = [];
  const resultado = await executarCompensacao('teste', [
    { etapa: 'usuarios', id: 'u1', executar: async () => { rodaram.push('usuarios'); return { error: { message: 'recusado' } }; } },
    { etapa: 'auth', id: 'u1', executar: async () => { rodaram.push('auth'); throw new Error('excepcionou'); } },
    { etapa: 'empresas', id: 'e1', executar: async () => { rodaram.push('empresas'); return { error: null }; } },
  ], { logger: loggerSilencioso, tentativas: 1 });
  assert.deepEqual(rodaram, ['usuarios', 'auth', 'empresas']);
  assert.equal(resultado.completa, false);
  assert.deepEqual(resultado.falhas.map((f) => f.etapa), ['usuarios', 'auth']);
  // B2: protocolo citável na resposta pública, sem ids.
  assert.match(resultado.protocolo, /^[0-9a-f-]{36}$/);
  assert.deepEqual(camposCompensacaoIncompleta(resultado),
    { compensacao_incompleta: true, protocolo_compensacao: resultado.protocolo });
  assert.deepEqual(
    camposCompensacaoIncompleta(resultado, { incluirIds: true }).recuperacao,
    [{ etapa: 'usuarios', id: 'u1' }, { etapa: 'auth', id: 'u1' }]);
  assert.match(mensagemComCompensacao('Falhou.', resultado), /incompleta/);
  assert.equal(mensagemComCompensacao('Falhou.', { completa: true, falhas: [] }), 'Falhou.');
  assert.deepEqual(camposCompensacaoIncompleta({ completa: true, falhas: [] }), {});
});

test('B1: retry curto recupera falha transitória ({ error } e exceção); naoRepetir não repete', async () => {
  let chamadasErro = 0;
  let chamadasExcecao = 0;
  let chamadasNaoRepetir = 0;
  const resultado = await executarCompensacao('teste', [
    { etapa: 'usuarios', id: 'u1', executar: async () => {
      chamadasErro += 1;
      return chamadasErro < 3 ? { error: { message: 'transitório' } } : { error: null };
    } },
    { etapa: 'auth', id: 'u1', executar: async () => {
      chamadasExcecao += 1;
      if (chamadasExcecao < 2) throw new Error('transitório');
      return { error: null };
    } },
    { etapa: 'permission_templates', id: 'e1', executar: async () => {
      chamadasNaoRepetir += 1;
      return { error: { message: 'referência viva', naoRepetir: true } };
    } },
  ], { logger: loggerSilencioso, dormir: async () => {} });
  assert.equal(chamadasErro, 3);
  assert.equal(chamadasExcecao, 2);
  assert.equal(chamadasNaoRepetir, 1);
  assert.equal(resultado.completa, false);
  assert.deepEqual(resultado.falhas.map((f) => [f.etapa, f.tentativas]),
    [['permission_templates', 1]]);
});

test('B1: falha permanente esgota 3 tentativas e registra tentativas + protocolo no log', async () => {
  const logs = [];
  let chamadas = 0;
  const resultado = await executarCompensacao('teste', [
    { etapa: 'usuarios', id: 'u1', executar: async () => {
      chamadas += 1; return { error: { message: 'recusado' } };
    } },
  ], { logger: { error: (m) => logs.push(m) }, dormir: async () => {} });
  assert.equal(chamadas, 3);
  assert.equal(resultado.falhas[0].tentativas, 3);
  assert.match(logs[0], new RegExp(`protocolo=${resultado.protocolo}`));
  assert.match(logs[0], /tentativas=3/);
});

// Mock genérico p/ compensarIdentidade: registra deletes na ordem e
// responde selects de templates/referências conforme o cenário.
function supabaseCompensacao(cenario = {}) {
  const ordem = [];
  const supabase = {
    from: (tabela) => {
      const chain = {
        _delete: false,
        select() { return this; },
        in() { return this; },
        delete() { this._delete = true; return this; },
        eq() {
          if (this._delete) ordem.push(tabela);
          return this;
        },
        then(resolve, reject) {
          if (this._delete) {
            if ((cenario.excecaoDelete || {})[tabela]) {
              return reject(new Error(`delete ${tabela} excepcionou`));
            }
            return resolve({ data: null, error: (cenario.erroDelete || {})[tabela] || null });
          }
          if (tabela === 'permission_templates') {
            return resolve({ data: cenario.templates || [], error: cenario.erroSelectTemplates || null });
          }
          if (tabela === 'usuarios') {
            return resolve({ data: cenario.referenciando || [], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
    auth: { admin: { deleteUser: async () => { ordem.push('auth'); return { error: null }; } } },
  };
  return { supabase, ordem };
}

test('M2: com prova de nascimento, apaga motoristas -> usuarios -> auth -> empresas -> templates -> overrides', async () => {
  const { supabase, ordem } = supabaseCompensacao({ templates: [{ id: 't1' }, { id: 't2' }] });
  const resultado = await compensarIdentidade(supabase, {
    contexto: 'teste', uid: 'u1', tabelas: ['motoristas', 'usuarios'], empresaId: 'e1',
    empresaCriadaNestaRequisicao: true, logger: loggerSilencioso,
  });
  assert.equal(resultado.completa, true, JSON.stringify(resultado));
  assert.deepEqual(ordem, [
    'motoristas', 'usuarios', 'auth', 'empresas',
    'permission_templates', 'user_permission_overrides',
  ]);
});

test('M2: sem prova de nascimento, NÃO apaga empresa nem templates/overrides e registra incompleta', async () => {
  const { supabase, ordem } = supabaseCompensacao({ templates: [{ id: 't1' }] });
  const resultado = await compensarIdentidade(supabase, {
    contexto: 'teste', uid: 'u1', tabelas: ['usuarios'], empresaId: 'e1',
    logger: loggerSilencioso,
  });
  assert.equal(resultado.completa, false);
  // Garantia de não exclusão (frente C): empresa preexistente passada por
  // erro de chamador é preservada inteira — só a identidade criada na
  // requisição é desfeita.
  assert.deepEqual(ordem, ['usuarios', 'auth'], 'empresa/templates/overrides preservados');
  assert.deepEqual(resultado.falhas.map((f) => f.etapa),
    ['empresas', 'permission_templates', 'user_permission_overrides']);
  assert.ok(resultado.protocolo, 'protocolo p/ reconciliação');
});

test('M2: template ainda referenciado por usuário existente não é apagado', async () => {
  const { supabase, ordem } = supabaseCompensacao({
    templates: [{ id: 't1' }],
    referenciando: [{ id: 'outro-usuario', empresa_id: 'outra-empresa' }],
  });
  const resultado = await compensarIdentidade(supabase, {
    contexto: 'teste', empresaId: 'e1', apagarAuth: false,
    empresaCriadaNestaRequisicao: true, logger: loggerSilencioso,
  });
  assert.equal(resultado.completa, false);
  assert.ok(!ordem.includes('permission_templates'), 'referência viva preservada');
  assert.ok(ordem.includes('user_permission_overrides'), 'demais passos seguem');
  assert.deepEqual(resultado.falhas.map((f) => f.etapa), ['permission_templates']);
});

test('M2: empresa não removida ({ error }) preserva templates junto dela', async () => {
  const { supabase, ordem } = supabaseCompensacao({
    templates: [{ id: 't1' }],
    erroDelete: { empresas: { message: 'fk recusou' } },
  });
  const resultado = await compensarIdentidade(supabase, {
    contexto: 'teste', empresaId: 'e1', apagarAuth: false,
    empresaCriadaNestaRequisicao: true, logger: loggerSilencioso,
  });
  assert.equal(resultado.completa, false);
  assert.deepEqual(ordemPassos(ordem), ['empresas'], 'sem apagar templates de empresa sobrevivente');
  assert.deepEqual(resultado.falhas.map((f) => f.etapa), ['empresas']);
});

test('M2: delete de templates com { error } e exceção de overrides viram incompleta', async () => {
  const { supabase } = supabaseCompensacao({
    templates: [{ id: 't1' }],
    erroDelete: { permission_templates: { message: 'delete recusado' } },
    excecaoDelete: { user_permission_overrides: true },
  });
  const resultado = await compensarIdentidade(supabase, {
    contexto: 'teste', empresaId: 'e1', apagarAuth: false,
    empresaCriadaNestaRequisicao: true, logger: loggerSilencioso,
  });
  assert.equal(resultado.completa, false);
  assert.deepEqual(resultado.falhas.map((f) => f.etapa),
    ['permission_templates', 'user_permission_overrides']);
});

// ─── Harness authController ──────────────────────────────────────────────
function carregarAuthController(cenario = {}) {
  const chamadas = { deletes: [], inserts: [], deleteUsers: [], uploads: [], removes: [] };
  const supabaseMock = {
    // Require tardio do permissionProvisioning (template) cai aqui:
    // cenario.templateFalha simula atribuição recusada.
    rpc: async () => (cenario.templateFalha
      ? { data: null, error: { message: 'template falhou' } }
      : { data: null, error: null }),
    auth: {
      admin: {
        async createUser() {
          if (cenario.authError) return { data: null, error: cenario.authError };
          return { data: { user: { id: 'user-1' } }, error: null };
        },
        async deleteUser(id) {
          chamadas.deleteUsers.push(id);
          if (cenario.excecaoDeleteAuth) throw new Error('deleteUser excepcionou');
          return { error: cenario.erroDeleteAuth || null };
        },
      },
    },
    from(tabela) {
      const chain = {
        _delete: false, _update: null,
        select() { return this; },
        eq(coluna, valor) {
          if (this._delete) chamadas.deletes.push({ tabela, coluna, valor });
          return this;
        },
        not() { return this; }, in() { return this; }, order() { return this; },
        limit() { return this; },
        delete() { this._delete = true; return this; },
        update(payload) { this._update = payload; return this; },
        async maybeSingle() {
          if (tabela === 'planos') return { data: { id: 'plano-1', dias_trial: 7, ativo: true }, error: null };
          return { data: null, error: null };
        },
        async insert(payload) {
          chamadas.inserts.push({ tabela, payload });
          return { error: (cenario.insertErrors || {})[tabela] || null };
        },
        then(resolve, reject) {
          if (this._delete) {
            const erro = (cenario.deleteErrors || {})[tabela];
            return resolve({ data: null, error: erro || null });
          }
          if (this._update) {
            const erro = (cenario.updateErrors || {})[tabela];
            return resolve({ data: erro ? null : [{ id: 'user-1' }], error: erro || null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
    storage: {
      from: (bucket) => ({
        upload: async (path, buffer) => {
          chamadas.uploads.push({ bucket, path, buffer });
          return { data: { path }, error: cenario.erroUpload || null };
        },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://exemplo.test/${bucket}/${path}` } }),
        remove: async (paths) => {
          chamadas.removes.push({ bucket, paths });
          if (cenario.excecaoRemove) throw new Error('remove excepcionou');
          return { data: null, error: cenario.erroRemove || null };
        },
      }),
    },
  };
  const originalLoad = Module._load;
  const controllerPath = require.resolve('../controllers/authController');
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '../services/empresaService') {
      return {
        criarEmpresaCompleta: async () => cenario.resultadoEmpresaService
          || ({ empresa: { id: 'empresa-nova' }, error: null }),
      };
    }
    if (request === '../services/notificacaoService') {
      return { criarParaUsuario: async () => {}, criarParaEmpresa: async () => {} };
    }
    if (request === '@supabase/supabase-js') return { createClient: () => ({ auth: {} }) };
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(controllerPath);
  Module._load = originalLoad;
  delete require.cache[controllerPath];
  return { controller, chamadas };
}

function resMock() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('register autônomo: compensação com { error } e exceção informa incompleta (sem ids no corpo público)', async () => {
  const { controller, chamadas } = carregarAuthController({
    insertErrors: { motoristas: { message: 'boom' } },
    deleteErrors: { usuarios: { message: 'delete recusado' } },
    excecaoDeleteAuth: true,
  });
  const res = resMock();
  await controller.register({
    body: {
      nome: 'Autonomo', email: 'auto@example.com', senha: 'abc12345',
      documento_billing: '123.456.789-09',
    },
  }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.match(res.body.message, /incompleta/);
  assert.equal(res.body.recuperacao, undefined, 'fluxo público não expõe identificadores');
  // Todos os passos tentados, inclusive a empresa por último.
  assert.deepEqual(ordemPassos(chamadas.deletes.map((d) => d.tabela)),
    ['usuarios', 'empresas', 'permission_templates', 'user_permission_overrides']);
  assert.deepEqual([...new Set(chamadas.deleteUsers)], ['user-1']);
});

test('M3: register autônomo propaga compensacao_incompleta do empresaService, sem ids', async () => {
  const { controller } = carregarAuthController({
    resultadoEmpresaService: {
      empresa: null, status: 500,
      error: 'Não foi possível concluir o provisionamento. A reversão do cadastro ficou incompleta; contate o suporte.',
      compensacao_incompleta: true,
      recuperacao: [{ etapa: 'empresas', id: 'empresa-nova' }],
    },
  });
  const res = resMock();
  await controller.register({
    body: {
      nome: 'Autonomo', email: 'auto@example.com', senha: 'abc12345',
      documento_billing: '123.456.789-09',
    },
  }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.compensacao_incompleta, true, 'flag não desaparece no controller');
  assert.equal(res.body.recuperacao, undefined, 'público não recebe ids');
  assert.match(res.body.message, /incompleta/);
});

test('M3: registerEmpresa propaga compensacao_incompleta do empresaService, sem ids', async () => {
  const { controller } = carregarAuthController({
    resultadoEmpresaService: {
      empresa: null, status: 500,
      error: 'Não foi possível concluir o provisionamento. A reversão do cadastro ficou incompleta; contate o suporte.',
      compensacao_incompleta: true,
      recuperacao: [{ etapa: 'permission_templates', id: 'empresa-nova' }],
    },
  });
  const res = resMock();
  await controller.registerEmpresa({
    body: { nome: 'Dona', email: 'dona@example.com', senha: 'abc12345', empresa: 'Transportes' },
  }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.equal(res.body.recuperacao, undefined);
});

test('registerEmpresa: template falha e delete Auth retorna { error } -> incompleta', async () => {
  const { controller, chamadas } = carregarAuthController({
    templateFalha: true,
    erroDeleteAuth: { message: 'auth delete recusado' },
  });
  const res = resMock();
  await controller.registerEmpresa({
    body: { nome: 'Dona', email: 'dona@example.com', senha: 'abc12345', empresa: 'Transportes' },
  }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.compensacao_incompleta, true);
  assert.deepEqual(ordemPassos(chamadas.deletes.map((d) => d.tabela)),
    ['usuarios', 'empresas', 'permission_templates', 'user_permission_overrides']);
  assert.deepEqual([...new Set(chamadas.deleteUsers)], ['user-1']);
});

async function fotoExifBuffer() {
  const base = await sharp({
    create: { width: 40, height: 20, channels: 3, background: { r: 40, g: 40, b: 180 } },
  }).jpeg().toBuffer();
  return sharp(base)
    .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'TestCam' } } })
    .jpeg().toBuffer();
}

test('uploadFotoPerfil: substituição publica só bytes sanitizados', async () => {
  const { controller, chamadas } = carregarAuthController();
  const fetchOriginal = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200 });
  try {
    const res = resMock();
    await controller.uploadFotoPerfil({
      user: { uid: 'u1' },
      file: { buffer: await fotoExifBuffer(), mimetype: 'image/jpeg' },
    }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(chamadas.uploads.length, 1);
    const meta = await sharp(chamadas.uploads[0].buffer).metadata();
    assert.equal(meta.exif, undefined);
    assert.equal(meta.width, 20);
    assert.equal(meta.height, 40);
  } finally { global.fetch = fetchOriginal; }
});

test('uploadFotoPerfil: falha no banco + remove { error } informa incompleta, foto anterior mantida', async () => {
  const { controller, chamadas } = carregarAuthController({
    updateErrors: { usuarios: { message: 'db indisponível' } },
    erroRemove: { message: 'remove recusado' },
  });
  const fetchOriginal = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200 });
  try {
    const res = resMock();
    await controller.uploadFotoPerfil({
      user: { uid: 'u1' },
      file: { buffer: await fotoExifBuffer(), mimetype: 'image/jpeg' },
    }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.compensacao_incompleta, true);
    assert.match(res.body.message, /foto anterior foi mantida/);
    assert.equal(chamadas.removes.length, 1);
  } finally { global.fetch = fetchOriginal; }
});

test('uploadFotoPerfil: imagem não decodificável falha no processamento, sem upload', async () => {
  const { controller, chamadas } = carregarAuthController();
  const res = resMock();
  await controller.uploadFotoPerfil({
    user: { uid: 'u1' },
    file: { buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]), mimetype: 'image/jpeg' },
  }, res);
  assert.equal(res.statusCode, 415);
  assert.equal(chamadas.uploads.length, 0);
});

// ─── Importação em lote ──────────────────────────────────────────────────
test('importação: linha falha e compensação retorna { error } -> linha marca incompleta com recuperação', async () => {
  const chamadas = { deletes: [], deleteUsers: [] };
  const supabaseMock = {
    auth: {
      admin: {
        createUser: async () => ({ data: { user: { id: 'mot-1' } }, error: null }),
        deleteUser: async (id) => {
          chamadas.deleteUsers.push(id);
          return { error: { message: 'auth delete recusado' } };
        },
      },
    },
    from(tabela) {
      const chain = {
        _delete: false, _insert: false, _update: false,
        select() { return this; },
        eq(coluna, valor) {
          if (this._delete) chamadas.deletes.push({ tabela, valor });
          return this;
        },
        delete() { this._delete = true; return this; },
        insert() { this._insert = true; return this; },
        update() { this._update = true; return this; },
        async maybeSingle() { return { data: null, error: null }; },
        async single() {
          if (tabela === 'importacao_motoristas_lotes') return { data: { id: 'lote-1' }, error: null };
          if (tabela === 'empresas') return { data: { tipo: 'transportadora' }, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (this._delete) return resolve({ data: null, error: null });
          if (this._insert && tabela === 'motoristas') {
            return resolve({ data: null, error: { message: 'insert motoristas falhou' } });
          }
          if (this._insert || this._update) return resolve({ data: null, error: null });
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
  const originalLoad = Module._load;
  const controllerPath = require.resolve('../controllers/importacaoMotoristasController');
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '../services/planoLimiteService') {
      return { avaliarLimiteMotoristas: async () => ({ ok: true, ilimitado: true }) };
    }
    if (request === '../services/notificacaoService') return { criarParaUsuario: async () => {} };
    if (request === '../services/motoristaCadastroEmailService') {
      return { enviarEmailCadastroMotorista: async () => ({ enviado: true }) };
    }
    if (request === '../services/importacaoMotoristas') {
      return {
        mensagemErroLinha: (e) => e.message || 'erro',
        validarLinhas: (linhas) => linhas.map((dados, i) => ({
          linha: i + 1, valida: true, erros: [], dados,
        })),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(controllerPath);
  Module._load = originalLoad;
  delete require.cache[controllerPath];

  const res = resMock();
  await controller.confirmar({
    empresa_id: 'e1', user: { uid: 'admin-1' },
    body: {
      lote_key: 'lote-teste-1',
      opcoes: { senha_inicial: 'abc12345', paga_comissao: false },
      linhas: [{ dados: { nome: 'Mot', email: 'mot@example.com', cpf: '12345678901' } }],
    },
  }, res);
  assert.equal(res.statusCode, 207, JSON.stringify(res.body));
  const linha = res.body.resultados[0];
  assert.equal(linha.status, 'erro');
  assert.equal(linha.compensacao_incompleta, true);
  assert.deepEqual(linha.recuperacao, [{ etapa: 'auth', id: 'mot-1' }]);
  assert.deepEqual(chamadas.deletes.map((d) => d.tabela), ['motoristas', 'usuarios']);
});

// ─── empresaService: provisionamento ─────────────────────────────────────
async function criarEmpresaComProvisionamentoFalho(cenario = {}) {
  const deletes = [];
  const supabaseMock = {
    rpc: async () => ({ data: null, error: { message: 'provisionamento falhou' } }),
    from(tabela) {
      const chain = {
        _delete: false, _insert: false,
        select() { return this; },
        eq() { if (this._delete) deletes.push(tabela); return this; },
        in() { return this; },
        order() { return this; }, limit() { return this; },
        delete() { this._delete = true; return this; },
        insert() { this._insert = true; return this; },
        async maybeSingle() {
          if (tabela === 'planos') {
            return { data: { id: 'plano-1', dias_trial: 7, ativo: true, categoria: 'empresa' }, error: null };
          }
          return { data: null, error: null };
        },
        async single() { return { data: { id: 'empresa-1' }, error: null }; },
        then(resolve, reject) {
          if (this._delete) {
            if ((cenario.excecaoDelete || {})[tabela]) return reject(new Error('delete excepcionou'));
            return resolve({ data: null, error: (cenario.erroDelete || {})[tabela] || null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
  const originalLoad = Module._load;
  const servicePath = require.resolve('../services/empresaService');
  delete require.cache[servicePath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  const { criarEmpresaCompleta } = require(servicePath);
  Module._load = originalLoad;
  delete require.cache[servicePath];

  const resultado = await criarEmpresaCompleta({ nome: 'Transportes', plano_id: 'plano-1' });
  return { resultado, deletes };
}

test('empresaService: provisionamento falha e delete empresa { error } -> flag + recuperação interna', async () => {
  const { resultado, deletes } = await criarEmpresaComProvisionamentoFalho({
    erroDelete: { empresas: { message: 'delete recusado' } },
  });
  assert.equal(resultado.empresa, null);
  assert.equal(resultado.compensacao_incompleta, true);
  assert.deepEqual(resultado.recuperacao, [{ etapa: 'empresas', id: 'empresa-1' }]);
  assert.match(resultado.error, /incompleta/);
  assert.deepEqual(ordemPassos(deletes), ['empresas'], 'templates preservados com a empresa sobrevivente');
});

test('M2/M3 empresaService: empresa apagada mas templates { error } -> incompleta nomeando a etapa', async () => {
  const { resultado, deletes } = await criarEmpresaComProvisionamentoFalho({
    erroDelete: { permission_templates: { message: 'delete recusado' } },
  });
  assert.equal(resultado.compensacao_incompleta, true);
  assert.deepEqual(resultado.recuperacao, [{ etapa: 'permission_templates', id: 'empresa-1' }]);
  assert.deepEqual(ordemPassos(deletes), ['empresas', 'permission_templates', 'user_permission_overrides']);
});

test('M2 empresaService: compensação integral (empresa+templates+overrides) sem flag', async () => {
  const { resultado, deletes } = await criarEmpresaComProvisionamentoFalho();
  assert.equal(resultado.empresa, null);
  assert.equal(resultado.compensacao_incompleta, undefined);
  assert.equal(resultado.recuperacao, undefined);
  assert.doesNotMatch(resultado.error, /incompleta/);
  assert.deepEqual(ordemPassos(deletes), ['empresas', 'permission_templates', 'user_permission_overrides']);
});

// ─── M3: painel-admin (super-admin autenticado) ──────────────────────────
test('M3: POST /painel-admin/empresas propaga flag + recuperação do empresaService', async () => {
  const routerPath = require.resolve('../routes/painel-admin');
  const originalLoad = Module._load;
  delete require.cache[routerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return { from: () => ({}) };
    if (request === '../services/empresaService') {
      return {
        criarEmpresaCompleta: async () => ({
          empresa: null, status: 500,
          error: 'Não foi possível concluir o provisionamento. A reversão do cadastro ficou incompleta; contate o suporte.',
          compensacao_incompleta: true,
          recuperacao: [{ etapa: 'empresas', id: 'empresa-1' }],
        }),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  let router;
  try {
    router = require(routerPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[routerPath];
  }
  const layer = router.stack.find(
    (l) => l.route && l.route.path === '/empresas' && l.route.methods.post);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const res = resMock();
  await handler(
    { user: { uid: 'sa', is_super_admin: true }, body: { nome: 'Transportes' } },
    res, () => {});
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.compensacao_incompleta, true, 'flag não desaparece na rota');
  assert.deepEqual(res.body.recuperacao, [{ etapa: 'empresas', id: 'empresa-1' }],
    'super-admin autenticado recebe os ids de recuperação');
});
