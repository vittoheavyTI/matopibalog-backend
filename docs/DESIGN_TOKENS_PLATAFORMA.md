# Tokens visuais da plataforma — redesign sem "cara de IA"

Macrofrente de redesign da plataforma (painel web). A sidebar aprovada não
deve parecer uma peça moderna colada num conjunto genérico: esta frente fecha
a linguagem visual do restante — tokens, tipografia, cards, botões, tabelas,
formulários e cabeçalhos — começando por Dashboard e Frota, e o app do
motorista adota o mesmo sistema depois (plataforma primeiro, app depois).

## Princípios

- **Padrões familiares primeiro (Lei de Jakob):** navegação, voltar, busca e
  ícones nos lugares consagrados. Modernizar não pode custar reaprendizado
  do operador/motorista.
- **Cor comunica estado, não enfeita:** verde da marca para ação/ativo,
  âmbar para atenção, vermelho para erro/vencido. Nada de arco-íris por item.
- **Público operacional:** transportadora, fazenda com frota própria e
  motorista autônomo, inclusive baixa familiaridade digital. Contraste,
  legibilidade e alvo de toque vencem efeito decorativo.
- **Geometria determinística:** altura reservada de título, baseline de
  número, slot fixo de ícone e grade adaptativa por largura real do conteúdo,
  com sidebar aberta ou recolhida e em qualquer dispositivo.

## Tokens (fonte: `painel_web/src/index.css`, `@theme` do Tailwind 4)

| Papel | Token | Valor |
| --- | --- | --- |
| Fundo da tela | `gray-50` | `#f6f4ef` (claro quente) |
| Superfície/card | branco sobre `gray-50`, borda `gray-200` | `#ddd6c6` |
| Texto principal | `gray-900` | `#1c1a14` |
| Texto secundário | `gray-500/600` | `#716855` / `#57503f` |
| Ação primária/ativo | `green-700` (hover `green-800`) | `#185428` |
| Superfície escura (sidebar) | `emerald-800` | `#103b34` |
| Link/informação | `blue-*` remapeado p/ petróleo | `#2a554e` (`blue-600`) |
| Raio card/botão/campo | `rounded-lg` | `0.625rem` |
| Sombra | `shadow-sm` card, `shadow-lg` modal | tons quentes, sem azul |
| Tipografia | pilha do sistema (CSP `font-src 'self'`) | números tabulares |

As escalas `gray/green/blue/emerald` do Tailwind são remapeadas para os
tokens acima: as telas existentes (Dashboard, Frota e demais) adotam o
padrão sem reescrever classes e sem tocar em lógica, rota ou permissão.

## Regras de aplicação

- **Cards:** fundo branco, borda `gray-200`, `rounded-lg`, `shadow-sm`;
  contador/pendência sempre clicável e levando à resolução.
- **Botões:** primário `green-700` com texto branco; secundário branco com
  borda `gray-300`; destrutivo só com confirmação, permissão elevada e
  auditoria. Alvo mínimo de 44px no painel.
- **Tabelas:** cabeçalho maiúsculo pequeno em `gray-500`, números tabulares,
  linha divisória `gray-100/200`.
- **Formulários:** borda `gray-300`, foco verde da marca com anel suave,
  rótulo sempre visível (nunca só placeholder).
- **Cabeçalhos de tela:** título firme com `letter-spacing` contido, subtítulo
  em `gray-500` dizendo o que a tela resolve.
- **Foco de teclado:** contorno único `green-600`, visível em qualquer tela.
- **Movimento:** curto e funcional; `prefers-reduced-motion` respeitado.

## Validação

- Checks do PR verdes no head exato (frontend/build e Playwright SEC-1).
- Conferência visual em produção após o merge: Dashboard e Frota, sidebar
  aberta e recolhida, largura larga e estreita. Teste de classe não é
  evidência visual; a sidebar só é julgada junto do conjunto redesenhado.

## Direção aprovada (template financeiro, adaptada)

- Fundo off-white quente, cards arredondados brancos e **1–2 cards escuros
  âncora** por tela (verde-petróleo da sidebar): Dashboard = Pendências
  abertas; Rentabilidade = Resultado operacional.
- **Acento único verde da marca** (não laranja do template); vermelho/âmbar
  só como estado (SLA vencido, atenção).
- Gráficos de barras/linha com dados reais: receitas × custos por viagem na
  Rentabilidade; fretes/pendências no Dashboard operacional. Financeiro não
  volta ao Dashboard operacional (permissão `finance.operational.view`).
- Badge de variação/margem junto ao número âncora; ações rápidas visíveis
  (Adicionar Frete, abrir Central). Sem contatos, promo ou enfeite de template.

## Próximos passos da macrofrente

