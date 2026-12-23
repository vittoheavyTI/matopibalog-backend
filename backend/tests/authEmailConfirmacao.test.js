// Frente 1 — ativação real por e-mail nos cadastros self-service.
// Prova:
//   1. register autônomo (sem convite): createUser email_confirm=false + resend(type:signup);
//   2. register com convite: createUser email_confirm=true e NÃO envia confirmação;
//   3. registerEmpresa: createUser email_confirm=false + resend;
//   4. falha no resend é não-fatal (cadastro segue 201);
//   5. login com email_not_confirmed → 403 { naoConfirmado:true };
//   6. login com credenciais inválidas segue 401 (não confundir com não confirmado);
//   7. reenviarConfirmacao → 200 genérico e dispara resend.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const controllerPath = require.resolve('../controllers/authController');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'chave-de-teste';
// Faz o guard do controller instanciar o supabaseAnon (senão fica null e o resend é pulado).
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'anon-de-teste';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'https://exemplo.test';

function carregarController(cenario = {}) {
  const chamadas = { createUsers: [], resends: [], inserts: [], deletes: [], trials: [], updates: [], codigosMotorista: [] };

  const supabaseMock = {
    auth: {
      admin: {
        async createUser(args) {
          chamadas.createUsers.push(args);
          if (cenario.createUserError) return { data: null, error: cenario.createUserError };
          return { data: { user: { id: 'uid-' + args.email } }, error: null };
        },
        async deleteUser(id) { chamadas.deletes.push(id); return { error: null }; },
      },
    },
    from(tabela) {
      const chain = {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        order() { return this; },
        limit() { return this; },
        // usado só no fluxo com convite: lista de empresas para casar o código.
        not() { return Promise.resolve({ data: cenario.empresas || [], error: null }); },
        async maybeSingle() {
          if (tabela === 'planos') {
            return { data: { id: 'plano-1', dias_trial: 7, ativo: true, categoria: 'ambos' }, error: null };
          }
          // Template baseline 'administrador' da empresa nova (provisionado na
          // criação da empresa): sem ele o admin nasce default-deny.
          if (tabela === 'permission_templates') {
            return { data: cenario.semTemplate ? null : { id: 'tpl-administrador' }, error: null };
          }
          return { data: null, error: null };
        },
        async single() {
          if (tabela === 'usuarios') return { data: cenario.userData || null, error: cenario.userError || null };
          return { data: null, error: null };
        },
        async insert(payload) { chamadas.inserts.push({ tabela, payload }); return { error: null }; },
        update(payload) {
          chamadas.updates.push({ tabela, payload });
          return { eq: async () => ({ error: null }) };
        },
        delete() {
          const p = Promise.resolve({ error: null });
          p.eq = async () => { chamadas.deletes.push(tabela); return { error: null }; };
          return p;
        },
      };
      return chain;
    },
  };

  const empresaServiceMock = {
    async criarEmpresaCompleta() { return { empresa: { id: 'empresa-1' }, error: null }; },
  };
  const notificacaoMock = {
    criarParaUsuario: () => Promise.resolve(),
    criarParaEmpresa: () => Promise.resolve(),
  };
  // createClient é chamado 2x no controller (supabaseAuth e supabaseAnon). Ambos
  // recebem este auth: resend captura as chamadas; signInWithPassword é parametrizado.
  const supabaseJsMock = {
    createClient: () => ({
      auth: {
        resend: async (args) => { chamadas.resends.push(args); return { error: cenario.resendError || null }; },
        signInWithOtp: async (args) => { chamadas.resends.push(args); return { error: cenario.resendError || null }; },
        signInWithPassword: async () =>
          cenario.authError
            ? { data: null, error: cenario.authError }
            : { data: { user: { id: 'uid-login' } }, error: null },
      },
    }),
  };

  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '../services/motoristaCadastroEmailService') return {
      buscarMotoristaPreCadastro: async () => cenario.preCadastroMotorista || null,
      enviarCodigoValidacaoMotorista: async (supabase, email) => {
        chamadas.codigosMotorista.push(email);
        return { enviado: cenario.codigoMotoristaFalha !== true };
      },
    };
    if (request === '../services/empresaService') return empresaServiceMock;
    if (request === '../services/notificacaoService') return notificacaoMock;
    if (request === './termosController') return { getTermosPendentes: async () => ({ count: 0 }) };
    if (request === '../services/trialV2Service') return {
      iniciarTrialV2PorAceiteTermos: async (args) => { chamadas.trials.push(args); return { iniciado: true }; },
    };
    if (request === '@supabase/supabase-js') return supabaseJsMock;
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
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    cookie() { return this; },
    clearCookie() { return this; },
  };
}

const BASE_AUTONOMO = {
  nome: 'Autonomo Dono', email: 'dono@example.com', senha: 'abc12345',
  placa_veiculo: 'ABC1D23', documento_billing: '12345678909',
};

