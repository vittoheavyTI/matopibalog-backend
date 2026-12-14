// Splash inicial nas cores do tema salvo (Edição da Interface), antes do
// bundle montar — sem tela verde forte nem flash. Externo para satisfazer a
// CSP (script-src 'self'). Só aceita hex válido; qualquer falha mantém o
// padrão claro suave definido no index.html.
// v4: tema por aparelho — Computador é a base, Tablet/Celular guardam só as
// diferenças; aqui vale o tema efetivo da largura atual.
(function () {
  try {
    var bruto = localStorage.getItem('matopibalog_tema_interface');
    if (!bruto) return;
    var salvo = JSON.parse(bruto);
    // Tema pré-direção-B (v<=4) será migrado pelo bundle: não pintar o
    // splash com a aparência antiga (incidente 2026-12-14).
    if (!salvo || !(Number(salvo.matopibaLogTema) >= 5)) return;
    var tema = salvo;
    if (salvo && salvo.desktop) {
      var largura = window.innerWidth || 1280;
      var aparelho = largura < 768 ? 'celular' : largura < 1200 ? 'tablet' : 'desktop';
      tema = {};
      var base = salvo.desktop || {};
      var dif = (aparelho !== 'desktop' && salvo[aparelho]) || {};
      for (var k in base) tema[k] = base[k];
      for (var d in dif) tema[d] = dif[d];
    }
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
