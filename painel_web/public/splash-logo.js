// Splash inicial com a logomarca completa configurada (login/sidebar),
// salva no aparelho. Sem logo salva, mantém a marca ML do index.html.
(function () {
  try {
    var logo = localStorage.getItem('matopibalog_login_logo') || localStorage.getItem('matopibalog_logo');
    if (!logo) return;
    var cartao = document.querySelector('.splash-cartao');
    var ml = document.querySelector('.splash-ml');
    if (!cartao || !ml) return;
    var img = document.createElement('img');
    img.className = 'splash-logo';
    img.src = logo;
    img.alt = 'Matopiba Log';
    cartao.replaceChild(img, ml);
    var titulo = document.querySelector('.splash-titulo');
    if (titulo) titulo.remove();
  } catch (e) { /* mantém marca ML */ }
})();
