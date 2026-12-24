// Regressão: motorista VINCULADO (empresa não-autônoma, sem
// company.settings.manage) abria "Minha conta" no app e caía em erro de
// conexão — GET /contratacao/situacao respondia 403 e a tela tratava a
// situação desconhecida (aplicavel=false, situacao=null) como falha.
// Correção backend (sem APK): GET /situacao e GET /status respondem 200 neutro
// 'vinculado', sem valores comerciais/contrato; admin e dono autônomo seguem
// com a resposta completa; escrita e leitura de contrato continuam 403.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Module = require('node:module');

let tipoEmpresa = 'transportadora';

const SITUACAO_COMPLETA = {
  aplicavel: true,
  situacao: 'trial_ativo',
  plano_nome: 'Empresa Start',
  mensalidade: 299.9,
  implantacao: 500,
  contrato_status: 'aguardando_assinatura',
  pode_operar: true,
  pode_consultar: true,
  acoes: { consultar: true, operar_escrita: true, assinar_contrato: true, converter: false, regularizar: false },
};

function supabaseStub() {
  const b = {
    select: () => b,
    eq: () => b,
    maybeSingle: () => Promise.resolve({ data: { tipo: tipoEmpresa }, error: null }),
  };
  return { from: () => b };
}

function carregarRouterReal() {
  const situacaoReal = require('../services/situacaoComercialService');
  const stubs = {
    '../config/supabase': supabaseStub(),
    '../middlewares/auth': {
      verifyToken: (req, res, next) => {
        if (!req.headers['x-test-user']) return res.status(401).json({ message: 'Não autenticado.' });
        req.user = JSON.parse(req.headers['x-test-user']);
        return next();
      },
    },
    '../middlewares/tenant': {
      verificarEmpresa: (req, _res, next) => {
        req.empresa_id = req.headers['x-test-empresa'] || null;
        return next();
      },
    },
    '../middlewares/requirePermission': {
      ensureEffective: async (req) => ({
        permissions: { 'company.settings.manage': req.headers['x-test-manage'] === '1' },
      }),
    },
    '../utils/asaasConfig': { resolveAsaasApiKey: () => null },
    '../services/contratacaoComercialService': {
      aceitarContrato: async () => ({}),
      carregarPlanoComercial: async () => ({}),
      criarCobrancaImplantacaoContrato: async () => ({}),
      listarContratacaoEmpresa: async () => ({ contratos: [] }),
      resumoContratacaoEmpresa: async () => ({ pendencia_obrigatoria: true, tem_contrato: true, concluido: false }),
    },
    '../services/contratacaoStorageService': {
      BUCKET_CONTRATOS: 'contratos',
      caminhoContratoAssinado: () => '',
      criarUrlAssinadaContrato: async () => null,
      criarUrlAssinadaCertificado: async () => null,
      validarPdfAssinado: () => ({ ok: true }),
    },
    '../services/contratacaoComercialDomainService': { montarSnapshotProposta: () => ({ ok: false }) },
    '../services/aquisicaoComercialService': {
      iniciarAquisicaoComercial: async () => ({ status: 200, body: {} }),
      registrarNaoContinuar: async () => ({ status: 200, body: {} }),
    },
    '../services/previewUpgradeService': { carregarPreviewUpgrade: async () => ({}) },
    '../services/solicitacoesComerciaisService': { solicitarAddons: async () => ({}) },
    '../services/assinaturaEletronicaInternaService': {
      confirmarAssinatura: async () => ({}),
      solicitarDesafioAssinatura: async () => ({}),
      verificarContratoPublico: async () => ({ status: 404, body: {} }),
    },
    '../services/implantacaoCobrancaService': {
      MSG_SANDBOX_OBRIGATORIO: '',
      criarCobrancaImplantacaoPositiva: async () => ({}),
      validarSandboxImplantacao: () => ({ ok: true }),
    },
    '../services/situacaoComercialService': {
      ...situacaoReal,
      carregarSituacaoComercial: async () => SITUACAO_COMPLETA,
    },
    '../services/billing/billingTriggers': { emitirEventoBilling: async () => {} },
  };
  const originalLoad = Module._load;
  delete require.cache[require.resolve('../routes/contratacao')];
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../routes/contratacao');
  } finally {
    Module._load = originalLoad;
  }
}

