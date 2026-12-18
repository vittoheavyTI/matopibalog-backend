// PR-C: wiring seguro do runner do outbox (desligado por gate), provider
// sandbox alcançável SOMENTE em sandbox inequívoco e idempotência de
// webhook/recorrência no caminho runner → worker → orquestrador → provider.
// Nenhuma chamada de rede real: http é um fake stateful do Asaas sandbox.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { iniciarBillingOutboxRunner, avaliarBootstrap } = require('../services/billing/billingRunnerBootstrap');
const { ehSandbox } = require('../services/billing/asaasSandboxProvider');
const { aplicarEvento } = require('../services/billing/billingWebhookApplyDomainService');
const { montarDedupeKey } = require('../services/billing/billingTriggers');

const loggerSilencioso = { log() {}, error() {} };

function criarOutboxMemoria() {
  const eventos = new Map();
  const porDedupe = new Map();
  let seq = 0;
  return {
    _eventos: eventos,
    async enfileirar(_s, { empresaId, eventType, dedupeKey, payload }) {
      if (porDedupe.has(dedupeKey)) return { enfileirado: false, code: 'duplicate' };
      const id = `ob_${++seq}`;
      eventos.set(id, { id, empresa_id: empresaId, event_type: eventType, dedupe_key: dedupeKey, status: 'pending', attempts: 0, max_attempts: 8, payload: payload || {} });
      porDedupe.set(dedupeKey, id);
      return { enfileirado: true, code: 'inserted', evento: eventos.get(id) };
    },
    async reivindicarProximo() {
      for (const ev of eventos.values()) {
        if (ev.status === 'pending' || ev.status === 'failed') { ev.status = 'processing'; ev.attempts += 1; return { evento: { ...ev }, code: 'claimed' }; }
      }
      return { evento: null, code: 'empty' };
    },
    async marcarProcessado(_s, id) { const ev = eventos.get(id); if (ev) ev.status = 'processed'; return { code: 'processed' }; },
    async marcarFalhou(_s, evento, razao) { const ev = eventos.get(evento.id); if (ev) { ev.status = ev.attempts >= ev.max_attempts ? 'dead' : 'failed'; ev.last_error = razao; } return { code: ev?.status === 'dead' ? 'dead' : 'failed' }; },
    sanitizarErro: (m) => (m ? String(m).slice(0, 80) : null),
  };
}

function depsDe(estado, over = {}) {
  return {
    carregarSituacao: async () => over.situacao || { situacao: 'trial_ativo', trial_ends_at: '2026-08-20T00:00:00.000Z' },
    carregarEmpresaBilling: async () => ({ ...estado }),
    carregarSnapshot: async () => over.snapshot || { valor_mensal: 299.9, valor_implantacao: 0 },
    carregarAddOns: async () => over.addOns || [],
    persist: async (_id, patch) => {
      if (patch.__addon || patch.__addon_removido) return;
      Object.assign(estado, patch);
    },
  };
}

// Fake stateful do Asaas SANDBOX: lookup por externalReference + contagem de POSTs.
function criarHttpSandboxFake() {
  const lojas = { customers: new Map(), subscriptions: new Map(), payments: new Map() };
  const posts = { customers: 0, subscriptions: 0, payments: 0 };
  let seq = 0;
  const recursoDe = (url) => (url.includes('/customers') ? 'customers' : url.includes('/subscriptions') ? 'subscriptions' : 'payments');
  return {
    lojas, posts,
    async get(url) {
      const recurso = recursoDe(url);
      const ref = new URL(url).searchParams.get('externalReference');
      const item = ref ? lojas[recurso].get(ref) : null;
      return { data: { data: item ? [item] : [] } };
    },
    async post(url, body) {
      const recurso = recursoDe(url);
      posts[recurso] += 1;
      const item = { id: `${recurso}_${++seq}`, status: recurso === 'subscriptions' ? 'ACTIVE' : 'PENDING', value: body.value, nextDueDate: body.nextDueDate, dueDate: body.dueDate, externalReference: body.externalReference };
      if (body.externalReference) lojas[recurso].set(body.externalReference, item);
      return { data: item };
    },
    async put(url, body) { return { data: { value: body.value, status: 'ACTIVE' } }; },
    async delete() { return { data: { deleted: true } }; },
  };
}

