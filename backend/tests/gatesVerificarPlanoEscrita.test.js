const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Gate de plano nas escritas que faltavam: operacional (Estrutura),
// parceiros (rede), permissões (templates/overrides) e fiscal (PUT salvar).
// verificarPlano libera GET e super-admin, então montar no router é seguro;
// no fiscal, simular/destaque (cálculo read-only via POST) ficam fora.
function verificarPlanoSentinela(_req, _res, next) { next(); }

function carregarRouter(rel) {
  const routerPath = require.resolve(rel);
  const originalLoad = Module._load;
  for (const k of Object.keys(require.cache)) {
    if (/routes[\\/](operacional|partnerNetwork|permissions|fiscal|ai)|config[\\/]supabase|middlewares[\\/]verificarPlano/.test(k)) {
      delete require.cache[k];
    }
  }
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return { from: () => ({}) };
      if (request === '../middlewares/verificarPlano') return { verificarPlano: verificarPlanoSentinela };
      return originalLoad.call(this, request, parent, isMain);
    };
    return require(routerPath);
  } finally { Module._load = originalLoad; }
}

function temGateGlobal(router) {
  return router.stack.some((layer) => !layer.route && layer.handle === verificarPlanoSentinela);
}
function rotaTemGate(router, method, path) {
  for (const layer of router.stack) {
    const r = layer.route;
    if (r && r.path === path && r.methods[method]) {
      return r.stack.some((l) => l.handle === verificarPlanoSentinela);
    }
  }
  throw new Error(`Rota ${method} ${path} não encontrada`);
}

test('operacional, parceiros e permissões montam verificarPlano no router', () => {
  assert.equal(temGateGlobal(carregarRouter('../routes/operacional')), true);
  assert.equal(temGateGlobal(carregarRouter('../routes/partnerNetwork')), true);
  assert.equal(temGateGlobal(carregarRouter('../routes/permissions')), true);
  assert.equal(temGateGlobal(carregarRouter('../routes/ai')), true);
});

test('fiscal: PUT salvar com gate; simular/destaque (read-only) sem gate', () => {
  const router = carregarRouter('../routes/fiscal');
  assert.equal(rotaTemGate(router, 'put', '/reforma-tributaria'), true);
  assert.equal(rotaTemGate(router, 'post', '/reforma-tributaria/simular'), false);
  assert.equal(rotaTemGate(router, 'post', '/reforma-tributaria/destaque-documento'), false);
  assert.equal(rotaTemGate(router, 'get', '/reforma-tributaria'), false);
});
