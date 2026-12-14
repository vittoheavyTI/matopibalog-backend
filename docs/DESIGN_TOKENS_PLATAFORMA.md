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
em Configurações, exclusiva do super admin — cliente não vê a aba nem acessa a rota) com temas modernos prontos (Clara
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

## Edição da Interface v2 — sidebar separada (2026-12-11)

Jordão pediu mais controle e apontou erro: a cor da sidebar "só aplicava de
cima para baixo" — era o gradiente de vidro (78% → 58% → cor do card) que
esmaecia até o rodapé. Correção e ampliação:

- **Sidebar com seção e controles próprios**, separados das outras áreas:
  fundo, **barra de transparência** (0–90%, opacidade única), texto, texto
  secundário, fundo/texto do item ativo, hover, borda e **largura**
  (200–300px; recolhida pelo alfinete continua 72px). Fundo é cor
  **uniforme em toda a altura**, sem gradiente.
- **Cores dos textos por área**: principal, títulos, secundário, texto dos
  botões, além dos textos próprios da sidebar.
- Cada controle de cor tem seletor + hexadecimal (com rascunho, aceita
  digitar) + **RGB e HSL numéricos precisos** e **botão de restaurar
  padrão individual**; cada seção tem "Restaurar seção" e o tema inteiro
  mantém o restaurar global.
- **Misturador mais preciso**: proporção com decimal (slider fino + número
  exato), modo RGB ou HSL (caminho curto do matiz), amostras da cor atual,
  do resultado e da segunda cor, com RGB/HSL do resultado.
- Contraste AA agora inclui sidebar, item ativo e texto dos botões.
- Temas salvos na v1 migram derivando os campos novos das cores antigas;
  exportação passa a `matopibaLogTema: 2` (importação aceita v1 e v2).

### Adicional (captura de Configurações, mesma data)

- **Configurações organizada**: todos os menus/abas num conjunto só
  (`config-abas-matopiba`), incluindo **Edição da Interface** como aba do
  conjunto (saiu o banner separado), tudo nos tokens `--tema-*` para as
  edições de cor agirem também ali. Cards de contagem grandes removidos:
  para **administrador não aparecem**; para **operador** viram chips
  discretos e clicáveis (empresa/perfil/logomarca) que levam à aba certa.
- **Cards e Campos com controles separados**: cards (fundo, borda,
  espessura 0–4px, raio 0–36px) e campos/inputs (fundo, borda, texto,
  placeholder, foco, espessura 0–4px, raio 0–28px), cada um com restaurar
  padrão individual e de seção. Tokens `--tema-card-*`/`--tema-campo-*`
  aplicados em `.vidro-matopiba` e nos inputs/selects/textareas globais
  (especificidade acima das utilitárias para a cor agir de verdade), com
  campo de exemplo ao vivo na seção Campos. Exportação v3, migração de
  temas v1/v2 derivando os campos novos.

## Aparência do login × Edição da Interface (2026-12-11)

- Configurações → **Aparência** edita somente a página de login (logomarca,
  fundo, template/geometria do card e rodapé), com controles precisos
  (slider + valor exato, cor + hexadecimal). Título/subtítulo visíveis foram
  removidos do login (a logomarca já identifica; dados antigos preservados
  no backend/localStorage, sem campo de edição).
- Com “Usar cores da Edição da Interface” ligado (padrão), fundo, card,
  textos, botão e campos do login vêm do tema salvo; desligado, valem as
  cores do template/campos da própria Aparência.
- Login real e pré-visualização renderizam o **mesmo componente**
  (`painel_web/src/components/LoginVisual.tsx`), nos mesmos tokens/medidas;
  a prévia usa viewport virtual por dispositivo (1280×800, 834×1112,
  390×844) escalado para a coluna — proporções exatas, sem maquete paralela.
- Splash de atualização/abertura: cartão suave nas cores do tema salvo
  (`public/splash-tema.js` antes do primeiro paint + `SplashInicial` no
  React, mesmo desenho), sem verde forte de tela cheia nem flash.
- Abas de Configurações: botões separados nos tokens do tema, sem fundo
  forte atrás do conjunto, uma linha só no desktop e rolagem horizontal
  discreta no mobile; aba ativa evidente (fundo do item ativo + borda de acento).
- Edição da Interface e Aparência: **pré-visualização por setor**, ao lado
  dos controles de cada setor e rolando junto com a página (sem painel
  fixo/sticky que só rolava os campos). Barra flutuante de ações rente ao
  limite inferior (`bottom-2`).
- Ajuste da logomarca: modal largo com controles à esquerda e o **card de
  login inteiro** à direita (mesmo componente do login real), escala e
  posição horizontal/vertical (`loginLogoX`/`loginLogoY`) no espaço real.
- Sidebar: controles separados de fundo/fonte do item selecionado,
  fundo/fonte ao passar o mouse (`sidebarHover`/`sidebarHoverTexto`) e
  fonte normal (`sidebarTexto`), com contraste AA também no hover.
- ~~Prévia por aparelho só muda o tamanho simulado~~ — superado pela seção
  seguinte (configurações independentes por aparelho).

## Configurações independentes por aparelho + sidebar avançada (2026-12-11)

- **Edição da Interface e Aparência do login** têm configurações
  independentes para **Computador** (≥1200px), **Tablet** (768–1199px) e
  **Celular** (<768px). O Computador é a **base**; Tablet/Celular guardam só
  as **diferenças** — o que não foi mexido no aparelho menor é **herdado** da
  base (mudar a base reflete no que herda). Indicador “Editando: <aparelho>”
  com selo personalizado/herdando; **restaurar padrão por aparelho** (menor
  volta a herdar; Computador volta ao padrão sem apagar diferenças).
- Tema v4 no mesmo `localStorage` (`{desktop, tablet?, celular?}`); temas
  v1–v3 viram a base do Computador. Exportar/importar JSON leva os três
  aparelhos (arquivo antigo continua aceito). Splash lê o tema efetivo da
  largura atual; cruzar a faixa de aparelho troca o tema sem recarregar.
- Login: diferenças em `loginDispositivos` no mesmo blob JSON de
  configurações do backend (**sem migration**), sanitizadas na escrita e na
  leitura pública (`backend/utils/configDispositivos.js`); imagens são
  globais, por aparelho mudam escala/posição/template/geometria/rodapé.
  A tela de login aplica a config efetiva do aparelho real.
- **Sidebar**: submenus ocultos expansíveis pelo título do grupo
  (`sidebarSubmenus`), com modo **único** (abrir um recolhe o anterior) ou
  **múltiplo** (mantém abertos até recolher manualmente); grupo da página
  atual abre por padrão e recolher manual é respeitado/persistido.
  Alto-relevo opcional de menus e títulos, salto para a frente no hover
  (respeita redução de movimento), arredondamento ajustável, fonte e tamanho
  dos menus/títulos, cores próprias dos títulos de grupo — fundo com opção
  **sem cor** (transparente, padrão) — e **efeito Glass** opcional com
  intensidade (blur/saturação, véu de brilho diagonal e fundo mais
  translúcido conforme a intensidade, para o efeito aparecer de fato) —
  tudo com controles na seção da sidebar, prévia por setor e contraste AA.
  Ícones Lucide uniformes (20px, traço 1,8) em todos os itens.

## Dashboard editável (2026-12-11)

- "Meu painel" no Dashboard: super-admin e Gestor/Administrador da empresa (`company.settings.manage`) editam; demais perfis veem o layout salvo/padrão. Ver `docs/PERFIL_GESTOR_EMPRESA.md`.
- Biblioteca em overlay com **seletor de tipo de card** (Contadores, Gráficos, Relógios, Listas e medidores): só as opções do tipo escolhido aparecem, cada uma com **prévia visual pronta** do card com dados reais, e prévia final antes de aplicar. Modelos: contador discreto/colorido/gradiente/em anel, barras verticais/horizontais, linha, área, rosca, relógio analógico/digital, medidor e lista ordenada. Escolhe dado real (pendências/SLA, motoristas em viagem/bloqueados, empresas em frete, relógio), título, cor do card e **cor/largura da borda** pelo seletor de cor padrão da plataforma (amostra + hexadecimal + RGB/HSL).
- Performance: relógio com tick isolado (não re-renderiza a grade a cada segundo), widgets memoizados, arrasto/redimensionamento com `requestAnimationFrame` só quando a célula muda, título com estado local confirmado no blur/Enter e persistência do arrasto debounced — digitar e adicionar não travam.
- Grade de 12 colunas: arrastar pelo título posiciona, canto inferior direito redimensiona, teclado com setas (Shift redimensiona), editar/duplicar/remover por card e restaurar padrão. Sem sobreposição.
- Layout persistido no backend (decisão de Jordão em 2026-12-12, migration 095): **pessoal** segue a conta em qualquer navegador/aparelho e **modelo da empresa** é o padrão da equipe definido por quem tem `company.settings.manage`. Precedência: pessoal > modelo da empresa > padrão do sistema. No editor, alternar entre "Meu layout" e "Modelo da empresa"; "Usar modelo/padrão" remove o pessoal e "Remover modelo" apaga o modelo. Auditoria em `dashboard_layout_events` (antes/depois) + middleware global; mudança do modelo notifica os administradores (menos o autor). O `localStorage` (`matopiba-dashboard-layout-v1:<empresa>:<usuário>`) virou cache/migração: layout local antigo sobe para o pessoal na primeira leitura sem layout salvo e, sem backend, o painel segue neste navegador.
- Responsivo: tablet 8 colunas, celular 4 com widgets empilhados na ordem. Cards de pendência clicam para a Central de Pendências no período correspondente.

## Card de parâmetros/filtros (2026-12-13)

- Padrão único: `painel_web/src/components/CardParametros.tsx` — card branco
  arredondado com título em caixa alta + ícone de filtro, rótulos em caixa
  alta, campos grandes (`classeCampoParametro`), opções segmentadas
  (`OpcoesParametro`, com `aria-pressed`) e ações primária/secundária
  (`BotaoPrimarioParametro`/`BotaoSecundarioParametro`, alvo mínimo 44px).
- Origem: card "Parâmetros" da página Relatórios, aprovado por Jordão como
  padrão para todo o sistema. Aplicado em Relatórios, Rentabilidade, Acerto
  de Motoristas e Torre de Controle; tela nova com filtros semelhantes usa o
  componente em vez de montar o card à mão.
- Filtro de motorista (ou outra lista grande) usa `ComboboxParametro`, no
  mesmo arquivo: escreve para procurar sem diferenciar acento/caixa
  ("joao" encontra "João"), "Todos os Motoristas" sempre no topo da lista,
  recentes do aparelho antes de digitar, resultados limitados a 10 com
  aviso para refinar, teclado com setas/Enter/Escape e alvo mínimo 44px.
  Aplicado em Relatórios, Rentabilidade, Acerto de Motoristas, Torre de
  Controle, Gerenciamento de Fretes e Resumo do Motorista (2026-12-13);
  `<select>` nativo
  só para listas curtas e fechadas (situação, resultado, período).

## Direção B — sálvia e areia com relevo tátil (2026-12-14)

Aprovada por Jordão na prévia isolada `previa-matopiba-sem-cara-de-ia`
(opção B meio-termo, relevo ligado). É o **tema padrão** (`TEMA_PADRAO`
"Sálvia e areia" em `painel_web/src/theme/interfaceTheme.ts` + `@theme` de
`index.css`); tema salvo/personalizado na Edição da Interface **não** é
sobrescrito — quem personalizou mantém, e "restaurar padrão" volta à B.

| Papel | Valor |
| --- | --- |
| Fundo da tela (areia) | `#e9e1cf` |
| Cartão/superfície (branco quente) | `#fffcf4` (`--color-white` acompanha o cartão do tema claro) |
| Superfície 2 / campo | `#ddd2ba` / `#f2ead8` |
| Texto grafite | `#232a24` / `#47524a` / `#5c665a` |
| Linha / linha forte / base do relevo | `#d0c2a2` / `#ac9a72` / `#a8946d` |
| Sidebar sálvia / hover / ativa | `#4e6253` / `#435647` / `#17453a` (texto branco) |
| Texto sidebar / rótulo | `#eef3ec` / `#e2ecdf` / `#d8e6d5` |
| Ação primária / acento / verde-vivo | `#17453a` — mesmo verde da seleção da sidebar (hover `#435647`) / `#17663a` / `#35b558` |
| Filete mostarda (só item ativo e card âncora) | `#e0a92e` |
| Âmbar / vermelho / azul de estado | `#8a5705` sobre `#f7ecd2` · `#b3261e` sobre `#f9e3e0` · `#1d5f8a` sobre `#e0ecf3` |
| Foco | `#9a6206` (3px, offset 2px); na sidebar `#ffd97a` |
| Raio | 8px painéis, 6px controles, pill só status |

- **Relevo tátil contido** (interruptor Alto-relevo, padrão ligado):
  `--sombra-painel` (borda clara em cima, escura embaixo, sombra curta),
  item ativo da sidebar **pressionado** com filete de 3px
  (`--sombra-pressionado`), campos **rebaixados** (`--sombra-rebaixado`),
  botão primário com `--sombra-botao`, sidebar com `--sombra-sidebar`.
  Desligar o interruptor volta ao plano. Sem neumorfismo genérico.
- **Glass desligado por padrão**, continua opcional: sem ele, `.vidro-*`
  são cartões sólidos na cor do tema e não há blur/gradiente decorativo
  (fundo areia sólido). Ligar o Glass na Edição da Interface restaura o
  efeito translúcido.
- **Hierarquia desigual** nos componentes compartilhados: `ResumoCard`
  âncora maior com filete mostarda; demais menores, sem blob/gradiente/
  salto no hover; progresso sólido; número tabular sem serifada.
- Tipografia: mantida a pilha do sistema (CSP `font-src 'self'`, sem custo
  de carregamento); Archivo/IBM Plex Mono da prévia **não** foram adotadas.
  Números tabulares em toda a tela.
- Contraste AA conferido nos pares principais (texto/fundo, sidebar,
  ativo, botão, estados). Alvos ≥44px, sidebar recolhível, cabeçalho
  validado e Central de Pendências preservados.
