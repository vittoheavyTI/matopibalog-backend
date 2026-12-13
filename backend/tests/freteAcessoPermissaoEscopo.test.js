'use strict';

// Auditoria Frente B (2026-12-13): sub-rotas contextuais do frete
// (ePOD/ocorrências/localização/documentos/odômetro) autorizavam qualquer
// usuário interno pela classe da conta (role='admin'), sem permissão efetiva
// nem escopo de unidade. Estes testes fixam a autoridade nova:
// motorista dono (contextual) ou interno com a permissão da ação + escopo.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const acessoPath = require.resolve('../controllers/freteAcesso');

const FRETE = {
  id: 'frete-1',
  motorista_id: 'mot-1',
  empresa_id: 'emp-1',
  unidade_operacional_id: 'uni-1',
  status: 'ativo',
};

function carregar(cenario = {}) {
  const supabaseMock = {
    from() {
      const b = {
        select() { return b; },
        eq() { return b; },
        async single() {
          return cenario.frete === null
            ? { data: null, error: { message: 'nf' } }
            : { data: cenario.frete || FRETE, error: null };
        },
      };
      return b;
    },
  };
  const originalLoad = Module._load;
  delete require.cache[acessoPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === './../middlewares/requirePermission') {
      return {
        ensureEffective: async () => ({ permissions: cenario.permissoes || {} }),
      };
    }
    if (request === '../services/operationalScopeService') {
      return {
        resolverEscopoOperacional: async () => cenario.escopo || { mode: 'LEGACY_COMPANY' },
        canAccessUnit: (escopo, unidadeId) => {
          if (!escopo) return false;
          if (escopo.mode === 'LEGACY_COMPANY' || escopo.mode === 'SUPER_ADMIN') return true;
          return (escopo.allowed_unit_ids || []).includes(String(unidadeId));
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const acesso = require(acessoPath);
  Module._load = originalLoad;
  delete require.cache[acessoPath];
  return acesso;
}

function resMock() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

const req = (user, extra = {}) => ({
  params: { id: 'frete-1' },
  user,
  empresa_id: 'emp-1',
  ...extra,
});

// Financeiro (tipo interno 'admin', sem freight.manage) NÃO escreve no frete.
test('interno sem freight.manage é negado em escrita contextual', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'documents.view': true },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'fin-1', role: 'admin', is_super_admin: false }),
    res,
    { escrita: true },
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.permission, 'freight.manage');
});

// Perfil customizado sem freight.view NÃO lê ePOD/localização/ocorrências.
test('interno sem freight.view é negado em leitura contextual', async () => {
  const { buscarFreteComAcesso } = carregar({ permissoes: {} });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'usr-1', role: 'admin', is_super_admin: false }),
    res,
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.permission, 'freight.view');
});

// Gerente de Filial fora da unidade do frete é negado mesmo com permissão.
test('interno com permissão fora do escopo de unidade é negado', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'freight.manage': true },
    escopo: { mode: 'LIMITED', allowed_unit_ids: ['uni-2'] },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'ger-1', role: 'gerente_filial', is_super_admin: false }),
    res,
    { escrita: true },
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
});

// Gerente dentro da unidade e com permissão passa (tipo != 'admin' também).
test('interno com permissão dentro do escopo passa', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'freight.manage': true },
    escopo: { mode: 'LIMITED', allowed_unit_ids: ['uni-1'] },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'ger-1', role: 'gerente_filial', is_super_admin: false }),
    res,
    { escrita: true },
  );
  assert.equal(frete.id, 'frete-1');
});

// Motorista dono mantém a ação contextual sem permissão empresarial.
test('motorista dono passa sem permissão efetiva empresarial', async () => {
  const { buscarFreteComAcesso } = carregar({ permissoes: {} });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'mot-1', role: 'motorista', is_super_admin: false }),
    res,
    { escrita: true },
  );
  assert.equal(frete.id, 'frete-1');
});

// Motorista de outro frete continua negado.
test('motorista não dono é negado', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'freight.manage': true },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'mot-2', role: 'motorista', is_super_admin: false }),
    res,
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
});

// Outro tenant continua negado mesmo com todas as permissões.
test('interno de outra empresa é negado', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'freight.manage': true },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'adm-9', role: 'admin', is_super_admin: false }, { empresa_id: 'emp-2' }),
    res,
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
});

// Documentos: chave explícita do recurso (documents.manage), não freight.*.
test('documentos exigem documents.manage do interno', async () => {
  const { buscarFreteComAcesso } = carregar({
    permissoes: { 'freight.view': true, 'freight.manage': true, 'documents.view': true },
  });
  const res = resMock();
  const frete = await buscarFreteComAcesso(
    req({ uid: 'op-1', role: 'admin', is_super_admin: false }),
    res,
    { permissao: 'documents.manage' },
  );
  assert.equal(frete, null);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.permission, 'documents.manage');
});
