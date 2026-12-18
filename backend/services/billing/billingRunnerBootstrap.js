// Bootstrap do runner do outbox de billing (PR-C).
//
// Liga o billingOutboxRunner ao boot do servidor de forma SEGURA e DESLIGADA
// por padrão. Regras (fail-closed, nunca derruba o servidor):
//   - BILLING_OUTBOX_ENABLED ausente/'false' → runner NÃO inicia, nada é
//     carregado (nem supabase, nem http) e nenhum timer é criado.
//   - Config inválida (parse estrito) → runner não inicia; erro sanitizado
//     no log. A API segue no ar sem billing automático.
//   - provider_mode 'sandbox' só é alcançável com prova inequívoca de sandbox:
//     BILLING_PROVIDER_MODE=sandbox + ASAAS_ENVIRONMENT=sandbox +
//     ASAAS_BASE_URL https em host sandbox (ou ausente → base sandbox fixa) +
//     credencial DEDICADA ASAAS_SANDBOX_API_KEY. A chave de produção
//     (ASAAS_API_KEY) NUNCA é usada pelo caminho sandbox.
//   - provider_mode 'fake' em NODE_ENV=production é recusado (ids fake não
//     podem ser persistidos em produção), salvo opt-in explícito
//     BILLING_ALLOW_FAKE=true (parse estrito).
//   - provider_mode 'asaas_production' NÃO é ligado por este bootstrap: a
//     cobrança real segue somente pelo caminho one-shot atrás do gate
//     cumulativo (billingProductionGate). Runner de produção é frente própria.
//
// Dependências injetáveis para teste (supabase/http/deps/outboxRepo/timer);
// o default real só é resolvido quando o runner está habilitado e válido.

const { resolveRunnerConfig, parseBoolEstrito } = require('./billingRunnerConfig');
const { ehSandbox, BASE_SANDBOX } = require('./asaasSandboxProvider');
const { iniciarRunner } = require('./billingOutboxRunner');

function sanitizar(msg) {
  return String(msg || '').slice(0, 200);
}

// Resolve a config do provider sandbox a partir do env, ou lança com o motivo
// (sem vazar segredo). Só deve ser chamada com provider_mode='sandbox'.
function resolverConfigSandbox(env = process.env) {
  const environment = String(env.ASAAS_ENVIRONMENT || '').trim().toLowerCase();
  const baseURL = String(env.ASAAS_BASE_URL || '').trim() || BASE_SANDBOX;
  if (!ehSandbox({ environment, baseURL })) {
    throw new Error('provider sandbox recusado: ASAAS_ENVIRONMENT/ASAAS_BASE_URL nao provam sandbox https inequivoco.');
  }
  const apiKey = env.ASAAS_SANDBOX_API_KEY;
  if (!apiKey) {
    throw new Error('provider sandbox recusado: ASAAS_SANDBOX_API_KEY ausente (ASAAS_API_KEY de producao nunca e usada aqui).');
  }
  return Object.freeze({ environment: 'sandbox', baseURL, apiKey });
}

// Decide se/como o runner pode iniciar. Puro (sem I/O): devolve
// { podeIniciar, motivo, providerMode, asaasConfig }.
function avaliarBootstrap(env = process.env) {
  let cfg;
  try {
    cfg = resolveRunnerConfig(env);
  } catch (err) {
    return { podeIniciar: false, motivo: `config_invalida: ${sanitizar(err.message)}`, config: null };
  }
  if (!cfg.enabled) {
    return { podeIniciar: false, motivo: 'runner_desabilitado', config: cfg };
  }

  const providerMode = String(env.BILLING_PROVIDER_MODE || 'fake').trim().toLowerCase();

  if (providerMode === 'asaas_production' || providerMode === 'production') {
    return { podeIniciar: false, motivo: 'provider_producao_nao_ligado_neste_pr', config: cfg, providerMode };
  }

  if (providerMode === 'sandbox') {
    try {
      const asaasConfig = resolverConfigSandbox(env);
      return { podeIniciar: true, motivo: 'sandbox', config: cfg, providerMode, asaasConfig };
    } catch (err) {
      return { podeIniciar: false, motivo: sanitizar(err.message), config: cfg, providerMode };
    }
  }

  if (providerMode === 'fake') {
    let allowFake = false;
    try {
      allowFake = parseBoolEstrito(env.BILLING_ALLOW_FAKE, false, 'BILLING_ALLOW_FAKE');
    } catch (err) {
      return { podeIniciar: false, motivo: `config_invalida: ${sanitizar(err.message)}`, config: cfg, providerMode };
    }
    if (String(env.NODE_ENV || '').toLowerCase() === 'production' && !allowFake) {
      return { podeIniciar: false, motivo: 'provider_fake_recusado_em_producao', config: cfg, providerMode };
    }
    return { podeIniciar: true, motivo: 'fake', config: cfg, providerMode };
  }

  return { podeIniciar: false, motivo: `provider_mode_invalido: ${sanitizar(providerMode)}`, config: cfg, providerMode };
}

// Inicia o runner se o gate permitir. Nunca lança: qualquer falha vira
// { ativo:false, motivo } e log sanitizado. Retorna o controlador do runner
// ({ ativo, parar }) acrescido de motivo/providerMode.
function iniciarBillingOutboxRunner({
  env = process.env,
  supabase,
  http,
  deps,
  outboxRepo,
  provider,
  logger = console,
  setIntervalFn,
  clearIntervalFn,
  onTick,
} = {}) {
  const avaliacao = avaliarBootstrap(env);
  if (!avaliacao.podeIniciar) {
    if (logger && typeof logger.log === 'function') {
      logger.log(`[billing-outbox] runner nao iniciado: ${avaliacao.motivo}`);
    }
    return { ativo: false, parar: () => {}, motivo: avaliacao.motivo, providerMode: avaliacao.providerMode || null };
  }

  try {
    // Defaults reais resolvidos preguiçosamente: com o gate desligado, nem o
    // cliente supabase nem o http são carregados.
    const supabaseReal = supabase || require('../../config/supabase');
    const httpReal = http || (avaliacao.providerMode === 'sandbox' ? require('axios') : undefined);
    const controlador = iniciarRunner({
      supabase: supabaseReal,
      provider,
      policyOverrides: { provider_mode: avaliacao.providerMode },
      deps,
      outboxRepo,
      asaasConfig: avaliacao.asaasConfig,
      http: httpReal,
      env,
      config: avaliacao.config,
      ...(setIntervalFn ? { setIntervalFn } : {}),
      ...(clearIntervalFn ? { clearIntervalFn } : {}),
      onTick,
    });
    if (logger && typeof logger.log === 'function') {
      logger.log(`[billing-outbox] runner ativo (provider=${avaliacao.providerMode}, intervalo=${avaliacao.config.intervalSeconds}s, lote=${avaliacao.config.batchSize})`);
    }
    return { ...controlador, motivo: avaliacao.motivo, providerMode: avaliacao.providerMode };
  } catch (err) {
    if (logger && typeof logger.error === 'function') {
      logger.error(`[billing-outbox] falha ao iniciar runner: ${sanitizar(err && err.message)}`);
    }
    return { ativo: false, parar: () => {}, motivo: `falha_bootstrap: ${sanitizar(err && err.message)}`, providerMode: avaliacao.providerMode };
  }
}

module.exports = { iniciarBillingOutboxRunner, avaliarBootstrap, resolverConfigSandbox };
