// authorityCache.js — cache em memória de AUTORIDADE com TTL curto.
//
// Decisão do dono (2026-12-15): a base autenticada custava ~1,5–1,9 s por
// rota porque cada requisição relia sessão/usuário/termos/permissões/
// entitlements/escopo no Supabase (RTT Railway↔Supabase de centenas de ms
// por camada). Este cache guarda o RESULTADO já resolvido por poucos
// segundos para a rajada de leituras de uma tela não pagar a pilha inteira
// em cada rota.
//
// Invariantes de segurança:
// - TTL curto (padrão 30 s, teto 60 s; AUTHORITY_CACHE_TTL_MS=0 desliga).
// - Só sucesso entra no cache. Erro/negação por indisponibilidade NUNCA é
//   cacheado: a próxima requisição tenta de novo e falha fechado como hoje.
// - Sem stale: entrada vencida é descartada e recarregada; se recarregar
//   falhar, o erro propaga (nunca serve autoridade velha).
// - Invalidação: toda escrita HTTP bem-sucedida derruba o cache inteiro
//   (middleware em server.js) e revogações de sessão invalidam na hora.
//   Escrita fora deste processo (outra instância, cron, SQL direto) é
//   limitada pelo TTL — é o compromisso explícito da decisão.
// - Geração: uma carga que começou antes de uma invalidação não grava o
//   resultado depois dela (não ressuscita autoridade pré-escrita).
// - Valores são clonados na entrada e na saída: mutação do objeto retornado
//   por um chamador não envenena o cache dos próximos.
// - Tamanho limitado (LRU simples por ordem de inserção).

'use strict';

const MAX_ENTRADAS = 2000;

function ttlMs() {
  const bruto = Number(process.env.AUTHORITY_CACHE_TTL_MS);
  if (!Number.isFinite(bruto) || bruto < 0) return 30000;
  return Math.min(60000, bruto);
}

const entradas = new Map(); // chave -> { valor, expiraEm }
const emVoo = new Map(); // chave -> { geracao, promise }
let geracao = 0;

function clonar(valor) {
  if (valor === null || typeof valor !== 'object') return valor;
  if (typeof structuredClone === 'function') return structuredClone(valor);
  return JSON.parse(JSON.stringify(valor));
}

function obter(chave) {
  if (ttlMs() === 0) return undefined;
  const entrada = entradas.get(chave);
  if (!entrada) return undefined;
  if (entrada.expiraEm <= Date.now()) {
    entradas.delete(chave);
    return undefined;
  }
  // LRU: hit renova a posição sem prorrogar o TTL.
  entradas.delete(chave);
  entradas.set(chave, entrada);
  return clonar(entrada.valor);
}

function gravar(chave, valor, geracaoDaCarga) {
  const ttl = ttlMs();
  if (ttl === 0 || geracaoDaCarga !== geracao) return;
  entradas.delete(chave);
  entradas.set(chave, { valor: clonar(valor), expiraEm: Date.now() + ttl });
  while (entradas.size > MAX_ENTRADAS) {
    entradas.delete(entradas.keys().next().value);
  }
}

/**
 * Retorna o valor cacheado ou executa `carregar()` uma única vez para
 * chamadas concorrentes da mesma chave. Erro propaga e não é cacheado.
 */
async function comCacheAutoridade(chave, carregar) {
  const hit = obter(chave);
  if (hit !== undefined) return hit;

  const geracaoAtual = geracao;
  const pendente = emVoo.get(chave);
  if (pendente && pendente.geracao === geracaoAtual) {
    return clonar(await pendente.promise);
  }

  const promise = (async () => carregar())();
  emVoo.set(chave, { geracao: geracaoAtual, promise });
  try {
    const valor = await promise;
    gravar(chave, valor, geracaoAtual);
    return clonar(valor);
  } finally {
    const atual = emVoo.get(chave);
    if (atual && atual.promise === promise) emVoo.delete(chave);
  }
}

function invalidarCacheAutoridade() {
  geracao += 1;
  entradas.clear();
  emVoo.clear();
}

/**
 * Middleware: qualquer escrita HTTP bem-sucedida pode ter mudado usuário,
 * perfil, template, override, entitlement, termo, escopo ou sessão — na
 * dúvida, derruba tudo. Leituras (GET/HEAD/OPTIONS) não invalidam.
 */
function invalidarAutoridadeAposEscrita(req, res, next) {
  const metodo = String(req.method || '').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(metodo)) {
    res.on('finish', () => {
      if (res.statusCode < 400) invalidarCacheAutoridade();
    });
  }
  return next();
}

module.exports = {
  comCacheAutoridade,
  invalidarCacheAutoridade,
  invalidarAutoridadeAposEscrita,
  _ttlMs: ttlMs,
  _tamanho: () => entradas.size,
};
