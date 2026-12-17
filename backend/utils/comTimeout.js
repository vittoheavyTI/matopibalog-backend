'use strict';

// Limite para operações externas/banco nas Integrações: sem ele, uma consulta
// ou RPC pendurada segurava o card em "Salvando…" até o timeout de 30s do
// painel, sem escrita e sem mensagem acionável. O erro carrega a etapa para
// o log/resposta distinguirem leitura, RPC e teste externo.
function comTimeout(promessa, ms, etapa) {
  let timer;
  const limite = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Tempo esgotado em ${etapa} (${ms} ms).`);
      err.codigo = 'integracao_timeout';
      err.etapa = etapa;
      reject(err);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([Promise.resolve(promessa), limite])
    .finally(() => clearTimeout(timer));
}

module.exports = { comTimeout };
