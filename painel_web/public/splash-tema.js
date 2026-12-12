// Splash inicial nas cores do tema salvo (Edição da Interface), antes do
// bundle montar — sem tela verde forte nem flash. Externo para satisfazer a
// CSP (script-src 'self'). Só aceita hex válido; qualquer falha mantém o
// padrão claro suave definido no index.html.
(function () {
  try {
    var bruto = localStorage.getItem('matopibalog_tema_interface');
    if (!bruto) return;
    var tema = JSON.parse(bruto);
    var hex = /^#[0-9a-fA-F]{6}$/;
    var raiz = document.documentElement.style;
    var mapa = {
      fundo: '--splash-fundo',
      card: '--splash-card',
      textoTitulo: '--splash-titulo',
      textoSuave: '--splash-suave',
      botao: '--splash-botao',
      botaoTexto: '--splash-botao-texto',
      acento: '--splash-acento',
      borda: '--splash-borda',
    };
    for (var campo in mapa) {
      if (hex.test(tema[campo] || '')) raiz.setProperty(mapa[campo], tema[campo]);
    }
    if (hex.test(tema.fundo || '') && document.body) {
      document.body.style.background = tema.fundo;
    }
  } catch (e) { /* padrão claro do index.html */ }
})();