function capturarTimer() {
  const cap = { fn: null, ms: null };
  cap.setIntervalFn = (fn, ms) => { cap.fn = fn; cap.ms = ms; return { unref() {} }; };
  cap.clearIntervalFn = () => {};
  return cap;
}

const ENV_SANDBOX_OK = {
  BILLING_OUTBOX_ENABLED: 'true',
  BILLING_PROVIDER_MODE: 'sandbox',
  ASAAS_ENVIRONMENT: 'sandbox',
  ASAAS_BASE_URL: 'https://api-sandbox.asaas.com/v3',
  ASAAS_SANDBOX_API_KEY: 'chave-sandbox-de-teste',
  NODE_ENV: 'production',
};

// ── Gate desligado por padrão ────────────────────────────────────────────────
test('gate desligado (default): runner não inicia, sem timer e sem tocar supabase/http', () => {
  const timer = capturarTimer();
  const r = iniciarBillingOutboxRunner({
    env: {},
    supabase: { from() { throw new Error('não deveria tocar supabase'); } },
    http: { get() { throw new Error('não deveria tocar http'); } },
    logger: loggerSilencioso,
    setIntervalFn: timer.setIntervalFn,
    clearIntervalFn: timer.clearIntervalFn,
  });
  assert.equal(r.ativo, false);
  assert.equal(r.motivo, 'runner_desabilitado');
  assert.equal(timer.fn, null);
});

test('config inválida (BILLING_OUTBOX_ENABLED=sim): não inicia e não lança', () => {
  const r = iniciarBillingOutboxRunner({ env: { BILLING_OUTBOX_ENABLED: 'sim' }, logger: loggerSilencioso });
  assert.equal(r.ativo, false);
  assert.match(r.motivo, /^config_invalida/);
});

test('provider fake em produção é recusado; produção nunca é ligada pelo bootstrap', () => {
  assert.equal(avaliarBootstrap({ BILLING_OUTBOX_ENABLED: 'true', BILLING_PROVIDER_MODE: 'fake', NODE_ENV: 'production' }).motivo, 'provider_fake_recusado_em_producao');
  assert.equal(avaliarBootstrap({ BILLING_OUTBOX_ENABLED: 'true', BILLING_PROVIDER_MODE: 'asaas_production', NODE_ENV: 'production' }).motivo, 'provider_producao_nao_ligado_neste_pr');
  assert.equal(avaliarBootstrap({ BILLING_OUTBOX_ENABLED: 'true', BILLING_PROVIDER_MODE: 'fake', NODE_ENV: 'test' }).podeIniciar, true);
});

// ── Provider sandbox só em sandbox ───────────────────────────────────────────
test('ehSandbox exige https + host sandbox + environment sandbox', () => {
  assert.equal(ehSandbox({ environment: 'sandbox', baseURL: 'https://api-sandbox.asaas.com/v3' }), true);
  assert.equal(ehSandbox({ environment: 'sandbox', baseURL: 'http://api-sandbox.asaas.com/v3' }), false);
  assert.equal(ehSandbox({ environment: 'sandbox', baseURL: 'https://api.asaas.com/v3' }), false);
  assert.equal(ehSandbox({ environment: 'production', baseURL: 'https://api-sandbox.asaas.com/v3' }), false);
  assert.equal(ehSandbox({ environment: 'sandbox', baseURL: 'https://api-sandbox.asaas.com.evil.example/v3' }), false);
});

test('sandbox sem chave dedicada (só ASAAS_API_KEY de produção) é recusado', () => {
  const env = { ...ENV_SANDBOX_OK, ASAAS_API_KEY: 'chave-producao' };
  delete env.ASAAS_SANDBOX_API_KEY;
  const a = avaliarBootstrap(env);
  assert.equal(a.podeIniciar, false);
  assert.match(a.motivo, /ASAAS_SANDBOX_API_KEY ausente/);
});

test('sandbox com host de produção ou http puro é recusado antes de qualquer chamada', () => {
  for (const base of ['https://api.asaas.com/v3', 'http://api-sandbox.asaas.com/v3']) {
    const a = avaliarBootstrap({ ...ENV_SANDBOX_OK, ASAAS_BASE_URL: base });
    assert.equal(a.podeIniciar, false, base);
  }
});

