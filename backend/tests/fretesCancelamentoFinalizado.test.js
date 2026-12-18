// PR G/H (inventário 2026-12-17, H2.1): frete FINALIZADO não cancela —
// nem pelo DELETE (cancelar), nem pelo PATCH genérico de status, nem
// super-admin. Já entrou em receita/comissão/acerto; cancelar reescreveria
// o passado sem estorno. Cancelar ativo/pendente e a idempotência do
// já-cancelado seguem como antes.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const controllerPath = require.resolve('../controllers/fretesController');
const EMPRESA = 'e5afecd6-2335-4436-86a7-0dfb495b9cbc';
const MOTORISTA = '059ee0f2-fb3c-4693-8822-c5644c54901e';

const frete = (status) => ({
  id: '2f820889-6248-4469-983b-a673afadeda3',
  motorista_id: MOTORISTA,
  empresa_id: EMPRESA,
  unidade_operacional_id: null,
  status,
});

// updateResultado: linhas que o UPDATE ... .select('id') devolve.
// [] simula a corrida (finalizou entre a leitura e a escrita).
function criarController(freteData, { updateResultado = [{ id: freteData.id }] } = {}) {
  const capt = { updates: [] };
  const supabaseMock = {
    from() {
      const b = {
        _update: null,
        select() { return b; },
        eq() { return b; },
        neq() { return b; },
        update(payload) { b._update = payload; capt.updates.push(payload); return b; },
        async single() { return { data: freteData, error: null }; },
        async maybeSingle() { return { data: null, error: null }; },
        then(resolve) {
          return Promise.resolve({ data: updateResultado, error: null }).then(resolve);
        },
      };
      return b;
    },
  };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      if (request === '../services/notificacaoService') {
        return { notificarEventoOperacional: async () => {} };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    return { controller: require(controllerPath), capt };
  } finally {
    Module._load = originalLoad;
  }
}

async function executar(acao, freteData, { user, body = {}, updateResultado } = {}) {
  const { controller, capt } = criarController(freteData, { updateResultado });
  let resposta = null;
  const req = {
    params: { id: freteData.id },
    body,
    user: user || { role: 'admin', uid: '11111111-1111-1111-1111-111111111111' },
    empresa_id: EMPRESA,
  };
  const res = { status(s) { return { json(b) { resposta = { status: s, body: b }; } }; } };
  await controller[acao](req, res);
  return { resposta, capt };
}

test('DELETE em frete finalizado → 409, sem UPDATE', async () => {
  const { resposta, capt } = await executar('delete', frete('finalizado'));
  assert.equal(resposta.status, 409);
  assert.equal(resposta.body.codigo, 'FRETE_FINALIZADO_NAO_CANCELA');
  assert.equal(capt.updates.length, 0);
});

test('DELETE em frete finalizado → 409 mesmo para super-admin', async () => {
  const { resposta, capt } = await executar('delete', frete('finalizado'), {
    user: { role: 'admin', uid: '22222222-2222-2222-2222-222222222222', is_super_admin: true },
  });
  assert.equal(resposta.status, 409);
  assert.equal(capt.updates.length, 0);
});

test('PATCH status=cancelado em frete finalizado → 409, sem UPDATE', async () => {
  const { resposta, capt } = await executar('update', frete('finalizado'), {
    body: { status: 'cancelado' },
  });
  assert.equal(resposta.status, 409);
  assert.equal(resposta.body.codigo, 'FRETE_FINALIZADO_NAO_CANCELA');
  assert.equal(capt.updates.length, 0);
});

test('PATCH status=ativo (reabrir) em frete finalizado → 409', async () => {
  const { resposta } = await executar('update', frete('finalizado'), {
    body: { status: 'ativo' },
  });
  assert.equal(resposta.status, 409);
});

test('DELETE em frete ativo cancela normalmente (200)', async () => {
  const { resposta, capt } = await executar('delete', frete('ativo'), {
    body: { motivo: 'cliente desistiu' },
  });
  assert.equal(resposta.status, 200);
  assert.deepEqual(capt.updates, [{ status: 'cancelado' }]);
});

test('DELETE em frete já cancelado segue idempotente (200, sem UPDATE)', async () => {
  const { resposta, capt } = await executar('delete', frete('cancelado'));
  assert.equal(resposta.status, 200);
  assert.equal(capt.updates.length, 0);
});

test('corrida: UPDATE não atinge linha (finalizou no meio) → 409', async () => {
  const { resposta } = await executar('delete', frete('ativo'), { updateResultado: [] });
  assert.equal(resposta.status, 409);
  assert.equal(resposta.body.codigo, 'FRETE_FINALIZADO_NAO_CANCELA');
});