1. Aplicar o mesmo padrão tela a tela (Gerenciamento de Fretes, Torre de
   Controle, Relatórios, Usuários, Configurações), auditando cada elemento
   interativo e a ortografia pt-BR dos textos tocados.
2. App do motorista: menu inferior flutuante de 3–5 destinos herdando estes
   tokens, ícones monocromáticos e estados.

## Financeiro clicável e login no padrão

- Rentabilidade: nenhum card é só demonstrativo — Receita filtra viagens
  finalizadas, Custo direto abre a composição do maior custo, Resultado
  filtra prejuízo e Margem filtra rentáveis; barra do gráfico e alerta de
  informações incompletas levam ao item para resolver na própria tela.
- Login: marca Matopiba Log / "Operação sob controle", fundo verde-petróleo
  e acento verde da marca em todos os templates (sem azul/índigo/vermelho de
  template), rótulos ligados aos campos, foco visível, erro com
  `role="alert"`, modal de recuperação fecha com Escape e movimento reduzido
  respeitado. Configuração personalizada do super-admin continua valendo.
- Resíduo de template a remover: `painel_web/src/App.css` (sem uso).

## Fretes, Torre, Relatórios, Usuários e Configurações no padrão

- Componente único `ResumoCard` (card-botão com ação de resolução,
  `aria-pressed` no filtro vigente, card âncora escuro, alvo ≥44px).
- Fretes: Em andamento (âncora), Pendentes, Finalizados no mês e
  Cancelados filtram a lista; status Pendente entrou no seletor.
- Torre de Controle: críticos/atenção/sem alertas filtram por prioridade;
  ocorrências, comprovações pendentes e sem comprovante recortam a lista
  carregada; Total limpa o recorte. Linhas já levam à viagem/ocorrência/
  comprovante para resolver.
- Relatórios: cards financeiros selecionam as viagens do grupo
  (realizadas, vinculados, autônomos) para o relatório ou levam à lista.
- Usuários: categorias viraram cards de resumo clicáveis com contagem.
- Configurações: completude de empresa/perfil e logomarca levam à aba
  onde se resolve.
- Auditoria: mutações dessas telas já caem na auditoria global (§12).
  Notificações de usuários/permissões e configurações seguem como lacuna
  conhecida (§14), junto de campanhas, financeiro e portal.
- Próximo: app do motorista herdando os tokens; validação visual em
  produção (sidebar aberta/recolhida, larguras) antes de declarar pronto.

## Direção clara aprovada (2026-12-11)

Jordão escolheu a 2ª prévia (leve/vidro) entre sólida, clara, meio-termo e
mesa de operação. Implantada nos tokens e componentes compartilhados:
fundo `#f6f4ef` com curvas de nível sutis, superfícies de vidro
`rgba(255,255,255,.58)` / forte `.86`, borda de vidro `.75`, linha verde
`rgba(24,84,40,.11)`, sombra difusa `0 14px 36px rgba(16,59,52,.07)`,
tinta `#1c2b22`, verde `#185428` e teal `#103b34` só como acento pontual,
número-chave em Georgia, placa em mono. Sidebar flutuante em vidro
esverdeado claro com pílula ativa verde suave; card âncora do `ResumoCard`
e do Financeiro em vidro forte com tinta escura — nenhum bloco escuro
sólido. Validação visual renderizada em produção continua obrigatória
antes de declarar 100%.

## Interface personalizável (2026-12-11)

Jordão avaliou que a direção clara "só mudou a cor" e pediu controle real:
página dedicada **Edição da Interface** (`/configuracoes/interface`, entrada
em Configurações para todos os perfis) com temas modernos prontos (Clara
Matopiba, Petróleo noturno, Cerrado seco, Azul noite, Grafite moderno,
Branco gelo, Terra e estrada, Verde vivo, Roxo contido), edição e mistura
de cores por área (fundo, menus/sidebar, cards, texto principal/secundário,
acento, botões, bordas), pré-visualização ao vivo na plataforma inteira,
salvar neste navegador, descartar, restaurar padrão e exportar/importar o
tema em JSON. Tokens globais `--tema-*` em
`painel_web/src/theme/interfaceTheme.ts` remapeiam também as escalas
`gray/green` existentes, então telas já escritas adotam o tema sem
reescrita; cabeçalho e sidebar leem `--tema-menu`. A página mede o
contraste WCAG das combinações principais e avisa abaixo de 4,5:1 (AA),
sem impedir salvar. Sidebar mais estreita (232px aberta / 72px recolhida),
botão "Recolher" do rodapé removido e substituído pelo **alfinete no canto**
(recolher/fixar aberto, estado lembrado neste navegador, alvo de 44px).
Responsivo: grades colapsam em mobile, controles empilham e a barra de
ações fica fixa embaixo. Persistência é local por navegador nesta etapa
(sem migration); tema por empresa/usuário no backend fica como evolução.
