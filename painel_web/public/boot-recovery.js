// boot-recovery.js — watchdog do splash estático (incidente 2026-12-13).
//
// Após um deploy, uma aba com o HTML antigo em cache (GitHub Pages serve
// max-age=600) aponta para o bundle com hash da versão anterior, já apagado:
// o módulo principal retorna 404, o React nunca monta e a tela fica presa
// no splash "Carregando…" para sempre — sem erro, sem botão, sem saída.
//
// Este script (externo, CSP script-src 'self') roda antes do bundle e:
// 1. escuta erro de carregamento de script de /assets/ (bundle apagado);
// 2. se em 10s o splash estático continuar na tela sem a marca de boot do
//    main.tsx, considera o boot travado;
// 3. recupera com cache-bust na raiz (?__v=), preservando a rota via
//    sessionStorage.redirect (o spa-redirect.js restaura o deep-link);
// 4. no máximo 2 tentativas automáticas por sessão — depois disso mostra
//    mensagem em pt-BR com botão manual, nunca splash infinito silencioso.
(function () {
  var CHAVE = 'matopiba:boot-recovery';
  var MAX_TENTATIVAS = 2;

  function tentativas() {
    try { return Number(sessionStorage.getItem(CHAVE) || '0') || 0; } catch (e) { return MAX_TENTATIVAS; }
  }

  function mostrarErroManual() {
    var sub = document.querySelector('.splash-inicial .splash-sub');
    if (sub) sub.textContent = 'Não foi possível carregar o sistema. Verifique a conexão e tente novamente.';
    var cartao = document.querySelector('.splash-inicial .splash-cartao');
    if (cartao && !cartao.querySelector('button')) {
      var botao = document.createElement('button');
      botao.type = 'button';
      botao.textContent = 'Tentar novamente';
      botao.style.cssText = 'margin-top:10px;padding:10px 18px;border:0;border-radius:10px;background:var(--splash-botao,#185428);color:var(--splash-botao-texto,#fff);font-weight:700;cursor:pointer';
      botao.addEventListener('click', function () {
        try { sessionStorage.removeItem(CHAVE); } catch (e) {}
        recuperar();
      });
      cartao.appendChild(botao);
    }
  }

  function recuperar() {
    if (tentativas() >= MAX_TENTATIVAS) { mostrarErroManual(); return; }
    try { sessionStorage.setItem(CHAVE, String(tentativas() + 1)); } catch (e) {}
    var token = 'boot-' + Date.now();
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('__v', token);
      if (url.pathname !== '/') sessionStorage.redirect = url.toString();
    } catch (e) {}
    window.location.replace('/?__v=' + encodeURIComponent(token));
  }

  function bootTravado() {
    return !document.documentElement.dataset.matopibaBoot &&
      !!document.querySelector('.splash-inicial');
  }

  window.addEventListener('error', function (evento) {
    var alvo = evento && evento.target;
    if (alvo && alvo.tagName === 'SCRIPT' && /\/assets\//.test(alvo.src || '')) {
      // Bundle principal apagado pós-deploy: recupera já, sem esperar o prazo.
      setTimeout(function () { if (bootTravado()) recuperar(); }, 300);
    }
  }, true);

  setTimeout(function () { if (bootTravado()) recuperar(); }, 10000);
})();