test('register autônomo: createUser email_confirm=false e envia confirmação', async () => {
  const { controller, chamadas } = carregarController();
  const res = resMock();
  await controller.register({ body: { ...BASE_AUTONOMO } }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.email_confirmacao_pendente, true);
  assert.equal(chamadas.createUsers.length, 1);
  assert.equal(chamadas.createUsers[0].email_confirm, false);
  assert.equal(chamadas.resends.length, 1);
  assert.equal(chamadas.resends[0].type, 'signup'); // nunca signInWithOtp: magic-link limpa a senha do cadastro
  assert.equal(chamadas.resends[0].email, 'dono@example.com');
});

test('register com convite: código sozinho não cria motorista (403)', async () => {
  const empresa = {
    id: 'emp-1', nome: 'Alfa', codigo_convite: 'MATO-ABC123',
    status: 'ativo', tipo: 'transportadora', plano_id: null, trial_ends_at: null,
  };
  const { controller, chamadas } = carregarController({ empresas: [empresa] });
  const res = resMock();
  await controller.register({ body: {
    nome: 'Motorista', email: 'mot@example.com', senha: 'abc12345',
    codigo_convite: 'MATOABC123', placa_veiculo: 'ABC1D23',
  } }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'cadastro_vinculado_somente_empresa');
  assert.equal(chamadas.createUsers.length, 0);
  assert.equal(chamadas.resends.length, 0);
});

test('registerEmpresa: createUser email_confirm=false e envia confirmação', async () => {
  const { controller, chamadas } = carregarController();
  const res = resMock();
  await controller.registerEmpresa({ body: {
    nome: 'Responsavel', email: 'empresa@example.com', senha: 'abc12345', empresa: 'Transportadora X',
  } }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.email_confirmacao_pendente, true);
  assert.equal(chamadas.createUsers[0].email_confirm, false);
  assert.equal(chamadas.resends.length, 1);
  assert.equal(chamadas.resends[0].email, 'empresa@example.com');
  // Regressão E2E tenant limpo (2026-12-17): o admin precisa nascer com o
  // template 'administrador' atribuído, senão o resolver default-deny
  // responde 403 em todas as telas do dono do tenant.
  assert.deepEqual(
    chamadas.updates.filter((u) => u.tabela === 'usuarios').map((u) => u.payload),
    [{ permission_template_id: 'tpl-administrador' }],
  );
});

test('registerEmpresa: sem template administrador, desfaz o cadastro (500, sem tenant travado)', async () => {
  const { controller, chamadas } = carregarController({ semTemplate: true });
  const res = resMock();
  await controller.registerEmpresa({ body: {
    nome: 'Responsavel', email: 'empresa@example.com', senha: 'abc12345', empresa: 'Transportadora X',
  } }, res);

  assert.equal(res.statusCode, 500);
  assert.match(res.body.message, /permissões do administrador/i);
  assert.equal(chamadas.resends.length, 0);
});

test('register autônomo: falha no resend é não-fatal (segue 201)', async () => {
  const { controller, chamadas } = carregarController({ resendError: { message: 'smtp indisponivel' } });
  const res = resMock();
  await controller.register({ body: { ...BASE_AUTONOMO } }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.email_confirmacao_pendente, true);
  assert.equal(chamadas.resends.length, 1);
});

test('login: email_not_confirmed retorna 403 naoConfirmado e nao alcanca gatilho de trial', async () => {
  const { controller, chamadas } = carregarController({ authError: { code: 'email_not_confirmed', message: 'Email not confirmed' } });
  const res = resMock();
  await controller.login({ body: { email: 'x@example.com', senha: 'abc12345' } }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.naoConfirmado, true);
  assert.match(res.body.message, /Confirme seu e-mail/i);
  assert.equal(chamadas.trials.length, 0);
});

test('login: credenciais inválidas seguem 401 (não confundir com não confirmado)', async () => {
  const { controller } = carregarController({ authError: { message: 'Invalid login credentials' } });
  const res = resMock();
  await controller.login({ body: { email: 'x@example.com', senha: 'errada' } }, res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.naoConfirmado, undefined);
});

test('enviarCodigoConfirmacao: motorista pré-cadastrado recebe código próprio, sem link signup', async () => {
  const { controller, chamadas } = carregarController({
    preCadastroMotorista: { id: 'mot-1', tipo: 'motorista', senha_temporaria: true },
  });
  const res = resMock();
  await controller.enviarCodigoConfirmacao({ body: { email: 'Mot@Example.com' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(chamadas.codigosMotorista, ['mot@example.com']);
  assert.equal(chamadas.resends.length, 0);
});

test('enviarCodigoConfirmacao: self-service segue no resend signup (preserva a senha)', async () => {
  const { controller, chamadas } = carregarController();
  const res = resMock();
  await controller.enviarCodigoConfirmacao({ body: { email: 'dono@example.com' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(chamadas.codigosMotorista.length, 0);
  assert.equal(chamadas.resends.length, 1);
  assert.equal(chamadas.resends[0].type, 'signup');
});

test('reenviarConfirmacao: resposta genérica 200 e dispara resend', async () => {
  const { controller, chamadas } = carregarController();
  const res = resMock();
  await controller.reenviarConfirmacao({ body: { email: 'x@example.com' } }, res);

  assert.equal(res.statusCode, 200);
  assert.match(res.body.message, /cadastro pendente/i);
  assert.equal(chamadas.resends.length, 1);
  assert.equal(chamadas.resends[0].email, 'x@example.com');
});