// ── Recorrência idempotente pelo tick real (sandbox fake stateful) ──────────
test('tick sandbox: customer+assinatura criados 1x; reprocessar não duplica (recorrência)', async () => {
  const outboxRepo = criarOutboxMemoria();
  const estado = { asaas_customer_id: null, asaas_subscription_id: null, implantacao_cobrada: false };
  const http = criarHttpSandboxFake();
  const timer = capturarTimer();
  await outboxRepo.enfileirar(null, { empresaId: 'emp1', eventType: 'trial_finalizado', dedupeKey: montarDedupeKey({ empresaId: 'emp1', tipo: 'trial_finalizado' }) });

  const r = iniciarBillingOutboxRunner({
    // situacao 'ativa': 'trial_ativo' (default do depsDe) nao esta em
    // SITUACOES_COM_BILLING -> 0 acoes. Mesmo override de billingRunnerReconcile.
    env: ENV_SANDBOX_OK, supabase: {}, http, deps: depsDe(estado, { situacao: { situacao: 'ativa', trial_ends_at: '2026-08-20T00:00:00.000Z' } }), outboxRepo,
    logger: loggerSilencioso, setIntervalFn: timer.setIntervalFn, clearIntervalFn: timer.clearIntervalFn,
  });
  assert.equal(r.ativo, true);
  assert.equal(r.providerMode, 'sandbox');

  await timer.fn(); // 1ª rodada: cria customer + assinatura recorrente
  assert.equal(http.posts.customers, 1);
  assert.equal(http.posts.subscriptions, 1);
  assert.ok(estado.asaas_customer_id);
  assert.ok(estado.asaas_subscription_id);

  // Novo evento de reconciliação (competência seguinte) + rodada repetida:
  // a recorrência já existe → nenhum POST novo de customer/assinatura.
  await outboxRepo.enfileirar(null, { empresaId: 'emp1', eventType: 'reconciliacao', dedupeKey: montarDedupeKey({ empresaId: 'emp1', tipo: 'reconciliacao', competencia: '2026-09' }) });
  await timer.fn();
  await timer.fn();
  assert.equal(http.posts.customers, 1);
  assert.equal(http.posts.subscriptions, 1);
  r.parar();
});

test('evento duplicado (mesma dedupe_key) não enfileira duas vezes', async () => {
  const outboxRepo = criarOutboxMemoria();
  const dedupeKey = montarDedupeKey({ empresaId: 'emp1', tipo: 'webhook', competencia: '2026-08-20' });
  const a = await outboxRepo.enfileirar(null, { empresaId: 'emp1', eventType: 'webhook', dedupeKey });
  const b = await outboxRepo.enfileirar(null, { empresaId: 'emp1', eventType: 'webhook', dedupeKey });
  assert.equal(a.enfileirado, true);
  assert.equal(b.enfileirado, false);
  assert.equal(b.code, 'duplicate');
});

// ── Webhook idempotente / fora de ordem ──────────────────────────────────────
test('webhook PAYMENT_RECEIVED aplicado N vezes: mesmo resultado, sem regressão', () => {
  let fatura = { status: 'pendente' };
  const evento = { event: 'PAYMENT_RECEIVED', payment: { status: 'RECEIVED' } };
  const primeira = aplicarEvento({ faturaAtual: fatura, evento });
  assert.equal(primeira.novoStatus, 'pago');
  assert.equal(primeira.mudou, true);
  fatura = { status: primeira.novoStatus };
  for (let i = 0; i < 3; i += 1) {
    const repetida = aplicarEvento({ faturaAtual: fatura, evento });
    assert.equal(repetida.novoStatus, 'pago');
    assert.equal(repetida.mudou, false);
    assert.equal(repetida.motivo, 'idempotente_mesmo_status');
  }
});

test('webhook fora de ordem: PENDING/OVERDUE após RECEIVED não regride; estorno corrige', () => {
  const pago = { status: 'pago' };
  assert.equal(aplicarEvento({ faturaAtual: pago, evento: { event: 'PAYMENT_CREATED', payment: { status: 'PENDING' } } }).novoStatus, 'pago');
  assert.equal(aplicarEvento({ faturaAtual: pago, evento: { event: 'PAYMENT_OVERDUE', payment: { status: 'OVERDUE' } } }).motivo, 'fora_de_ordem_ignorado');
  assert.equal(aplicarEvento({ faturaAtual: pago, evento: { event: 'PAYMENT_REFUNDED', payment: { status: 'REFUNDED' } } }).novoStatus, 'estornado');
});