async function comServidor(fn) {
  const app = express();
  app.use(express.json());
  app.use('/contratacao', carregarRouterReal());
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

const MOTORISTA = { 'x-test-user': JSON.stringify({ uid: 'u-pedro', tipo: 'motorista' }), 'x-test-empresa': 'emp-1' };
const ADMIN = { ...MOTORISTA, 'x-test-user': JSON.stringify({ uid: 'u-admin', tipo: 'admin' }), 'x-test-manage': '1' };

async function get(base, path, headers) {
  const r = await fetch(`${base}${path}`, { headers });
  return { status: r.status, body: await r.json() };
}

test('vinculado sem permissão comercial: GET /situacao 200 neutro, sem valores/contrato', async () => {
  tipoEmpresa = 'transportadora';
  await comServidor(async (base) => {
    const { status, body } = await get(base, '/contratacao/situacao', MOTORISTA);
    assert.equal(status, 200);
    assert.equal(body.aplicavel, true);
    assert.equal(body.situacao, 'vinculado');
    assert.equal(body.pode_operar, true);
    assert.equal(body.pode_consultar, true);
    assert.equal(body.pode_contratar, false);
    assert.equal(body.acoes.assinar_contrato, false);
    for (const chave of ['mensalidade', 'implantacao', 'plano_nome', 'plano_id', 'snapshot', 'contrato_status', 'trial_ends_at', 'dias_restantes']) {
      assert.equal(chave in body, false, `não deve expor ${chave}`);
    }
  });
});

test('vinculado sem permissão comercial: GET /status 200 neutro, sem plano/prazo', async () => {
  tipoEmpresa = 'transportadora';
  await comServidor(async (base) => {
    const { status, body } = await get(base, '/contratacao/status', MOTORISTA);
    assert.equal(status, 200);
    assert.equal(body.aplicavel, true);
    assert.equal(body.situacao, 'vinculado');
    assert.equal(body.pode_operar, true);
    assert.equal(body.pode_consultar, true);
    assert.equal(body.pendencia_obrigatoria, false);
    assert.equal(body.assinatura_pendente, false);
    assert.equal(body.pode_contratar, false);
    for (const chave of ['plano_id', 'quantidade_contratada', 'trial_ends_at', 'dias_restantes', 'mensalidade']) {
      assert.equal(chave in body, false, `não deve expor ${chave}`);
    }
  });
});

test('vinculado continua sem escrita nem leitura de contrato (403)', async () => {
  tipoEmpresa = 'transportadora';
  await comServidor(async (base) => {
    const minha = await get(base, '/contratacao/minha', MOTORISTA);
    assert.equal(minha.status, 403);
    const r = await fetch(`${base}/contratacao/iniciar`, {
      method: 'POST',
      headers: { ...MOTORISTA, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(r.status, 403);
  });
});

test('admin com company.settings.manage: situação completa inalterada', async () => {
  tipoEmpresa = 'transportadora';
  await comServidor(async (base) => {
    const { status, body } = await get(base, '/contratacao/situacao', ADMIN);
    assert.equal(status, 200);
    assert.equal(body.situacao, 'trial_ativo');
    assert.equal(body.mensalidade, 299.9);
    const st = await get(base, '/contratacao/status', ADMIN);
    assert.equal(st.status, 200);
    assert.equal(st.body.situacao, 'trial_ativo');
    assert.equal(st.body.tem_contrato, true);
  });
});

test('dono autônomo sem permissão administrativa: situação completa inalterada', async () => {
  tipoEmpresa = 'autonomo';
  await comServidor(async (base) => {
    const { status, body } = await get(base, '/contratacao/situacao', MOTORISTA);
    assert.equal(status, 200);
    assert.equal(body.situacao, 'trial_ativo');
    assert.equal(body.mensalidade, 299.9);
  });
});

test('sem empresa identificada: continua 403 (fail-closed)', async () => {
  tipoEmpresa = 'transportadora';
  await comServidor(async (base) => {
    const semEmpresa = { 'x-test-user': MOTORISTA['x-test-user'] };
    const { status } = await get(base, '/contratacao/situacao', semEmpresa);
    assert.equal(status, 403);
  });
});
