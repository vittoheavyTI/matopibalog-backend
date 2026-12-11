# App do motorista — tokens da plataforma e menu inferior flutuante

Plataforma primeiro, app depois: fechada a linguagem visual do painel
(`docs/DESIGN_TOKENS_PLATAFORMA.md`), o app do motorista adota o mesmo
sistema.

## Tokens (`app_android/lib/theme/app_tokens.dart`)

- Fundo claro quente `#f6f4ef`, card branco com borda `#ddd6c6`, texto
  quente `#1c1a14`, ação primária verde da marca `#185428`, superfície
  escura verde-petróleo `#103b34` (barra superior e menu, como a sidebar),
  link petróleo `#2a554e`, erro/pendência `#b42318`.
- Raio de botão/campo 10 (`rounded-lg` da plataforma), card 16 no app,
  alvo mínimo de toque 48dp, espaçamento base 8pt.
- Tema escuro na mesma família quente, sem cinza-azulado de template.
- `buildAppTheme(Brightness)` é a única fonte do tema; `main.dart` só
  escolhe claro/escuro pelo `ThemeProvider` existente.

## Menu inferior flutuante (`widgets/menu_inferior_flutuante.dart`)

Padrão familiar (Lei de Jakob), modelo consagrado:

- 4 destinos com ícone + rótulo de texto: **Início**, **Histórico**,
  **Avisos** e **Mais**; ação principal **Novo** destacada no centro.
- **Badge só para pendência que exige ação**: avisos não lidos em Avisos
  (some em zero, teto `99+`).
- **Novo** abre folha inferior com Novo Frete, Nova Despesa, Novo
  Abastecimento e Novo Vale, respeitando permissão `freight.create`,
  plano bloqueado e perfil (vale oculto para autônomo) — mesmas regras
  do drawer anterior.
- **Mais** abre o drawer com todos os destinos de antes (ofertas,
  faturas do autônomo, perfil, minha conta, tema, sair): nada removido.
- Abas mantêm estado (`IndexedStack` preguiçoso: Histórico/Avisos só
  nascem no primeiro toque); voltar do sistema fora do Início retorna
  ao Início; telas empilhadas mantêm voltar previsível.
- Ícones monocromáticos; cor só em ativo (pílula verde) e badge.

## Validação

- `test/menu_inferior_tokens_test.dart`: valores dos tokens, tema
  claro/escuro, rótulos, badge (0/3/99+), toques e alvo ≥48dp.
- Checks Flutter do PR (analyze + test) no head exato.
- Pendente: validação visual em aparelho físico (câmera, GPS, push e
  menu em uso real) — emulador/CI não substituem essa conferência.
