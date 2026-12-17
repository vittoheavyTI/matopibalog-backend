# AGENTS — Governança de Agentes (Matopiba Log)

> Documentação local e neutra. Vale para Claude, Codex ou qualquer outro agente
> que trabalhe neste repositório. Objetivo: trabalho seguro, sem conflitos, sem
> alterações fora de escopo e sem gasto desnecessário de créditos.
>
> ⚠️ Não confundir com o `AGENTS.md` da **raiz** do projeto, que é um documento de
> diagnóstico/ambiente e histórico de sessões (assunto diferente). A governança de
> agentes vive **aqui**, em `docs/agents/`.

Documentos relacionados:
- [PROTOCOLO_AGENTES.md](PROTOCOLO_AGENTES.md) — papéis e responsabilidades.
- [SKILLS_MATOPIBA_LOG.md](SKILLS_MATOPIBA_LOG.md) — playbooks por área.
- [HANDOFF_TEMPLATE.md](HANDOFF_TEMPLATE.md) — modelo de passagem entre agentes.

---

## 1. Regra central

- **Somente um agente implementador por branch.** Dois implementadores na mesma
  branch geram conflito e retrabalho.
- **Auditores são read-only.** Leem, apontam, classificam risco. Não editam.
- **Planejadores geram relatórios, não código.** Backlog, prioridades, proposta de
  PRs pequenos — nunca diffs de produto.
- **Release só faz git (stage/commit/push/PR/merge) quando autorizado** de forma
  explícita e por etapa.

---

## 2. Regras Git

- **Nunca usar `git add .`** — sempre stage seletivo, arquivo por arquivo.
- **Stage seletivo obrigatório** (`git add <caminho-específico>`).
- **Nunca commitar `dist/`** (build gerado).
- **Nunca commitar** `.env`, `.idea/`, `.claude/`, relatórios temporários,
  scripts temporários (`teste_*.ps1`, etc.) nem PDFs locais.
- **Nunca mexer em stashes sem autorização** (não aplicar, dropar ou criar).
- **Nunca abrir PR sem auditoria** prévia.
- **Nunca fazer merge sem autorização separada** (autorizar PR ≠ autorizar merge).

---

## 3. Regras de escopo

- **Web, app, backend e banco em PRs separados.** Nunca um PR atravessando camadas.
- **Não misturar visual com cálculo financeiro** no mesmo PR.
- **Não misturar bugfix com refator.**
- **Não misturar app Android com painel web.**
- **Não mexer em RLS / storage / policies / migrations sem autorização explícita.**

---

## 4. Fluxo obrigatório

```
Auditoria
  → Implementação pequena (escopo mínimo, arquivos autorizados)
    → Validação (teste/observação real do comportamento)
      → Build / analyze (quando a ferramenta estiver disponível)
        → Stage seletivo
          → PR
            → Auditoria remota
              → Merge autorizado
```

Cada seta é um ponto de parada: o agente para e relata antes de avançar.

---

## 5. Regras de verdade

- **Não declarar "corrigido" sem teste ou validação.**
- **Se não testou, dizer "não testado".**
- **Se validou só por leitura de código, dizer exatamente isso** ("validado por
  revisão estática, sem execução").
- **Não fabricar resultado** (logs, saídas, números).
- **Não esconder incerteza** — sinalizar o que ficou em aberto e o risco residual.

---

## 6. Textos visíveis em pt-BR

- **Toda intervenção deve revisar a acentuação e a ortografia em português
  brasileiro (pt-BR) dos textos visíveis tocados** — títulos, rótulos, botões,
  placeholders, mensagens de erro/sucesso, toasts, `aria-label` e textos de
  documentos gerados — corrigindo os erros encontrados no mesmo PR, sem
  alterar lógica nem UX.
- Não "corrigir" identificadores de código, rotas, chaves de API/banco, enums
  nem ids de DOM: acento é só para texto exibido ao usuário.
- Ao auditar uma página, varrer também padrões óbvios sem acento
  (ex.: `veiculo`, `manutencao`, `relatorio`, `configuracao`, `nao foi
  possivel`) nos textos visíveis vizinhos e corrigir os casos inequívocos,
  listando o escopo no PR.

## 7. Auditoria de produção ao fechar página

- **Ao concluir implementações em cada página, auditar e investigar possíveis
  erros em produção antes de fechar a frente** — abrir a página, verificar
  mensagens de erro, estados vazios indevidos, filtros e ações principais, e
  corrigir os erros encontrados no mesmo ciclo, sem deixar passar.
- Erro de carregamento não deve ser mascarado por empty-state nem engolido
  silenciosamente: a falha precisa ficar visível e ser investigada até a
  causa raiz (log/endpoint), com evidência registrada no PR.

## 8. Página só entregue 100% funcional

- **Uma página só é entregue com todas as funcionalidades funcionando.**
  Ao concluir implementações em cada página, auditar **todos os elementos
  interativos** — botões, filtros, busca, atualizar, cards clicáveis,
  pendências, abas, formulários, modais (fechar por botão, fundo e `Escape`)
  e ações destrutivas (com confirmação) — procurando handlers mortos ou
  quebrados, incluindo ação cujo efeito fica fora da tela (ex.: trocar de
  painel sem rolar/focar até o formulário).
- Essa auditoria interativa soma-se à auditoria de produção (§7) e à
  revisão de pt-BR (§6): os três gates precisam passar antes de fechar a
  frente, sem deixar detalhe para correção posterior.

## 9. Entrega final: funcional, atrativa e testada como operador

- **O fechamento de cada página/macrofrente inclui teste em produção
  simulando um operador inserindo os dados** (conta/tenant de validação
  indicado, dados fictícios claramente identificáveis deixados para
  validação visual quando solicitado), cobrindo todos os recursos e
  formulários da página de ponta a ponta.
- Nesse teste final, verificar também **responsividade** (desktop e
  larguras menores), **usabilidade** (fluxo, foco, feedback, estados
  vazios/erro), **idempotência** (duplo clique/retry não duplica registro;
  conflito retorna erro claro), **notificações** (toasts de sucesso/erro e
  pendências/alertas gerados) e possíveis melhorias de atratividade para o
  trabalho diário — corrigindo ou registrando no mesmo ciclo.
- A entrega é um produto **funcional e atrativo**, não apenas sem erro:
  os gates de pt-BR (§6), auditoria de produção (§7) e 100% funcional
  (§8) somam-se a este teste final de operador antes de fechar a frente.

## 10. Sessão não derruba o operador trabalhando

- **Atividade real conta como uso**: mouse, teclado, rolagem, toque e foco
  mantêm a sessão do painel (renovação silenciosa antes de expirar), não só
  clique em botão ou chamada à API. Preencher formulário longo nunca pode
  terminar em logout com perda do que foi digitado.
- Sem atividade, **avisar antes** de expirar; o idle de segurança do backend
  continua valendo (inatividade real expira).
- Envio rejeitado só por sessão expirada deve renovar e repetir uma única
  vez (a requisição não foi executada), preservando o formulário.

## 11. Fechar macrofrente atualizando a documentação

- **Ao final de cada macrofrente, atualizar todos os documentos** do
  sistema: documento de estrutura/arquitetura vigente, planejamento e
  backlog, runbooks afetados e este governança quando houver regra
  nova — registrando o que foi realizado, com evidência (PR/merge,
  testes, validação em produção).
- **Remover do planejamento o que foi concluído** (ou marcar como
  concluído com data e referência), para o planejamento mostrar só o
  que falta. Item concluído não fica parecendo pendente.
- Documento desatualizado é defeito: foi assim que a auditoria inicial
  encontrou o projeto (arquitetura/contexto superados pelo código).
  Nenhuma macrofrente fecha com a documentação contando outra história.
- Planejamento futuro de importação em massa, OCR e assistente de IA:
  ver `docs/PLANEJAMENTO_IMPORTACAO_OCR_IA.md`.
- Documento de estrutura vigente: `docs/ESTRUTURA_SISTEMA_ATUALIZADA.md`
  (atualizado no fechamento da macrofrente Frota, 2026-12-11).

## 12. Tudo que o operador faz fica auditável em relatório

- **Toda criação, atribuição, edição, cancelamento, arquivamento,
  exclusão ou outra ação de operador dentro do sistema precisa estar
  disponível para conferência em relatório e auditoria**, com quem fez,
  quando, empresa, ação, entidade afetada, motivo (quando houver),
  antes/depois, IP e contexto da requisição.
- A trilha global é `operator_audit_events` (migration 092), alimentada
  pelo middleware `backend/middlewares/operatorAudit.js` em toda escrita
  fora de `/auth` (auth já tem `auth_event_audit`), de forma append-only
  e fail-open: auditoria nunca derruba a operação.
- Relatório: `GET /relatorios/auditoria-operadores` (JSON ou
  `?formato=csv`, filtros por módulo/ação/ator/entidade/período).
- Handler de domínio com antes/depois reais deve informar
  `req.auditContext = { entityType, entityId, action, reason, before, after }`;
  sem isso, payload sanitizado + resposta são a evidência e
  `before_snapshot` fica nulo — nunca inventar estado anterior.
- Cancelar/excluir continua exigindo permissão elevada por perfil (§9 da
  Frota/`fleet.delete` e equivalentes) e o registro permanece auditável;
  segredos (senha/token) são sempre redigidos da trilha.
- Cobertura, lacunas conhecidas e próximos passos:
  `docs/AUDITORIA_GLOBAL_OPERADORES.md`. Nova funcionalidade só fecha
  com a ação aparecendo nesse relatório.

## 13. UX de padrões familiares (plataforma e app)

- **Lei de Jakob**: o usuário passa a maior parte do tempo em outros
  sistemas/apps; o Matopiba deve se comportar como ele já espera —
  navegação, voltar, busca, gestos e ícones nos lugares e sentidos
  consagrados. Modernizar a aparência não pode custar reaprendizado;
  desvio de padrão só com ganho operacional claro, testado com
  operador/motorista real.
- **App do motorista: menu inferior flutuante** no modelo consagrado
  (referência citada por Jordão: Instagram), com **3 a 5 destinos** de
  primeiro nível, ação principal destacada no centro quando houver e
  badge só para pendência que exige ação. Destino além de cinco vai
  para "Mais"/perfil — nunca espremer a barra.
- **Alvos de toque de no mínimo 48dp no app** (44px no painel), com
  **rótulo de texto** junto ao ícone nos destinos principais; ícone
  sozinho só onde o significado é universal ou com tooltip/aria-label.
  Motorista pode estar em movimento, com luva ou baixa familiaridade
  digital (inclusive baixa alfabetização): alvo grande e palavra clara
  vencem minimalismo.
- **Voltar previsível**: voltar do sistema/gesto retorna à tela
  anterior sem perder preenchimento; modal/painel fecha com
  Escape/toque fora/botão visível; ação destrutiva sempre com
  confirmação, permissão elevada (§12) e registro auditável.
- **Ordem de padronização: plataforma primeiro, app depois.** A
  linguagem visual fecha no painel (tokens, ícones monocromáticos,
  cards, botões, sidebar aprovada) e só então o app adota o mesmo
  sistema — mesma marca, ícones e estados — para painel e app
  parecerem o mesmo produto, sem "cara de feito por IA" em nenhum dos
  dois.
- **Sem excesso de cores nem modernidade decorativa**: cor comunica
  estado/ação (ativo, alerta, erro, sucesso), não enfeita item de
  menu. Público operacional (transportadora, fazenda com frota
  própria, motorista autônomo): contraste, legibilidade e
  familiaridade acima de efeito visual.
- Skill de design correspondente: `matopiba_design` (custom skill do
  Jack), que espelha esta seção.

## 14. Mudança de operador notifica os responsáveis, sem spam

- **Toda inserção/mudança feita por usuário notifica os responsáveis**
  (administradores ativos da empresa e, quando houver, o motorista
  diretamente afetado), além do registro auditável (§12). Quem executou
  a ação não é notificado da própria ação.
- Anti-spam obrigatório: `dedupe_key` por evento (entidade + ação +
  versão), push só no insert novo, e notificação com link direto para
  resolver/conferir (ex.: `/frota`, Central de Pendências).
- Cobertura atual: fretes, lançamentos, ePOD, ocorrências, Frota
  (ativo, composição, vínculo/troca de motorista, pneu, manutenção,
  documento, odômetro, arquivar/cancelar) e Central de Pendências
  (assumir/agendar/adiar/retomar e Prazos SLA), via
  `notificacaoService.notificarEventoOperacional`.
- Funcionalidade nova só fecha com: ação no relatório de auditoria
  (§12) **e** notificação aos responsáveis por esta regra.

## 15. Deploy nunca trava a aba antiga (boot/cache)

- **Reload simples pós-deploy é proibido** no painel: o GitHub Pages serve
  o `index.html` com cache (~10 min) e o HTML velho aponta para bundle com
  hash apagado — a aba fica presa no splash estático, sem React, sem erro
  (incidente 2026-12-13, Reforma Tributária após o PR #582, que nem tocava
  a página). Toda recarga de versão/chunk usa `recarregarComCacheBust`
  (rota preservada em `sessionStorage.redirect`, destino `/?__v=<token>`).
- O watchdog `painel_web/public/boot-recovery.js` é a última trava: bundle
  principal que não carrega ou splash estático por 10 s sem marca de boot
  recupera com cache-bust (máx. 2×/sessão) e depois mostra erro com botão.
  Não remover nem enfraquecer sem substituto equivalente testado.
- Fechar frente que gera novo bundle exige conferir, além de
  `version.json`/health/incidentes, o comportamento de uma aba aberta antes
  do deploy ao navegar para rota lazy/deep-link. Detalhe e histórico em
  `docs/OBSERVABILIDADE_FASE1.md`.

## 16. Comissão do motorista: "Paga comissão?" Sim/Não (2026-12-13)

- Cadastro/edição do motorista tem seletor **Paga comissão? Sim/Não** +
  percentual pt-BR (`motoristas.paga_comissao`, migration 104). Há empresas
  que não pagam comissão: **Não → comissão 0** em acerto, rentabilidade,
  dashboard, relatórios, ficha, criação de frete, redação do motorista e
  app, **sem apagar o percentual** (religar não exige redigitar).
- Regra única em `backend/utils/comissao.js` (`calcularComissao(valor,
  percentual, tipo, paga_comissao)`); painel espelha em
  `painel_web/src/utils/comissaoMotorista.ts`. Autônomo continua sem
  comissão percentual. Legado sem flag: percentual manda (0 = não paga);
  backfill da 104 preserva o comportamento dos existentes.
- Lançamentos históricos fechados não são alterados; acerto/rentabilidade/
  relatórios são apurações sobre o cadastro atual, como já ocorria ao
  editar o percentual.
- Backend tolera a coluna ausente pré-migration (escrita codifica Não como
  percentual 0; leitura de flag degrada para legado).
- Página Motoristas tem busca sobre a lista completa da empresa (nome,
  CPF/telefone/e-mail/placa, sem acento/caixa, limpar e estado vazio).
- Organização de navegação (2026-12-13): Usuários = contas/acessos; cadastro
  operacional do motorista só em Motoristas (card em Usuários navega para
  lá). **Perfis e Permissões** é governança e vive em **Configurações**
  (menu e aba), mantendo rota `/perfis-permissoes` e gate
  `permissions.manage`; em Usuários só atalho discreto.
- Estrutura Operacional: **responsável da filial** (passo 2) é a pessoa de
  referência da unidade, escolhida entre usuários existentes, e **não
  concede acesso**. Quem enxerga o quê é o passo 5, **vincular usuários
  aos escopos** (Local/Regional/Global), depois de filiais/regiões/centros
  e antes de ativar o controle por escopo. Pessoa sem usuário: convidar/
  criar antes em Usuários.

## 17. Conferência geral super admin + empresas (2026-12-13)

Auditoria página a página pedida por Jordão (ele encontrou erros de cima a
baixo; Jack deve encontrar antes). Regras que ficam, valem para toda tela:

- **Menu = rota = API**: item de menu usa exatamente a mesma condição da
  rota (permissão efetiva e/ou entitlement). Menu visível sem permissão
  real e rota acessível sem menu são defeitos. Ex.: Relatórios/Histórico
  exigem `reports.financial.view`, Gerenciamento de Fretes `freight.view`,
  Estrutura `estrutura_operacional.gerenciar` + entitlement.
- **Erro ≠ vazio**: falha de carga nunca vira lista vazia/zeros; mostra
  erro com "Tentar novamente". Vale também para catálogos e termos.
- **Sem falso sucesso**: "Salvo!"/"Copiado" só depois da confirmação real
  (API/clipboard). Erro de validação não esconde o formulário.
- **Mutação só para quem gerencia**: criar/editar/excluir/aprovar/revogar
  só aparece com a permissão `.manage` correspondente (a API já negava;
  a tela não deve oferecer). Somente-leitura vê a lista, não os botões.
- **Destrutivo pede confirmação nomeando o alvo** (suspender empresa,
  revogar parceiro/acesso) e ação com trava anti duplo clique.
- **Link expirado orienta**: redefinição de senha/confirmação de e-mail
  com erro no link mostram "link expirado" com caminho, nunca sucesso
  falso nem "verificando…" eterno. Portal do parceiro tem Sair; card
  zerado não é link morto; data de formulário é data local (UTC-3).
- **Salvar não apaga o que não foi tocado**: abrir vínculos de região
  pré-marca o estado atual (`unidades_ids`); status "Pendente" de
  motorista não é opção de edição (não vira ativo em silêncio).
- Mensagens visíveis ao operador em pt-BR acentuado, inclusive validação
  e 404 da API (JSON pt-BR também no domínio da API).

## 18. Gerentes: acesso à operação e intervenção (2026-12-13)

- Definição de Jordão: gerentes têm acesso a toda a operação nas suas
  páginas, segundo permissões e escopo, e devem ter opções de **intervir**
  em todo o sistema — não só visualizar nem ver o mesmo card do operador.
- Gerente de Filial/Regional/Nacional tem paridade operacional com o
  Gerente de Frota no baseline (Frota, pendências/SLA, campanhas/dispatch,
  rede de parceiros, solicitações de embarcador), sem usuários/permissões/
  financeiro. Migration **105** faz o backfill preservando edição da
  empresa; escopo de unidade/região continua sendo o limite.
- Mesa de Frete: comercial/operador mantêm o fluxo de lançamento intacto.
  Quem pode aprovar lançamento (gerentes) vê abaixo o **Comando da
  operação**: cards de situação no escopo que filtram a fila e intervenções
  no local (ocorrência/comprovante pelo componente existente, cancelar
  frete com motivo auditado e notificado). Torre de Controle idem:
  "Intervir aqui" sem sair da página.
- Cancelar frete aceita motivo opcional (compatível com chamadores
  atuais), grava contexto de auditoria e notifica motorista/responsáveis
  excluindo o autor; cancelar de novo é idempotente. Decisão de lançamento
  (aprovar/rejeitar/cancelar) também notifica responsáveis e motorista.
- Pendente de decisão material: aprovação de frete em si (hoje frete nasce
  ativo; texto da Mesa promete aprovação), fechar bypass de cancelamento
  via DELETE/PATCH para comercial/operador, e priorizar/assumir/comentar
  frete (exige estado novo). Não improvisar sem decisão.

## 19. Latência de login /auth/me (2026-12-14)

- Medido em produção com usuário de teste: `POST /auth/login` ~1,0–1,4s e
  `GET /auth/me` ~3,2–4,5s. Causa: termos, permissões efetivas, governança
  do portal e trial consultados **em série**, com leituras duplicadas de
  `usuarios` (resolver e portal relendo o perfil que o getMe já tinha).
  Cada round-trip backend→Supabase custa centenas de ms; em série, somam.
- Correção: termos ∥ permissões no getMe (trial ∥ permissões, depois dos
  termos), ativos ∥ aceites, template ∥ overrides ∥ legado ∥ entitlements,
  empresa ∥ catálogo e plano ∥ overrides na governança; perfil já carregado
  é reaproveitado (`perfil_carregado`/`usuario_carregado`). Semântica
  preservada: termos fail-closed 503, trial/permissões não-fatais,
  default-deny e conferência de empresa intactos.
- Regra: caminho de login/autoridade não ganha consulta sequencial nova sem
  justificativa; independentes rodam em paralelo e perfil lido é reusado.

## 20. Direção visual B — sálvia e areia (2026-12-14)

- Padrão visual vigente do painel: sidebar verde-sálvia médio `#4e6253`,
  fundo areia `#e9e1cf`, cartões branco quente `#fffcf4`, relevo tátil
  ligado, Glass desligado (opcional), raio 8/6px, filete mostarda só no
  item ativo/card âncora. Detalhe e tokens em
  `docs/DESIGN_TOKENS_PLATAFORMA.md` (seção Direção B).
- Fonte única: `TEMA_PADRAO` em `painel_web/src/theme/interfaceTheme.ts` e
  `@theme`/utilitárias de `painel_web/src/index.css`. Não espalhar cor nova
  em página; usar tokens/componentes compartilhados (`ResumoCard`,
  sidebar, cabeçalho, botões, campos, tabelas).
- Edição da Interface continua mandando: tema salvo do operador não é
  sobrescrito pelo padrão; alto-relevo e Glass são interruptores dela.

## 21. Lote 1 da fila de 2026-12-14 — busca, telefone, Relatórios, densidade, PUT empresas

Inventário antes × agora (nada de semântica de filtro mudou; cada página
continua filtrando pelos mesmos campos):

- **Busca**: antes, só Motoristas tinha o padrão completo (limpar, Escape,
  contagem, sem acento/caixa, deep-link `?busca=`); Empresas, Gerenciamento
  de Fretes, Usuários, Motoristas/Autônomos e Assinaturas tinham input
  próprio com `toLowerCase().includes` (acento quebrava a busca). Agora:
  `components/CampoBusca.tsx` + `utils/busca.ts` (`normalizarBusca`,
  `correspondeBusca`) adotados nas seis telas; documento (CNPJ/CPF) e
  telefone comparam por dígitos (3+). Deep-link continua onde já existia
  (Motoristas `?busca=`, vindo de Usuários). Gerenciamento: com motorista
  selecionado a busca segue ignorada como antes (contagem oculta nesse caso).
- **Telefone**: antes, `maskPhone` cortava em 11 dígitos (colar com DDI
  virava DDD 55), suporte/aparência do login sem máscara e placeholders
  divergentes. Agora: `utils/telefone.ts` é a fonte única (`formatPhone`,
  `numeroWhatsapp`, `exibirTelefone`, `PLACEHOLDER_TELEFONE`
  `(00) 0 0000-0000`); `maskPhone` reexporta `formatPhone`. Todo campo de
  telefone é `type=tel` com o placeholder único; colar `+55 ...` ou
  `0 ...` é tratado. **Formato salvo não mudou**: WhatsApp de suporte
  continua gravando dígitos com DDI (o app consome cru via
  `suporte_whatsapp`) — só a edição exibe máscara. Exibições (Motoristas,
  Usuários, rodapé do login, cabeçalho do PDF) formatadas; legado estranho
  aparece como está, nunca some. `contatoComercial` usa `numeroWhatsapp`
  (mascarado/nacional ganha DDI; inválido não gera wa.me quebrado).
- **Relatórios**: botão "Selecionar Vinculados (N)" virou "Selecionar
  viagens dos motoristas (N)" (N sempre foi nº de viagens; idem autônomos).
  Azul genérico saiu da tela e do PDF: classes `blue-*` → verde e
  `COR_CABECALHO_PDF = [23, 102, 58]` (acento `#17663a` da direção B).
  Âmbar/violeta/vermelho dos grupos autônomos/despesas permanecem.
- **Densidade**: listas de Motoristas, Motoristas/Autônomos e Usuários
  compactas (linha ~52–56px, ações com alvo ≥44px). Empresas fica para o
  lote da subpágina, como combinado.
- **PUT /painel-admin/empresas/:id**: fechado o truque plano×tipo — a
  elegibilidade usa o `tipo` **do banco**; `tipo` no corpo é ignorado.
  Nome/e-mail/telefone/status validados no servidor
  (`services/empresaAtualizacaoService.js`, erros pt-BR). `plano_id`
  vazio **não** limpa mais em silêncio: só remove com `remover_plano: true`
  explícito (o painel envia quando "Sem plano" é escolhido de propósito).
  Auditoria global ganha antes/depois; mudança de status/plano notifica
  quem tem `company.settings.manage` na conta, excluindo o autor.

## 22. Latência de login, lote 2 (2026-12-14)

- Rota pública (`/login`, planos, cadastro etc.) não espera a restauração
  de sessão: com token velho o formulário pinta de imediato, sem aguardar
  `/auth/me` + refresh + retry. R1A intacta: rota protegida continua
  exigindo `/auth/me` autoritativo.
- Rajada pós-login: não-críticos vão para idle (`utils/idle.ts` —
  capabilities do copiloto, primeira contagem do sino, primeira sync do
  relógio do cabeçalho); dedupe de `version.json` e `/auth/server-time`
  (focus + visibilitychange disparavam juntos); TTL de 5 min no cache GET
  de `/configuracoes*` e `/ai/capabilities` (mutação limpa tudo) e na
  config pública do login. Dados úteis (Dashboard, pendências, contexto
  operacional, contratação) continuam imediatos.
- Backend: update de atividade da sessão é fire-and-forget de verdade
  (idle/absoluto checados antes; update condicional atômico); trial não
  é consultado para papel sem autoridade (skip com tipo/empresa já lidos);
  timeout fail-fast de 3s (`AUTH_DB_TIMEOUT_MS`, clamp 1–10s) nas leituras
  de sessão, termos e usuário do getMe — mesmo desfecho fail-closed, antes.
  Fora deste lote: timeout em `signInWithPassword`/RPCs de rotação
  (mascararia senha errada / ambiguidade de escrita) e embed do trial.

## 23. Notificações: plataforma × empresa (2026-12-14)

- Regra de Jordão: super-admin recebe visão da **plataforma** (incidente/
  Saúde da Operação, escalonado, SLA estourando, ação do dono); operacional
  de cliente fica na empresa, agrupado e filtrável, sem lotar a caixa do
  dono. Cliente só vê a própria empresa. Nada é apagado: o operacional
  continua acessível por filtro (`?escopo=operacional|todos`).
- Classificação única em `backend/services/notificacaoEscopo.js`; toda
  notificação nova nasce com `metadata.categoria` carimbada na origem.
  Para escalar ao dono, o chamador marca `metadata.escalado`,
  `sla_estourado` ou `acao_super_admin` — sem sistema novo.
- Saúde da Operação e incidentes internos são exclusivos do super-admin:
  menu, rota, API e notificações nunca vazam para cliente.
- Detalhe, inventário antes × agora e checklist em
  `docs/NOTIFICACOES_ESCOPO.md`. Validação visual logada de Jordão pendente.

## 24. Fila aprovada em 2026-12-14 — Empresas, Torre, tickets/SLA

Decisões de Jordão (2026-12-14): implementar na fila e seguir em frente
pelas recomendações, sem pedir aprovação rotineira; gates de gasto,
exclusão destrutiva, segredos e cobrança real permanecem.

- **Empresas e Autônomos** vira porta de entrada: lista compacta clicável
  sem botões-ícone; cada empresa abre subpágina de operações e informações
  (métricas clicáveis, gráficos, pendências, abas Operação/Pessoas/
  Financeiro/Relatórios/Auditoria/Conta), com todas as ações agrupadas
  dentro, padronizadas e com rótulo de texto. Histórico de Fretes e Acerto
  de Motoristas saem da sidebar do super-admin e vivem na subpágina
  (rotas e perfis de empresa intactos).
- **Capacidade contratada** passa a ser o limite real de uso (antes o gate
  era fixo em 40 para todos os planos e "caminhões" não contava); rótulo
  deve dizer exatamente o que conta. **Tipo de conta** só troca por
  conversão guiada do super-admin, com pré-checagens, motivo, confirmação
  e auditoria — nunca select solto nem pela empresa sozinha.
- **Torre de Controle** nos dois lugares com escopos diferentes: sidebar
  (plataforma para o super-admin, empresa para o cliente) e filtrada dentro
  da subpágina da empresa. Alerta sério é enfático: severidade, confirmação
  de ciência, repetição por prazo e escalonamento empresa → super-admin em
  perigo ou sem resposta. Regras/limiares/possibilidades editáveis só pelo
  super-admin; cliente vê e age só no seu escopo.
- **Tickets/SLA**: página do analista estilo ServiceNow simplificada (fila
  por risco, SLA restante visível, assumir/transferir/escalar/pausar com
  motivo, nota interna × mensagem ao cliente, visões salvas, indicadores),
  perfil analista dedicado com liberdade operacional sem poderes de dono, e
  administração do super-admin para prazos de SLA, calendário, filas e
  escalonamento. Super-admin pode assumir qualquer ticket, registrado.
- **Lado cliente**: botão na sidebar, abertura em sobreposição por parte do
  sistema, anexos de imagem/documento validados e escopados, acompanhamento
  completo (quem assumiu, transferências, status, prazo), e-mail e
  notificação nos marcos para os dois lados. Solicitação de permissão e
  qualquer elevação exigem autorização do gestor, registrada. Analista vê
  identidade/empresa/perfil/contato/contexto do solicitante e abre WhatsApp
  ou Teams direto, sem adivinhar quem chamou.
- **Páginas de trabalho** (tickets e operacional da empresa) abrem normal e
  também em outra aba sem sidebar via Ctrl/Shift+clique (link real),
  preservando autenticação, permissões e deep-link.
- Prévia isolada antes de implantar página nova; correções seguras de
  escopo podem ir antes. Reaproveitar Central de Pendências, Saúde da
  Operação e notificações por permissão — não duplicar sistemas.

## 25. Estado documental e pendências reais (2026-12-14)

Separar sempre fato verificado, relatado e pendente. Merge, migration,
deploy e validação visual são estados distintos.

- **Verificado nesta data**: PR #623 latência de login, #624 direção B, #626 lote 1
  (busca/telefone/Relatórios/densidade/PUT empresas), #627 escopo de
  notificações e #629 lote 2 de latência mergeados; propagação conferida
  por `version.json` até `4df5e5f` (#627), reconferir após #629. Validação visual logada de Jordão da direção B e
  do escopo de notificações ainda pendente — UX não declarada validada.
- **Em andamento**: fila da seção 24 por macrofrentes, com relatório por
  marco; medição/validação visual do lote 2 de latência (#629).
- **Pendentes com dono/gate**: migration 105 aguarda login GitHub no
  Supabase (dono: Jordão, cartão seguro); migration 106 e correção
  PDFs/Relatórios/Auditoria depois da 105, já autorizada a repetir;
  contratação comercial/Asaas validar sem cobrança real (gate comercial);
  correções do Antigravity local bloqueadas por permissão headless, prompt
  reversível com Jordão para o Gemini interativo (fora do sistema, não
  bloqueia o Matopiba).
- Documento vivo desatualizado é defeito: ao fechar macrofrente, atualizar
  este arquivo, `docs/ESTRUTURA_SISTEMA_ATUALIZADA.md` e o documento do
  tema, removendo planejamento concluído sem apagar histórico útil.

## 26. Skills e padrões que governam cada frente

Nada fora do padrão: toda frente declara a skill/padrão que a governa e
confere consistência terminológica pt-BR antes de fechar.

| Frente | Skill/padrão governante |
|---|---|
| Interface, sidebar, dashboard, cards, Torre, tickets, subpágina | `matopiba_design` (direção B, anti-cara-de-IA) + `ui-ux-pro-max` (acessibilidade, toque, tokens) + `shadcn`/`magicui`/`lucide` adaptadas, subordinadas à primeira |
| Prévia antes de implantar página/visual novo | `interface_preview_approval` (prévia isolada, aprovação explícita, estado honesto) |
| Verificação de entrega, CI, produção, regressão | `software_completion_verification` (evidência substantiva, head exato, tela real, nada de falso positivo) |
| Auditoria, permissões, notificações | §§12–14 e 17–18 e 22 deste documento (trilha completa, responsável notificado sem spam, menu = rota = API) |
| Latência | `docs/LATENCIA_MACROFRENTE.md` + §19 (medir antes, paralelizar independente, sem consulta sequencial nova no login) |
| Documentação | §11 e §24 (documento vivo atualizado ao fechar macrofrente, fato × relatado × pendente) |

Terminologia pt-BR consistente: "ticket" e "chamado" são o mesmo objeto
(usar "chamado" na tela do cliente e "ticket" só onde já consagrado);
"vinculados" é reservado a autônomos ligados a empresas, nunca sinônimo de
motoristas da empresa; "capacidade contratada" nomeia exatamente o que
conta; textos visíveis revisados em acentuação/ortografia (§6).

## 27. Cache preso no navegador do usuário (incidente 2026-12-14)

Fato verificado: produção propagou (`version.json` = main, CSS com as
cores da direção B, `cache-control: max-age=600` do GitHub Pages, que não
aceita headers próprios) e a página anônima abria a versão nova; o
navegador normal de Jordão seguia na antiga atrás de Ctrl+Shift+R e
`?__v=`. Causas na fonte, corrigidas sem pedir limpeza manual de dados:

- **Tema salvo pré-direção-B (v<=4)** mascarava o padrão novo: migração
  única para a v5 na carga, preservando preferências de comportamento
  (largura/submenus/fonte) e guardando backup local reversível
  (`matopibaLogTema` v5; splash ignora tema pré-v5). Personalização
  feita depois da migração é respeitada.
- **Trava permanente do `versionCheck`** em `sessionStorage` sobrevivia
  ao Ctrl+Shift+R na mesma aba: agora são tentativas limitadas (3) e
  espaçadas (30s), trava zerada quando o build atual é confirmado e
  `version.json` buscado com cache-bust + `no-store`.
- **Service worker/Cache Storage legados** da origem (o painel não
  registra SW): removidos na inicialização com uma recarga guardada,
  sem tocar `localStorage`/dados do usuário.
- **Watchdog de boot**: boot com sucesso zera as tentativas, para o
  próximo deploy voltar a ter recuperação automática.

Regra: nenhuma trava anti-loop pode ser permanente na sessão; toda
migração de dado local é única, com backup e sem apagar dado do usuário.
- Título de card salvo no layout da conta com erro conhecido ("FRTES") é
  corrigido na carga do Dashboard, sem apagar o layout do usuário.

## 28. Dashboard do super admin sem operação de cliente (2026-12-14)

Jordão marcou com X o bloco "Motoristas em Frete" do Dashboard do
super admin (filtros Todas as empresas/Autônomos e vinculados/Todos os
status, tabela MOTORISTA (EM CURSO/PENDENTE), "Ver no Painel Admin" e
"Abrir Histórico de Fretes"): é operação de cliente lotando a visão da
plataforma, mesma regra das notificações (§23). O bloco inteiro some
para super admin; cliente mantém cabeçalho, tabela e "Gerenciar Frete"
sem mudança. Motoristas em viagem seguem acessíveis ao super admin na
Torre de Controle, em Motoristas/Autônomos e, com o lote 3, na
subpágina de cada empresa; Histórico de Fretes segue na sidebar até o
lote 3 transferi-lo. As métricas do painel editável (contagem de
motoristas em viagem/empresas em frete) continuam alimentadas.

## 29. PDFs, Relatórios e Auditoria de Operadores (2026-12-14)

- **Identidade do gerador em todo PDF**: usuário de empresa gera com
  logo/dados da PRÓPRIA empresa; sem logo, fallback textual da empresa —
  nunca a logo global do Matopiba. Identidade da plataforma só quando o
  super-admin gera. Todo PDF carimba "Gerado em" e "Gerado por"
  (`relatorioBranding.ts`, fonte única; Sidebar hidrata logo+dados da
  empresa). Logo inválida/lenta tem timeout e não trava a geração.
- **Relatórios**: período é fonte única tela/PDF
  (`periodoRelatorio.ts`) com validação em pt-BR; Mensal/Anual imprimem
  o período real. Botão de frete gera AQUELE frete; PDF travado durante
  carregamento/erro/duplo clique. Erro ao listar motoristas é visível
  (Financeiro ganhou `drivers.view` de leitura na migration 106).
- **Auditoria de Operadores**: tela em Relatórios com permissão própria
  `audit.view` (Administrador/Gestor/gerentes; gerente só módulos
  operacionais), paginação com total real, filtro de resultado, `ate`
  inclusivo, PDF padronizado numerado e CSV com BOM/aviso de
  truncamento. Super-admin tem Relatórios e Auditoria no menu e escolhe
  a empresa na tela.
- **Migrations**: 105 (paridade gerentes) antes da 106 (`audit.view` +
  `drivers.view` do Financeiro); ambas aditivas/idempotentes com
  backfill preservando edição da empresa. Aplicar 105 depois da 106
  exige reaplicar a 106.

## 30. Lotes 3+4 — sidebar do super-admin e subpágina da empresa (2026-12-14)

- **Lote 3**: Histórico de Fretes e Acerto de Motoristas saíram do menu
  do super-admin (são conferência por empresa); menu do cliente intacto
  e rotas vivas. Da subpágina, as duas telas — e Torre/Auditoria — abrem
  com `?empresa=<id>` e o seletor de conta TRAVADO, com voltar à
  subpágina. `?empresa=` só vale para super-admin: para o cliente a
  empresa é a do token e o parâmetro é ignorado (`utils/empresaDeepLink.ts`).
- **Lote 4 — lista**: Empresas e Autônomos virou lista compacta clicável,
  sem botões-ícone; clicar abre `/painel-administrativo/empresas/:id`.
  Nova Conta e o sucesso de criação seguem na lista.
- **Subpágina**: métricas clicáveis (viagens/críticos/motoristas/
  pendências), gráfico de prioridades da Torre clicável (abre a Torre
  filtrada por nível), pendências derivadas clicáveis e abas
  Operação/Pessoas/Financeiro/Relatórios/Auditoria/Conta por deep-link
  `?aba=`. Torre embutida já filtrada pela empresa, sem seletor.
  Todas as ações da antiga lista vivem aqui, agrupadas por risco com
  rótulo de texto (rotina/sensíveis/zona de risco), formulários no
  padrão direção B; reset de senha virou formulário (antes `prompt`).
- **Modo de trabalho**: "Assumir trabalho em outra aba" é link real
  (`?modo=trabalho&empresa=`, `target=_blank`); o clique registra na
  auditoria global e notifica quem tem `company.settings.manage` na
  conta, excluindo o autor, com dedupe de 1 minuto contra duplo clique
  (`POST /painel-admin/empresas/:id/modo-trabalho`, só super-admin).
  Na aba nova some só a sidebar (faixa com empresa, voltar e sair);
  sessão, permissões e guardas de rota são as mesmas — nada é concedido.
  Para o cliente, `?modo=trabalho` é ignorado.
- **Backend**: `GET /painel-admin/empresas/:id` (inclui arquivada, para
  a subpágina restaurar) e o POST de modo de trabalho acima; UUID
  malformado = 400 pt-BR nos dois. Sem migration nova.

## 31. Lote 5 — capacidade contratada e conversão de tipo (2026-12-14)

- **Gate real pela quantidade contratada**: `planoLimiteService` limita
  motoristas utilizáveis (pendente/aprovado) pela
  `empresas.quantidade_contratada`; sem ela, capacidade inclusa →
  `limite_motoristas`, sempre com a fonte declarada
  (`capacidadeContratadaService.resolverLimiteEfetivo`). O que conta é
  **motorista**; caminhão/veículo não entra — rótulos corrigidos para
  "Capacidade contratada (motoristas)" (antes "motoristas/caminhões").
- **Uso real × contratado** no preview (`valor-efetivo`) e na subpágina:
  uso, vagas livres e excedente. **Contratar abaixo do uso** só com
  confirmação explícita + motivo; ninguém é removido, novos motoristas
  ficam bloqueados até o uso caber. **Troca de plano revalida**
  contratado × uso × acomodação do plano novo (PUT empresas).
- **Sem queda silenciosa para preço base**: contratado acima da capacidade
  inclusa sem preço de extra bloqueia contratar/trocar e faz a recorrência
  pular (`capacidade_sem_preco_extra`), em vez de cobrar só a base.
  **Teto** = `limite_negociacao` do plano (NULL = 40), não mais fixo.
- **Conversão guiada de tipo** (autônomo ⇄ transportadora) só super-admin:
  pré-checagens (`GET .../conversao-tipo/pre-checagens`), motivo,
  confirmação digitada com o nome da empresa, vigência (imediata ou
  agendada), auditoria global e notificação à conta excluindo o autor.
  **Nenhuma cobrança real** na conversão. Migration **107** (aditiva,
  após 105→106) guarda conversão pendente; job one-shot
  `aplicarConversoesTipo` efetiva na vigência (idempotente, CAS).
- **Job de vigência**: `aplicarConversoesTipo` é one-shot no padrão
  cron externo Railway (como `expirarTrials`); registrar o cron no
  Railway segue pendente (conversão agendada só efetiva com ele ou
  execução manual). Migration 107 **não aplicada** — ordem 105→106→107
  no login Supabase do Jordão.

## 32. Lote 6 — Torre de Controle, lotes 0–3 do desenho (2026-12-14)

- **Lote 0 (trava Saúde)**: já estava em produção (rota/API/sidebar/
  notificação só super-admin); conferido com teste de vazamento.
- **Lote 1 (precisão/ao vivo)**: modo **Agora** padrão (abertos sem recorte
  de mês + finalizados com pendência; período é filtro secundário),
  polling de 60s + selo "atualizado às / dados até", **todos os alertas**
  por viagem com severidade **S1–S4** e idade (um nível só mascarava
  simultaneidade), status desconhecido = atenção de qualidade de dado,
  sem comprovante/comprovação pendente escalam com a idade, localização
  com confiança (idade + precisão + relógio futuro sem confiança),
  total real no servidor + aviso de limite + paginação, super-admin com
  **todas as empresas** e ranking de risco (cliente nunca).
- **Lote 2 (subpágina)**: Torre embutida filtrada já entregue no Lote 4,
  agora com os mesmos alertas/ciência (componente único).
- **Lote 3 (motor de alertas)**: migration **108** (após 105→106→107;
  não aplicada sem login Supabase) com regras/estados/eventos e
  severidade/ciência em notificações ("marcar todas como lidas" não dá
  ciência). Ciência/assumir/adiar (S1 não adia) com auditoria, banner
  enfático S1/S2, escalonamento empresa → super-admin só em
  perigo/estouro (S2 em resumo), anti-spam por janela, horário
  silencioso 22h–6h p/ S3/S4, job one-shot `torreAlertas` com claim CAS,
  e-mail S1 fail-closed. **Regras só super-admin**, com simulação e
  antes/depois auditado; padrões nascem prontos.
- **Pendências registradas**: migration **108 não aplicada** (ordem
  105→106→107→108 no login Supabase do Jordão) e cron Railway de 5 min
  do job `torreAlertas` **pendente de registrar** — sem eles, ciência/
  regras respondem 503 honesto e o escalonamento automático não roda;
  a Torre de leitura (Agora/todas as empresas) funciona sem a 108.

## 33. Lote 7 — Tickets/SLA e modo trabalho (2026-12-14)

- **Cliente**: "Meus chamados" + "Abrir chamado" na sidebar de qualquer
  perfil (grupo Suporte; super-admin vê "Fila de tickets"); abertura com
  parte do sistema/categoria/urgência, contexto capturado
  (tela/empresa/solicitante) e anexos validados (imagem/PDF/Word/Excel/
  TXT, 10 MB, máx. 5, bucket privado `support-tickets`, download por URL
  assinada com escopo conferido). Segredo óbvio é bloqueado — chamado
  nunca pede senha/chave. Cliente acompanha os próprios chamados
  (gestor/admin da empresa, os da empresa), com status, SLA, linha do
  tempo (mensagem × nota interna separadas; interna nunca chega ao
  cliente), responsáveis, transferências e e-mails registrados.
- **Elevação de permissão** exige autorização do gestor por e-mail
  (link `FRONTEND_URL/tickets/:id?autorizar=1&token=…&decisao=…`, token
  hasheado, expira em 7 dias, decisão só com confirmação na tela) +
  notificação interna; ninguém autoriza a própria elevação e o analista
  não aprova sozinho. Decisão registrada na linha do tempo; sem
  autorização, nada muda. Autorizar não aplica a permissão sozinho: a
  equipe de suporte aplica e confirma no chamado.
- **Analista** (`analista_suporte`, permissões granulares
  `tickets.view_all/assign/pause_sla`, `support.impersonate_audited`):
  fila por risco com relógio SLA, assumir/transferir/escalar/pausar/
  retomar/resolver/reabrir com motivo/resolução registrados, nota
  interna × mensagem ao cliente, contexto completo do solicitante
  (empresa/plano/contato) e WhatsApp/Teams diretos. Sem poderes de
  dono: sem exclusão, cobrança, segredos, regra de SLA ou
  `permissions.manage`; não assume ticket de outro por cima — escala.
  Gestor da empresa não recebe a fila.
- **Super-admin**: definições de SLA (valem para tickets novos; aberto
  mantém a regra de nascimento), fila completa e **assume qualquer
  ticket** com motivo obrigatório, transferência registrada, SLA/
  histórico/anexos preservados e notificação a solicitante, analista
  anterior e empresa (autor excluído). E-mail às duas partes nos
  marcos (abertura confirma ao solicitante), com log; fail-closed pelo
  gate existente (`EMAIL_ENVIO_HABILITADO` + Resend), sem custo novo.
  Notificação de ticket é escopo **plataforma** (§23): suporte é da
  plataforma, não operacional da empresa — aparece na caixa do
  super-admin/analista e continua visível ao cliente no escopo dele.
- **Modo trabalho**: Tickets e operacional da empresa são links reais;
  clique normal entra com sidebar, Ctrl/Shift+clique, clique do meio e
  link ↗ abrem outra aba só com a página, sem sidebar, mesma sessão/
  permissões/deep-link (`/tickets/:id?modo=trabalho`).
- **Pendências registradas**: migration **109 não aplicada** (ordem
  105→106→107→108→109 no login Supabase do Jordão) — sem ela, `/tickets`
  responde 503 honesto e o restante do sistema não é afetado; empresas
  novas precisam do seed do analista (a RPC de baseline da 106 não foi
  recriada); e-mail real depende do gate acima; visual logado
  (cliente/analista/super, outra aba, largura intermediária) pendente.

## 34. Relatórios/Auditoria por empresa e Histórico de volta (2026-12-14)

Decisão de Jordão em 2026-12-14 18:17–18:23, que **revoga em parte o
§30 (Lote 3)** — não reverter sem decisão dele:

- **Histórico de Fretes VOLTA à sidebar do super-admin**, abaixo de
  Auditoria de Operadores (controle total buscando por empresa), e
  **continua na subpágina da empresa**, travado (`?empresa=`).
  **Acerto de Motoristas segue fora da sidebar do super-admin** (só na
  subpágina, travado). Menu do cliente intacto nos dois casos.
- **Centro de Relatórios (super-admin)**: seletor de **empresa com
  "Todas as empresas"** antes do motorista; o motorista é filtrado pela
  empresa escolhida e dados/PDF respeitam o mesmo escopo (o PDF declara
  `EMPRESA: …`). Vindo da subpágina, nasce travado naquela empresa.
  **Cliente não vê seletor** e só enxerga a própria empresa (token;
  `?empresa=` ignorado) — nenhum vazamento de outra conta.
- **Auditoria de Operadores, mesmo escopo**: super-admin escolhe
  empresa ou **Todas as empresas** (`empresa_id=todas`, aceito só de
  super-admin no backend; cliente com esse parâmetro continua preso à
  empresa do token), com coluna Empresa na tela/PDF/CSV quando é todas.
  Da subpágina, travada como antes.
- **Backend da visão "todas"**: `GET /fretes` do super-admin sem
  `empresa_id` e sem seleção de unidade é visão global da plataforma
  (mesmo padrão dos lançamentos); antes caía na empresa da conta do
  super-admin e Relatórios/Histórico em "todas" vinham recortados,
  embora motoristas/lançamentos já viessem de todas. Com `empresa_id`,
  recorte exato daquela empresa.
- **Histórico com período por data**: filtro **início/fim** validado
  (início ≤ fim; inválido mostra erro em pt-BR, limpa a lista e não gera
  PDF com dado velho), valendo para super-admin (empresa/todas) e
  cliente. Mês/ano continuam como atalho que preenche o intervalo do
  mês inteiro — o comportamento validado não muda; o rótulo do período
  na tela e nos PDFs é o intervalo real quando não é o mês inteiro.

## 35. Títulos da sidebar em negrito e botões no verde da seleção (2026-12-14)

Pedidos de Jordão em 2026-12-14 18:13 e 18:27 (PR #642 + complemento):

- **Títulos de seção da sidebar** (VISÃO, EMPRESAS & OPERAÇÃO…) não se
  confundem mais com itens: seletor **"Títulos de seção em negrito"** na
  Edição da Interface, no mesmo bloco dos demais ajustes da sidebar
  ("Submenus, fonte e efeitos da sidebar"), **padrão ligado** (título
  800 × item `font-medium`), persistido **por dispositivo** como os
  demais interruptores (`sidebarTituloNegrito` no tema; tema salvo
  antigo sem o campo nasce ligado).
- **Botões de função padronizados no verde da seleção da sidebar**
  (`#17453a`, hover `#435647`, texto branco — contraste 10,8:1 e
  7,9:1) por **regra única** em `painel_web/src/index.css` sobre
  `var(--tema-sidebar-ativo)`, cobrindo verde/emerald/azul e o
  cinza-escuro 800/900 de função (abas, fechar, validar, pendências)
  auditado na plataforma. O token `botao` do tema padrão é o **mesmo**
  `#17453a` (sem dois verdes padrão). **Preservados** os estados
  semânticos: vermelho (perigo), âmbar/laranja (aviso) e selos claros
  não são recoloridos.
- Validação visual logada de Jordão continua pendente; bundle de
  produção conferido por `version.json` + CSS/JS publicados.

## 36. Integrações em Configurações e abas em duas linhas (2026-12-14)

Decisão de Jordão em 2026-12-14 18:50 — somente isso, não reverter sem
decisão dele:

- **Integrações saiu da sidebar do super-admin** e vive como aba dentro
  de **Configurações**, exclusiva do super-admin com o mesmo gate da rota
  `/integracoes` (rota e permissões intactas; cliente não vê a aba).
- **Abas de Configurações em duas linhas**: em uma linha só faltava
  espaço e cortava palavras. As abas quebram em duas linhas no desktop
  (cinco por linha) e o rótulo aparece inteiro, sem truncar.

## 37. Login: soluço de /auth/me e guarda de geração (2026-12-14)

Incidente relatado por Jordão às 20:15: login aceito, mas a tela mostrou
"Validação de sessão indisponível". Diagnóstico: API no ar e login de teste
OK; o `/auth/me` estava lento (1,9–3,0s medidos) e uma falha transitória
isolada (503/rede) na hidratação pós-login barrava a entrada sem repetir.
Correção em `AuthContext.tsx`, sem afrouxar o fail-closed R1A:

- **Retry transitório pós-login**: até 2 repetições (600ms/1500ms) só em
  falha transitória (sem resposta, 408, 429, 5xx ou refresh recuperável);
  401/403 definitivo não repete e continua barrando.
- **Guarda de geração na restauração** (fecha o PR #631): resposta antiga
  da revalidação só vale se o token não tiver sido trocado por um login
  rápido; não apaga token novo nem derruba usuário recém-logado.

## 38. Fila de tickets — evolução Kanban aprovada (2026-12-14)

Jordão aprovou a prévia da fila ("por mim já está aprovado", 20:13) com
três ajustes finais — não reverter sem decisão dele:

- **Balões por etapa** (Novos, Em atendimento, Aguardando
  cliente/gestor, Resolvidos) alternando com **lista compacta**; colunas
  sem espaço vazio esticado (`items-start`/`self-start`) e **título da
  seção na cor da seleção da sidebar** (`--tema-sidebar-ativo`).
- **Setores com cor/rótulo e filtro** (Financeiro, Operação/Fretes,
  Acesso/Permissões, Fiscal, App do Motorista); **balões numa fila só**
  (Novos, **SLA vencendo** até 2 h, **SLA vencido**, Sem responsável,
  Resolvidos) clicáveis filtrando, número abaixo do rótulo e **"Ver
  todos os tickets"** fora dos balões voltando à visão completa.
- **Chamado centralizado** abrindo no corpo (compacto p/ notebook 13"),
  capa limpa só com informação e três pontinhos; **e-mail só dentro do
  chamado**, página sobreposta com De (analista) e Para (cliente) já
  configurados, modelo/texto editável, anexar imagens/documentos e
  Enviar dentro dela (`POST /tickets/:id/email`, gate de e-mail
  fail-closed, resultado registrado; responder-para = e-mail do
  analista). Anexos também dentro do chamado (`POST /tickets/:id/anexos`).
- **Menu dos três pontinhos/botão direito** contido na tela, rolando com
  a bolinha do mouse, **submenus ao passar o mouse**: abrir em outra aba,
  abrir centralizado, agendamento, atribuir a mim/outro, transferir,
  escalar, prioridade, etapa, setor, pausar/retomar, registrar
  aprovação/reprovação e resolver. **Arrastar para outra seção** abre a
  solicitação de **observação do porquê** (obrigatória, registrada);
  aguardando abre a pausa e resolvidos abre a resolução.
- **Pausar aguardando** cliente/aprovação (com aprovador)/documentos/
  outro setor/terceiro/janela/outro, com detalhe e previsão — SLA
  pausado (inclusive aguardando gestor); **agendamento** sobreposto com
  tipo/responsável/data/hora/duração/lembrete. Setor, pausa e
  agendamento vivem em `contexto` (jsonb da 109), sem migration nova.
- **Permissões**: analista não assume ticket de outro nem transfere para
  si (backend 409), mas transfere para outro analista; super-admin
  assume qualquer um com motivo. **Solicitar permissão**: ticket ao
  suporte + e-mail automático ao gestor com Aprovar/Reprovar (link com
  token real hasheado no banco), aguardando gestor com SLA pausado;
  aprovado volta à fila para conceder, reprovado o suporte comunica.
- **Pendência honesta**: migration **109 continua não aplicada**
  (ordem 105→106→107→108→109 no login Supabase do Jordão) — código em
  produção não é fila em operação; sem ela, `/tickets` segue no aviso
  503 honesto. Validação visual logada (fila/chamado/menu/arrastar,
  notebook 13" e celular) pendente após a migration.

## 39. Card de login ~10% menor (2026-12-14, aprovado em prévia)

Jordão aprovou a prévia "Prévia Login Menor" (equivalente ao zoom de 90%
que ele testou no Chrome): card de login cerca de 10% menor em todos os
templates (`cardWidth` 342/378/324/360), padding 1.8rem, logo até 72px,
campos e botão Entrar com 44px (mínimo confortável de clique/toque).
Nada além das medidas mudou — layout, textos, cores e fluxo intactos.

## 40. Migrations 105–109 aplicadas e estado pós-aplicação (2026-12-14)

Migrations **105→106→107→108→109 aplicadas e verificadas** no Supabase
(relato de Jordão em 2026-12-14 à noite). As pendências de migration das
seções 25, 29, 31, 32, 33 e 38 estão encerradas; o que segue é o estado
conferido por API em produção com usuários de teste por perfil:

- **Tickets (109)**: `GET /tickets` responde 200 para Administrador e
  Gestor da Empresa da empresa de teste (fila vazia) — sem o 503 de
  provisionamento. E-mail real continua dependendo do gate de envio.
- **Torre (108) e Auditoria (106)**: Gestor responde 200 em
  `/torre/alertas`, `/relatorios/torre-controle` e
  `/relatorios/auditoria-operadores`. O Administrador da empresa de
  teste está **sem template** (`permission_template` nulo, permissões
  efetivas zeradas) e recebe 403 em Torre/Auditoria — decisão pendente
  sobre Administrador sem template, não falha das migrations.
- **Gerentes (105)**: Filial/Regional/Nacional com paridade efetiva em
  Frota, `pendencias.sla.manage`, `reports.operational.view`,
  `audit.view` e solicitações de embarcador. `campaign.*` e
  `partner_network.*` seguem falsos na empresa de teste (gate de plano
  ou edição preservada pelo backfill — não confirmado qual).
- **Demais perfis de teste** (Comercial, Operador, gerentes, Financeiro,
  Motorista) estão com `senha_temporaria` e a API responde 403 "Troca
  de senha obrigatória pendente" nas rotas — teste logado completo por
  perfil exige concluir a troca ou reemitir as senhas de teste.
- **Conversão de tipo (107)**: pré-checagens seguem só super-admin
  (403 para Administrador/Gestor, como desenhado); efetivação agendada
  depende do cron abaixo.
- **Crons Railway**: arquivos `backend/railway.cron.conversoes-tipo.toml`
  e `backend/railway.cron.torre-alertas.toml` no padrão dos crons
  existentes (one-shot, `restartPolicyType = never`), expressão
  `*/5 * * * *`. Registrar os dois serviços no Railway (root `backend`,
  variáveis por referência ao serviço principal) é o passo que falta
  para conversão agendada e escalonamento automático rodarem sozinhos.

## §41. Meu painel só super-admin e Analistas (2026-12-14)

- Decisão de Jordão: o painel editável "Meu painel" e a opção "Editar
  painel" do Dashboard não aparecem para cliente; somente super-admin e
  Analistas (`tickets.view_all`) veem e editam.
- Gate no Dashboard e no componente `DashboardEditavel`; API de layout
  (`GET/PUT/DELETE /dashboard/layout*`) exige `tickets.view_all`
  (super-admin passa pela autoridade de plataforma). Gestor/Administrador
  da empresa não editam mais o painel.

## §42. Central de Pendências centralizada e trava do Resolver (2026-12-14)

- Layout aprovado por Jordão: botão **Pendências** na barra superior
  (Layout, só quem tem `fleet.view`, oculto ao super-admin) e Central
  abrindo **no meio da tela**, igual aos tickets. Instâncias das páginas
  Dashboard/Frota removidas para não duplicar; cards do Dashboard abrem
  pelo evento `central-pendencias:abrir`.
- Avisos do topo (abertas, SLA vencido, vencem em até 7 dias,
  agendadas/adiadas) são **botões de filtro** alternáveis.
- **Trava do Resolver**: pendência real listada não some por clique. O
  botão explica que ainda há pendência e que a liberação ocorre no
  sistema/setor responsável conferindo no fluxo de origem (ex.: documento
  identificado e liberado pelo responsável); só então o Resolver é
  liberado e a pendência sai da Central. O caminho oferecido é "Abrir no
  fluxo de origem para conferir e liberar".
- Dashboard: "Meu painel" segue só super-admin/Analistas (§41); removido
  do layout padrão o segundo card duplicado "Motoristas em viagem"
  (contador), mantido o relógio.
- **Agendado para depois (não implantado)**: gerenciamento de pendências
  por setor/perfil com gestor responsável — roteamento automático para
  área/profissional (ex.: CNH → setor que recebe e perfil que libera),
  gestor atribuindo/transferindo, gerindo prazos de SLA exibidos aos
  usuários (hoje `pendencias.sla.manage` já está no baseline do Gestor,
  Administrador e gerentes; restringir/consolidar no gestor é parte
  desse desenho), subpágina/seletor de gerenciamento na Central e
  conexão usuários↔gestores. Sugestões registradas em
  `docs/PLANEJAMENTO_CENTRAL_PENDENCIAS.md`.

## §43. Suporte do cliente aprovado (2026-12-14)

- Prévia da página do usuário aprovada por Jordão ("ficou perfeito"),
  implantada com os apontamentos finais: **sem bloco Upgrade de plano**
  (foi confusão dele); abertura em dois modos — **chamado técnico /
  erro / dúvida não aciona o gestor** (sem seleção de gestor nem
  permissão desejada) × **solicitar permissão/elevação aciona o
  gestor** por e-mail com todos os detalhes, solicitante em cópia,
  SLA pausado aguardando e resposta do gestor registrada no chamado
  e avisada às partes.
- E-mails dos usuários já estão no sistema e são **reconhecidos
  automaticamente** na abertura (exibidos, sem digitar). Prioridade do
  chamado é urgência percebida, não upgrade.
- Cada e-mail fica **registrado dentro do chamado** com destinatário,
  cópias, assunto, corpo e status (migration 110 adiciona `corpo`/
  `copia` ao `support_ticket_email_log`); analista vai em cópia nos
  e-mails que envia pelo chamado. Entrega/leitura só são afirmadas
  com evidência do provedor — sem evidência, "ainda não confirmado".
- Envio é **automático no sistema** (gate existente); super-admin
  audita em "Configurações de e-mail" (`GET /tickets/email/configuracao`,
  só super-admin, sem segredos) e nos e-mails registrados de cada chamado.

## §44. Suporte do cliente enxuto (2026-12-15)

- Decisão de Jordão, somente isso: na conta do usuário/cliente não há
  setor "Suporte" nem dois menus — um único item **"Suporte Técnico"**
  na sidebar. Na página do cliente saem "Abrir em outra aba sem
  sidebar" e o botão redundante "Solicitar permissão" (fica dentro da
  abertura); "Novo ticket" vira **"Solicitar Suporte"**. Fila do
  analista/super-admin inalterada.

## §45. Fila de tickets sem botão redundante de outra aba (2026-12-15)

- Decisão de Jordão, somente isso: na Fila de tickets do super-admin
  sai o botão dentro da página "Abrir em outra aba sem sidebar",
  redundante com Ctrl/Shift+clique e com o botãozinho ao lado de
  "Fila de Tickets" na sidebar (ambos mantidos). Sai também o botão
  "Solicitar permissão" da fila (fica dentro da abertura do chamado).
  Os três botões restantes (Novo ticket, Definições SLA,
  Configurações de e-mail) ficam em uma linha só no notebook dele.

## §46. Correções da simulação de suporte (2026-12-15)

- Token de autorização do gestor nunca vai para cópia ao solicitante nem para
  o log do chamado (redação na escrita e na leitura de logs antigos);
  solicitante recebe cópia do pedido sem os links de decisão, com nome/e-mail
  lidos do cadastro (JWT pode vir sem eles).
- Chaves da fila (`tickets.view_all/assign/pause_sla`,
  `support.impersonate_audited`) são da plataforma: só super-admin concede
  via template, override ou atribuição de perfil; gestor da empresa não
  fabrica analista.
- Assumir/transferir chamado aguardando gestor só troca o dono: estado
  `aguardando_gestor` e SLA pausado ficam até a decisão pelo link;
  mover/escalar/resolver nesse estado é recusado.
- Chamado novo notifica a fila (super-admins e analistas), excluindo o autor.

## §47. SLA em dias (2026-12-15)

- Definições e exibições de SLA da fila de tickets são em **dias**
  (fração quando menor que um dia). O cálculo e o armazenamento internos
  seguem em minutos, sem migração e sem alterar tickets existentes.

## §48. Menu dos três pontinhos da Fila de tickets (2026-12-15)

- Regressão relatada por Jordão com prints: menu abria abaixo do ticket
  estourando o rodapé, barra de rolagem só em alguns, página sem rolar
  com o menu aberto e fechamento confuso. Causas: clamp de `y` só
  garantia 120px (menu tem ~600px), `body overflow hidden` incluía o
  menu e overlay fixo capturava a rolagem fora dele.
- Regra permanente: menu mede a altura real (`useLayoutEffect`) e vira
  para cima quando não cabe abaixo; nunca estoura a tela. Menu aberto
  **não trava a página**: rolar fora fecha o menu, rolar dentro rola o
  menu com a bolinha (`overflow-y-scroll` + `scrollbar-gutter: stable`,
  barra sempre presente). Fecha com clique fora, Escape, rolagem da
  página e redimensionamento; três pontinhos alterna abrir/fechar.
  Submenus seguem abrindo ao passar o mouse e fecham ao passar por
  item sem submenu.
## §49. Explicação S1–S4 nas Definições SLA (2026-12-15)

- Abaixo das Definições SLA fica uma explicação simples com tabelinha e
  exemplos: S1 crítico, S2 alto, S3 médio, S4 baixo; 1ª resposta é o
  primeiro retorno e resolução é o prazo para resolver, com os prazos
  atuais em dias.

## §50. Login com Enter (2026-12-15)

- A página de login abre com foco no campo de e-mail, então apertar
  Enter envia o formulário e loga, inclusive com credenciais salvas e
  preenchidas pelo Chrome. O envio lê os valores do formulário
  (FormData), pois o preenchimento automático pode não atualizar o
  estado do React.
## §51. 1ª resposta do SLA em minutos/horas (2026-12-15)

- Correção de Jordão ao §47: a linha de cima (1ª resposta) é prazo
  curto e se conta em minutos ou horas de forma legível (ex.: 15 min,
  2 h, 8 h), virando dias só a partir de um dia inteiro; a linha de
  baixo (resolução) continua em dias. Vale nas Definições SLA (campo
  com valor + unidade minutos/horas/dias) e na tabelinha S1–S4.
  Cálculo e armazenamento internos seguem em minutos, sem migração.

## §52. App: Suporte Técnico e barra inferior direção B (2026-12-15)

- O app do motorista replica o suporte do painel (§43/§44): destino
  **Suporte** na barra inferior flutuante (Início, Histórico, Novo central,
  Suporte, Mais), página Suporte Técnico com Meus chamados e botão
  **Solicitar Suporte**; chamado técnico sem gestor e solicitação de
  permissão com gestor/autorização por e-mail dentro da abertura, anexos
  até 5 × 10 MB, conversa, reabrir e SLA em dias. Avisos segue no sino do
  Início e no menu Mais, sem destino duplicado na barra.
- Badge da barra só para chamado `aguardando_cliente` (exige ação do
  usuário). Tokens do app atualizados para a direção B: sálvia
  `#4e6253`, areia `#e9e1cf`, cartão `#fffcf4`, ação `#175c3a`, campo
  `#f2ead8`, foco mostarda `#9a6206`.
- Validação por Flutter CI + emulador GitHub Actions; tela real no
  aparelho de Jordão segue pendente até ele abrir o app atualizado
  (Codemagic/loja), sem declarar validação visual sem evidência.

## §53. Auditoria do app pós-#668: preservação e menu Mais (2026-12-15)

- Inventário antes/depois do PR #668: nenhuma tela ou função do app foi
  removida. Lançamentos (Frete, Despesa, Abastecimento, Vale para
  vinculado), Histórico, Ofertas, Faturas do autônomo, Notificações,
  Perfil, Minha conta, tema e Sair já existiam e seguem; o #668 só
  trocou Avisos por Suporte na barra (Avisos no sino e no Mais), mudou
  o badge da barra para chamados aguardando o usuário e aplicou os
  tokens da direção B. A prévia simplificada não era o app real.
- Correção: menu "Mais" vira lista rolável agrupada (Lançamentos,
  Operação, Conta e aparência) — a coluna fixa estourava em tela
  pequena e escondia tema/Sair; Aparência explícita Claro/Escuro/
  Sistema sem fechar o menu; Sair com confirmação; badge de avisos
  não lidos de volta à barra, no "Mais"; tema escuro na família
  sálvia. Validação visual no aparelho segue pendente.

## §54. Motorista fora da plataforma (2026-12-15)

- Decisão de Jordão: a opção "Sou motorista — tenho código da empresa"
  não existe na página de login da plataforma, pois motorista não tem
  acesso a ela. Botão e prop removidos do `LoginVisual` (login real e
  prévia), rota web `/motorista-codigo` virou só redirecionamento ao
  login e a página web de ativação saiu do bundle.
- Auditoria: o `ProtectedRoute` já barrava não-admin na UI
  (`tipo` só é `admin`/`motorista`; todo interno é classe `admin`), mas
  a sessão web de motorista ainda era emitida. Agora `POST /auth/login`
  recusa `tipo='motorista'` vindo do painel (`client_type='web'`
  explícito — o painel passou a enviá-lo — ou Origin do painel, p/ bundle
  antigo em cache) com 403 orientando usar o aplicativo, antes de criar
  sessão/token.
- Entrada pelo app preservada: `client_type` android/ios e APK legado
  (sem `client_type` e sem Origin de navegador) seguem entrando, e os
  endpoints `/auth/motorista/codigo|reivindicar` continuam os mesmos
  para a ativação no app. Autônomo+admin entra no painel pela conta
  admin, como antes.
## §55. Login da plataforma revertido ao visual anterior (2026-12-15)

- A opção Clara (PR #671) foi implantada por engano de interpretação:
  Jordão tinha aprovado a prévia, não a implantação no login da
  plataforma. A pedido dele, o visual voltou exatamente ao anterior
  (card, templates, logomarca com X/Y/escala, imagem de fundo,
  posição/opacidade do card e rodapé — todos os comandos de
  Configurações → Aparência ligados de novo no mesmo `LoginVisual`
  do login real e da prévia).
- Preservado sem perda: bloqueio de motorista do §54 (sem botão
  "Sou motorista", rota web redirecionando, 403 no login do painel,
  app livre), Enter para logar e `client_type='web'`.

## §56. App backend: remuneração, modalidades e estimativa (2026-12-15)

- Decisões de Jordão implantadas no backend (lote da frente app, sem tocar
  no login da plataforma): tipo de remuneração exposto ao app
  (`tipo_remuneracao` no login, no `/auth/me` e nos fretes):
  `autonomo` (vê tudo, lança viagem), `vinculado_comissao` (salário +
  comissão: vê SÓ a comissão) e `vinculado_salario` (salário fechado: não
  vê comissão nem qualquer valor, sem acerto). O tipo é teto acima da
  visibility policy da empresa e vale na leitura, nas escritas
  (create/update/finalizar), no envelope, no relatório de fechamento e na
  estimativa — campos omitidos no backend, não só escondidos no app.
- Motorista vinculado NÃO lança viagem: `POST /fretes` por motorista de
  empresa não-autônoma retorna 403 `vinculado_nao_lanca_viagem` mesmo com
  override/`pode_criar_frete` legado (fail-closed sem confirmar autônomo).
  Empresa (interno/admin) lança para o vinculado; finalizar pelo motorista
  segue permitido conforme `freight.finish`.
- Frete com três opções + legado: `valor_fixo`, `por_km`
  (distância × `valor_km`), `por_tonelada` (toneladas × `valor_tonelada`) e
  `tonelada_km` mantido compatível. Cálculo canônico único em
  `backend/utils/calculoFrete.js` (`calcularValorFrete`/`estimarValorFrete`),
  usado em criação, edição, correção financeira e finalização; limites de
  sanidade `valor_km` ≤ R$ 100 e `valor_tonelada` ≤ R$ 1.000.
- Estimativa: `POST /fretes/estimativa` (não persiste; aceita
  `distancia_km` da rota) recortada pelo tipo de remuneração; interno pode
  estimar para um motorista com `motorista_id`.
- Migration `111_fretes_modalidades_por_km_por_tonelada.sql` (aditiva:
  colunas `valor_km`/`valor_tonelada`, constraint de modalidade e RPC de
  correção financeira com os campos novos) deve ser aplicada no Supabase
  ANTES do deploy; sem ela, modalidades novas falham na constraint e a
  correção financeira pode recusar por snapshot divergente (fail-closed,
  sem corrupção). Criação em modalidade antiga tolera a ausência das
  colunas novas (retry sem elas).

## §57. Monitoramento de autenticação na Saúde da Operação (2026-12-15)

- Pedido de Jordão: saber na hora quando alguém cadastra e não consegue
  validar a conta por e-mail, para contatar e liberar — e monitorar toda a
  parte de login/validações. Fica na **Saúde da Operação** (exclusiva do
  super-admin; cliente/gestor nunca vê evento de outra conta), seção
  "Acesso e validações", sem página nova e sem duplicar a Torre (que é da
  operação das empresas).
- Eventos (`auth_monitor_events`, migration 112 aditiva/idempotente):
  cadastro pendente de confirmação (autônomo e empresa), login barrado por
  e-mail não confirmado, falha de login, conta inativa, perfil incompleto,
  motorista no painel web, reenvio de confirmação, esqueceu-senha e código
  da empresa recusado. Agrupados por pessoa/tipo com ocorrências.
- Privacidade: sem senha/token/código; e-mail só mascarado + hash na tabela,
  IP só em hash; nome/e-mail/telefone de contato vêm de `usuarios` na
  leitura super-admin. Respostas ao cliente seguem genéricas
  (anti-enumeração) e registrar evento é fail-open (nunca atrasa login).
- Anti-spam: sino só para pendência acionável (dedupe diário por
  pessoa/tipo, ciência obrigatória) e falha de login ao cruzar 5 em 15 min
  (depois a cada 20). Tentativa isolada só registra.
- Ações na fila: reenviar link de confirmação (destino decidido no
  servidor), liberar conta manualmente com motivo obrigatório (confirma o
  e-mail no Auth, resolve o grupo, auditado), marcar contatado/resolvido.
  Liberação nunca é automática.
- Sem a migration 112 aplicada, a seção avisa indisponível e login/cadastro
  seguem normais (fail-open), sem declarar monitoramento ativo.

## §58. Tipos de conta, vale e cadastro só pelo app (2026-12-15)

- Três tipos de conta do motorista, derivados sem coluna nova
  (`backend/utils/tipoConta.js`, exposto como `tipo_conta` no login e no
  `/auth/me`): `vinculado` (empresa; entra no app por código da empresa),
  `autonomo` (autônomo puro) e `autonomo_admin` (autônomo com
  administrador: todas as opções do puro, com um funcionário/administrador
  atuando no painel web — ex.: a esposa cuida das finanças). O tipo muda
  sozinho ao adicionar/remover o administrador ativo da empresa autônoma.
- Vale: oculto para o autônomo puro no app (folha "Novo" e Início) e
  bloqueado no backend (`POST /vales` → 403
  `vale_autonomo_sem_administrador`, inclusive vindo do painel/super
  admin). Vale é possível para o vinculado e para o autônomo com
  administrador. Despesa/abastecimento seguem para todos.
- Cadastro de motorista só pelo app: as três opções (Motorista vinculado
  com código, Autônomo, Autônomo com administrador com bloco
  Administrador do painel) vivem no app; a plataforma web só cadastra
  empresa (`/auth/register-empresa`). O app assina o cadastro com
  `X-Client-Platform: app` e o backend recusa cliente web explícito em
  `POST /auth/register` (403 `cadastro_motorista_somente_app`); APK antigo
  sem assinatura continua aceito para não quebrar aparelho instalado.
- Login da plataforma não foi tocado nesta frente (revertido no PR #674;
  aprovação de prévia não é implantação e o escopo é literal).

## §59. Embed de planos com hint de FK — PGRST201 (2026-12-15)

- A migration 107 criou a segunda FK `empresas -> planos`
  (`tipo_pendente_plano_id`, constraint
  `empresas_tipo_pendente_plano_fkey`); com duas relações, todo embed
  PostgREST de `planos` a partir de `empresas` sem hint passou a falhar
  com **PGRST201** ("more than one relationship was found"), derrubando
  listagens como `GET /painel-admin/empresas`.
- Regra permanente: embed do plano vigente sempre com hint da FK original
  — `planos!empresas_plano_id_fkey(...)` — nos 17 pontos corrigidos
  (painel-admin, pagamentos, tickets, planoLimiteService,
  asaasSubscriptionService, faturaRecorrenteService,
  regularizacaoService, upgradeRequestService). A resposta mantém a
  chave `planos`, sem mudança para painel/app.
- Trava: `backend/tests/planosEmbedHint.test.js` varre o backend JS e
  falha se qualquer embed de `planos` voltar sem hint (SQL/DDL fora do
  escopo). Erro de listagem/detalhe de empresas no painel-admin agora é
  logado com `code`/`message` (antes era 500 silencioso).
- Login da plataforma não foi tocado nesta frente.

## §60. Estrutura de IA app + plataforma com gates (2026-12-15)

- Jordão autorizou implantar a estrutura de IA no app e na plataforma
  conforme o plano de voz via VPS/OpenClaw, **sem contratar provedor e
  sem gasto**: tudo nasce fechado e só abre com decisão dele de
  provedor, teto mensal e piloto.
- Backend: `services/ai/estruturaConfig.js` concentra os gates por env
  (`AI_ENABLED` kill-switch, `AI_MONTHLY_BUDGET_USD` teto — zero/ausente
  fecha, `AI_VOICE_ENABLED`, `AI_VOICE_WS_URL`, `AI_PILOT_COMPANY_IDS`,
  quotas de chat/voz). `GET /ai/capabilities` expõe `estrutura`
  (chat/voz/motivo/quotas) sem vazar teto, URL ou allowlist;
  `POST /ai/chat` respeita o gate antes do orquestrador;
  `POST /ai/voice/session` exige consentimento e devolve o contrato de
  sessão sem token de provedor nem chamada externa;
  `POST /ai/voice/session/:id/end` é idempotente e não é barrado pelo
  kill-switch. Sessões de voz são em memória nesta etapa — persistir
  duração/custo/auditoria antes de abrir a voz para valer.
- Plataforma: o copiloto mostra o estado verdadeiro da estrutura
  (desligado/aguardando ativação, voz em preparação) e o motivo seguro
  do gate. App: tela "Assistente por voz" no Mais e em Ajuda e suporte,
  com consentimento, legenda grande e Sim/Não/Repetir/Encerrar; com o
  gate fechado não grava áudio, não pede microfone e oferece suporte
  humano. Transporte de áudio/WebRTC entra só na ativação do serviço.
- Regras permanentes: IA herda permissões/escopo de quem usa, nunca vê
  outra empresa nem valor redigido por regime; leitura livre, escrita
  só confirmada e auditada; financeiro/fiscal/exclusão fora da voz v1;
  login da plataforma não foi tocado nesta frente.

## 61. IA: entitlement das tools é fail-closed (2026-12-15)

- Lacuna corrigida antes da ativação: o contexto da IA (`buildCtx` em
  `backend/routes/ai.js`) não fornecia o verificador de entitlement e o
  registry tratava a ausência como aprovação — as tools de campanha
  (`operation.campaign.progress`, `operation.dispatch.status`, que exigem
  `operation_campaign`) rodavam só com `campaign.view`, sem a segunda
  barreira do plano contratado.
- Correção em três camadas: `computeEffectivePermissions` expõe os
  `entitlements` resolvidos; `buildCtx` fornece
  `hasEntitlement(codigo)` a partir deles; e o registry é fail-closed —
  verificador ausente ou quebrando nega com `entitlement_denied`, handler
  nem roda. Super admin continua passando (autoridade de plataforma).
- Testes: `aiToolRegistry.test.js` (ausente/quebrando/aprovado) e
  `aiRealToolsAuthz.test.js` (campanha com permissão sem entitlement).
- Minimização na Torre: a tool `operation.command_center.summary` não
  projeta `placa` nem `motorista_nome` para o modelo (política da versão
  inicial); top-N só com frete_id/nível/código/situação/motivo. A tela da
  Torre segue exibindo placa/nome normalmente — a remoção é só da
  resposta da tool de IA. Teste em `aiCommandCenterTool.test.js` trava
  os campos e os valores fora do envelope.

## 62. IA: controle real de custos, quotas persistentes e painel (2026-12-15)

- O teto `AI_MONTHLY_BUDGET_USD` deixou de ser só "maior que zero":
  migration `113_ai_custos_quotas.sql` cria o ledger
  `ai_usage_reservations` e a reserva atômica `ai_reservar_uso`
  (advisory lock transacional por mês e por empresa). Nenhuma chamada
  paga acontece sem reserva prévia do pior caso (entrada estimada com
  margem + teto de saída `max_tokens`); duas chamadas simultâneas não
  ultrapassam o teto mensal global. Ao final, o custo real do `usage`
  do provedor substitui a estimativa; sem usage, cobra a estimativa.
  Reserva expirada (crash) deixa de comprometer o teto. Finalização é
  idempotente (`ai_finalizar_uso`).
- Quotas persistentes no mesmo ledger (fim da contagem em memória):
  mensagens de chat/dia por empresa, sessões de voz/dia e minutos de
  voz/mês, sempre em America/Sao_Paulo. Sessão de voz reserva a duração
  máxima × preço/minuto e finaliza com minutos/custo reais.
- Fail-closed: controle indisponível (migration não aplicada/erro) ou
  preços de entrada/saída zerados com provedor pago fecham o gate antes
  de qualquer gasto. Sem provedor pago o custo é 0, mas as quotas
  continuam contadas.
- Painel super-admin em Saúde da Operação → "Controle de IA — custos e
  quotas": consumido/reservado/restante do mês, chamadas, mensagens e
  sessões de hoje, minutos de voz, tokens e consumo por empresa;
  edição de kill-switch, teto, voz/URL, piloto, quotas, preços e teto
  de saída (`GET/PUT /ai/admin/controle`, só super-admin, com auditoria
  em `ai_controle_auditoria`). A linha `ai_controle` é a fonte da
  verdade quando existe; env é fallback. RLS só super-admin nas três
  tabelas; RPCs revogadas de anon/authenticated.
- Ativação continua exigindo decisão do dono: aplicar a migration 113
  no Supabase, configurar preços do provedor escolhido, teto e piloto
  no painel. Nada foi contratado nem gasto nesta frente; login da
  plataforma não foi tocado.

## 63. Latência: rotas lentas e anti-ruído de lentidão (2026-12-15)

- Relato: `GET /fleet/pendencias` 4210 ms, `GET /operacional/contexto`
  3431 ms e `GET /admin/...` 3560 ms (limiar 3000 ms), 88 notificações
  não lidas. Medição autenticada (conta de teste) mostrou até respostas
  403 em 2–3 s: o custo era a cadeia de round-trips sequenciais ao
  Supabase relendo as mesmas linhas (`usuarios` até 5×, governança 2×)
  mais payload interno descartado — não N+1 nem índice faltando.
- Correções sem mudar escopo/permissões/resposta: sessão+usuário em
  paralelo na validação SEC-1 com perfil reusado por tenant/permissões/
  escopo (`_empresa_autoritativa`); governança operacional resolvida uma
  vez por requisição; Central de Pendências com fonte enxuta própria
  (`fleet.getPendenciasSource`, sem pneus/fretes/odômetros nem `select *`)
  e SLA/estados em paralelo; contexto com unidades+grupos em paralelo;
  selects de `/admin/motoristas|em-viagem|usuarios` estreitados à
  whitelist de PII e templates/overrides/Auth em paralelo.
- Anti-ruído honesto (limiar continua 3000 ms): lentidão isolada fica
  registrada/agrupada na Saúde da Operação, mas o sino só toca quando
  repete 3× em 1h na mesma rota; cooldown rolante de 6h por super-admin
  (sem duplicar na fronteira do bucket); fingerprint de lentidão ignora
  status (200/403 lentos são o mesmo problema). Incidente real nunca é
  escondido — só a notificação espera repetição. Sino agrupa
  observabilidade por fingerprint (as 88 antigas viram 1 grupo por rota,
  “N ocorrências agrupadas”) e marcar o representante marca o grupo.
- Testes: `backend/tests/latenciaRotas20261215.test.js` (equivalência da
  fonte enxuta, escopo restrito, reuso de governança, fingerprint/
  agrupamento, sino só na repetição, cooldown rolante). PR #684, CI
  verde no head exato `a97fb6f`, merge `9d24c57` propagado; medianas
  autenticadas depois em `docs/LATENCIA_MACROFRENTE.md`.

## 64. CI da main 5abd064: flake de teste, não regressão do #686 (2026-12-15)

- Árvore do merge `5abd064` idêntica à do head `423df93` do PR #686
  (`326d7707`), cujos 3 checks passaram minutos antes. Na main,
  Frontend CI falhou em `freightCreationRequest.test.ts`: a asserção
  `serialized.not.toContain('999')` colidiu com o timestamp legítimo
  `1797345799519`. Correção estrutural: validar chaves exatas do ledger
  e hashes hex de 64, sem procurar substring numérica no JSON inteiro.
- SEC-1 da mesma main falhou sem anotação de causa (log exige admin);
  com árvore idêntica e head verde, tratar como flake só após run verde
  posterior na main — nunca declarar saudável sem essa evidência.

## 65. Select estreito não pode pedir coluna inexistente (2026-12-15)

- Regressão do PR #684: `MOTORISTA_COLUNAS` e o select de `getUsuarios`
  foram montados a partir da whitelist de projeção PII, que tolera campo
  ausente, e pediam `telefone`/`created_at`/`updated_at` de `motoristas`
  e `created_at`/`updated_at` de `usuarios` — colunas que não existem
  (telefone mora em `usuarios`). O PostgREST recusava a consulta inteira:
  `/admin/motoristas`, `/admin/motoristas/em-viagem`,
  `/admin/motoristas/pendentes` e `/admin/usuarios` em 500 para perfil
  autorizado, com retries virando travamento percebido. A medição de
  latência com conta 403 não exercitava a query — medir rota sempre no
  caminho autorizado real.
- Correção: selects só com colunas reais e whitelist `piiProjecao` sem os
  campos fantasmas; resposta projetada idêntica (telefone segue vindo do
  embed `usuarios`). Teste `backend/tests/adminSelectColunas.test.js`
  exercita as quatro listagens como super-admin com mock que valida cada
  coluna contra o schema conhecido e devolve erro tipo PostgREST (42703)
  para coluna inexistente.


## 66. Cache de autoridade com TTL curto (2026-12-15)

- Decisão do dono após a correção dos 500: ler as regiões e implantar o
  cache. Supabase em `sa-east-1` (baseline forense v9); região do serviço
  Railway não confirmada por esta via (edge `sjc1` é PoP, não a região do
  serviço) — não mover região sem essa leitura no painel e nova decisão.
- `backend/services/permissions/authorityCache.js`: TTL padrão 30 s (teto
  60 s, `AUTHORITY_CACHE_TTL_MS=0` desliga), só sucesso entra, erro nunca
  é cacheado, sem stale (vencido recarrega e falha fechado), valores
  clonados, tamanho limitado e geração anti-ressurreição pós-invalidação.
- O que é cacheado, só na fiação de produção: validação de sessão SEC-1
  (hit confere expiração absoluta/idle a cada requisição; revogação neste
  processo invalida na hora), autoridade do token legado, termos
  obrigatórios, permissões efetivas+entitlements (`ensureEffective` e
  `/auth/me`) e dados de escopo operacional (a resolução da seleção pedida
  roda a cada requisição sobre os dados).
- Invalidação: toda escrita HTTP bem-sucedida derruba o cache inteiro
  (middleware em `server.js`). Escrita fora do processo (outra instância,
  cron, SQL direto) é limitada pelo TTL — compromisso explícito da
  decisão; revogação/permissão pode demorar até o TTL nesses caminhos.
- Testes: `backend/tests/authorityCache.test.js` (hit, erro não cacheado,
  TTL, geração, anti-envenenamento, middleware, sessão, efetivo, termos).

## 67. Triângulo seguro nos submenus de tickets (2026-12-15)

- Pedido de Jordão com print: submenu do menu de três pontinhos sumia ao
  menor desvio diagonal do ponteiro e o rodapé tinha texto de orientação
  desnecessário. Regra: submenu usa triângulo seguro (menu-aim) — ao
  atravessar item vizinho em direção ao submenu, a troca espera 350 ms;
  entrar no submenu cancela a troca, parar no vizinho troca depois do
  respiro e passar o mouse numa opção do submenu nunca o fecha. Vale
  para submenu abrindo à direita ou à esquerda. Sem texto de orientação
  no rodapé do menu: as opções são autoexplicativas.

## 68. Meta <2s: lançamentos em paralelo (2026-12-15)

- Meta do dono: respostas/telas principais abaixo de 2 s. Medição em
  produção (conta Gestor de teste, a partir da VM do agente — RTT maior que
  o do navegador do dono): frio/quente quase tudo <2 s após o cache §66;
  exceções/picos em abastecimentos/despesas/vales (medianas ~1,2–1,8 s,
  picos >2 s mesmo vazios) e frio de `/fleet/overview` (~2,4 s).
- Causa nos lançamentos: escopo operacional e consulta de ids dos
  motoristas da empresa em série antes da listagem. Correção: os dois em
  `Promise.all` nos três controllers (precedência de erro preservada: 403
  de escopo antes de erro de ids) e mapa de unidades (fretes/motoristas)
  em paralelo em `lancamentoEscopo.js` (§68). Sem mudar semântica, escopo ou
  resposta. Teste em `backend/tests/lancamentoEscopo.test.js`.
- Causa restante: controllers injetam o client padrão e `usarCache`
  exigia ausência de client, desligando o cache de escopo §66 justamente
  nos lançamentos/dashboard. Correção: cache vale quando o client é o
  padrão; mock injetado continua fora.

## 69. Dashboard/Meu painel: loop de render do editor e cards ligados (2026-12-15)

- Relato do dono: Dashboard do super-admin "trava desde clicar Editar até
  qualquer ação" e dúvida se os cards estão ligados às rotas.
- **Causa do travamento**: `DashboardEditavel` buscava `/fleet/pendencias`
  num `useEffect` dependente de `can` (identidade nova a cada render em
  `usePermissions`) e gravava `setPend` com objeto novo a cada resposta —
  efeito refeito a cada render. Com o cache de GET de 15s a promessa
  resolve na hora: loop apertado de render da grade inteira saturando a
  thread principal. Sem cache (erro — ex.: super-admin sem empresa recebe
  403 em `/fleet/pendencias`) vira rajada contínua de HTTP. Correção:
  `can`/`canAny` estáveis (`useCallback`), efeito dependente do booleano
  `fleet.view`, igualdade antes de `setPend`/`setResumo`, erro de
  pendências visível (antes zeros silenciosos). Regressão coberta com
  `can` instável de propósito no teste.
- **Matriz card → origem → clique**: pendências abertas/SLA vencido/
  vencem em até 7 dias (sem contar já vencidas)/agendadas ou adiadas vêm
  de `GET /fleet/pendencias` (empresa do usuário; super-admin sem empresa
  não tem pendências de frota — zeros com aviso) e abrem a Central no
  período (analista) ou a Torre de Controle (super-admin; a Central é
  oculta a ele, §42 — antes o clique disparava evento sem ouvinte).
  Motoristas em viagem/bloqueados e empresas em frete vêm de
  `GET /admin/motoristas/em-viagem` (plataforma para super-admin, empresa
  para os demais) e navegam para Motoristas/Empresas do painel
  administrativo (super-admin) ou Viagens/Motoristas (analista, gates de
  rota valem). Relógio não navega. Cards repetidos no print do dono são
  do layout salvo dele, não do padrão.
- **Payload**: o Dashboard não baixa mais `GET /admin/motoristas` (lista
  completa; plataforma inteira para o super-admin) só para enriquecer
  foto/empresa/tipo — `em-viagem` já devolve esses campos na projeção PII.
  Notificação nova também atualiza os cards de pendências (`refreshKey`
  era estado morto).
- **Layout**: pessoal segue a conta também para super-admin/analista sem
  empresa (migration 114: `empresa_id` NULL no escopo pessoal, índice
  único próprio, RLS do dono); antes vivia só no localStorage do aparelho.
  Modelo da empresa continua exigindo empresa e `tickets.view_all` (§41);
  sem empresa o editor nem oferece o escopo. Precedência pessoal > modelo
  > padrão inalterada; cache local por empresa+usuário segue como
  migração/fallback offline.
- Medição produção (Gestor de teste, VM do agente): `/fleet/pendencias`
  frio 2968 ms, quente mediana 678 ms; `/admin/motoristas/em-viagem`
  quente ~1041 ms; rajada do Dashboard ~0,93–1,08 s de parede. O ganho
  principal não é a rota: é o fim do loop (1 busca por montagem/refresh).

## 70. Dashboard moderno opção A, só no painel de gráficos (2026-12-15)

Jordão aprovou a prévia isolada com condição literal: mudanças somente no
painel de gráficos/Dashboard. Aplicada a opção A Direção B refinada apenas em
`DashboardEditavel`: layout padrão organizado com 4 contadores, barras de
Pendências e SLA, medidor de empresas com fretes ativos e anel de motoristas
em viagem; contadores ganham leitura curta derivada do valor real, hero em
degradê contido, cards com raio/sombra da direção B. Layout salvo, editor,
biblioteca, cliques, permissões e anti-loop do §69 preservados; nenhuma série
inventada (sparkline/tendência da prévia não entrou por falta de dado temporal
real) e nenhuma outra página/sidebar/header/login foi tocada. Migration 114
segue pendente de aplicação no Supabase para o layout pessoal do super-admin
sem empresa seguir a conta.

## 71. Fila de tickets compacta: colunas lado a lado (2026-12-15)

- Pedido de Jordão com prints (referência Bitrix24 só ilustra colunas de
  status lado a lado; tickets NÃO viram balões): subir o conteúdo da
  fila, balões de métrica mais estreitos cabendo “Ver todos os tickets”
  como balão na mesma linha (sem o link acima dos balões) e colunas
  Kanban de etapa compactas lado a lado a partir de 1150px, aproveitando
  a largura sem sidebar ou com sidebar recolhida; com sidebar aberta,
  sem quebrar. Funções, filtros, arrastar, menus, SLA e permissões
  preservados integralmente.
- **Correção do falso positivo (print do dono, sidebar aberta, só 2
  colunas)**: a variante arbitrária `min-[1150px]:grid-cols-4` era
  gerada ANTES de `md:grid-cols-2` no CSS do Tailwind v4 e perdia a
  cascata; o teste só conferia a classe no DOM. As 4 etapas lado a lado
  usam `lg:grid-cols-4` (ordem de cascata correta), validadas com
  renderização real em viewport equivalente ao print (sidebar aberta),
  sem sidebar e com sidebar recolhida — classe presente não é layout
  provado.

## 72. Saúde da Operação abaixo da Fila de tickets (2026-12-15)

- Decisão de Jordão, somente isso: na sidebar do super-admin, o item
  **Saúde da Operação** sai do grupo Pessoas & Sistema e fica
  imediatamente abaixo de **Fila de tickets**, no grupo Empresas &
  Operação. Rota, ícone, exclusividade do super-admin e demais itens,
  grupos e ordem preservados; cliente continua sem ver o item.

## 73. Aviso de sessão não vaza para o login seguinte (2026-12-15)

- Relato do dono: sessão expirou por inatividade, ele logou novamente e o
  aviso de que a sessão seria deslogada apareceu logo após o login, no
  momento errado. Causa: `avisoExpiracao` no `AuthContext` nunca era limpo
  no logout/login — ficava `true` da sessão anterior, escondido só pelo
  gate `user` na renderização, e reaparecia assim que o novo login
  hidratava o usuário (até o próximo movimento do mouse).
- Correção: o aviso morre no logout, no `auth:unauthorized`, ao iniciar o
  login, quando não há usuário e em todo ciclo do timer fora da janela de
  aviso (`aguardar`/`expirada`). Aviso só antes de expirar, nunca logo
  após login válido. Segurança/idle, login visual/comandos e Enter
  preservados. Regressão em `avisoSessaoRelogin.test.tsx` (aviso na
  sessão antiga → logout → login novo sem aviso).

## 74. Reserva incerta da IA e livro-razão de migrations (2026-12-16)

- Auditoria pedida pelo dono confirmou: falha ao finalizar a reserva após
  resposta do provedor era ignorada, o `catch` do orquestrador liberava a
  reserva com custo 0 e reserva expirada saía do teto/quotas/painel —
  subcontabilização e teto furável se um provedor fosse liberado assim.
  Impacto financeiro zero na época (provedor desligado, teto/preços 0).
- Princípio permanente: **expiração nunca apaga compromisso financeiro
  incerto**. Migration 115 (aditiva/idempotente): status `incerta`,
  colunas de incerteza/reconciliação, `ai_reservar_uso` contando
  consumida + reservada (expirada ou não) + incerta no teto e nas quotas,
  RPCs `ai_marcar_reserva_incerta` e `ai_reconciliar_reserva` (auditável,
  motivo obrigatório) e `ai_finalizar_uso` aceitando finalizar de
  `incerta`, mas recusando liberar incerta/expirada sem reconciliação.
- Código: finalização com retry curto; persistindo a falha, marca
  incerta e registra incidente — nunca silêncio. Liberar só em erro
  comprovadamente pré-cobrança (desabilitado/sem configuração/rate
  limit/teto); timeout, rede, 5xx e resposta inválida marcam incerta.
  Resposta do modelo não é descartada por falha de ledger. Fim de voz só
  afirma encerramento com finalização confirmada ou reserva marcada
  incerta (e diz isso); se nem marcar, responde 503 sem afirmar.
- Painel Saúde da Operação → Controle de IA: `incerto_usd`/incertas no
  mês e por empresa, comprometido/restante incluindo incerto e lista de
  reservas a reconciliar (consumida pela estimativa ou liberada sem
  cobrança, sempre com motivo), exclusiva do super-admin.
- Rastreabilidade: aplicação manual pelo SQL Editor não registra no
  histórico padrão `supabase_migrations` (parado em 092 com objetos da
  113 existindo é o sintoma esperado). Livro-razão vivo em
  `docs/MIGRATIONS_APLICADAS.md`; não forjar histórico retroativo nem
  reaplicar a 113. A 114 segue não aplicada; a 115 só conta como
  aplicada com pré-checagem (113 íntegra/115 ausente), aplicação única e
  pós-checagem registradas no livro. Provedor continua desligado.
- Custo de voz por componente e teto por empresa (acréscimo do dono em
  2026-12-16, mesma macrofrente, estrutura fechada sem inventar preços):
  o preço único por minuto era simplificação. A 115 prepara preços
  separados de modelo, STT, TTS, telefonia e infraestrutura/tráfego
  (modelo local/gratuito não zera VPS/processamento/armazenamento), com
  breakdown estimado/final no ledger e painel por componente (diferença
  sem rateio aparece como não discriminado; preço legado não inventa
  rateio). Voz sem custo total configurado só abre com confirmação
  explícita de custo zero inclusive infraestrutura. Teto financeiro por
  empresa: padrão em `ai_controle.teto_mensal_empresa_usd` + override
  auditável em `ai_empresa_controle`; 0/ausente = sem teto individual
  (só global), > 0 é enforced atomicamente na mesma reserva contando
  consumida + reservada expirada + incerta, com painel por empresa
  (teto/comprometido/restante e edição do override). Gates antes de
  liberar provedor/voz: decidir preços reais por componente (ou custo
  zero confirmado), teto global, teto padrão/overrides por empresa e
  piloto; nada disso foi configurado nem gasto nesta frente.

## 75. Conversas WhatsApp/Teams, servico extra e campanhas (2026-12-16)

- Previa aprovada por Jordao e implantacao autorizada na plataforma por
  macrofrentes, preservando desenho: Conversas abaixo da Fila de tickets e
  acima da Saude da Operacao; analista inicia pelo ticket; conversa vinculada
  sem virar chamado; painel Quem chamou; Teams externo oficial; cliente como
  servico extra desligado por padrao com ativacao por empresa/entitlement.
- Fundacao fechada: migration 116, permissoes conversations.*, API
  /conversas recortada suporte x empresa, campanhas internas rascunho/
  aprovacao/agendamento sem disparo real, opt-in/opt-out e quarentena.
- QR sem API oficial: decisao de Jordao em 2026-12-16 de rodar Baileys
  dentro do backend atual por agora, somente suporte; cliente/campanha
  bloqueados e so entram separados quando houver VPS. Migration 117:
  sessao por registro AES-256-GCM no Supabase, lease de instancia unica,
  reconexao apos restart apenas com sessao registrada, fila lenta/limite
  diario, quarentena, kill-switch e QR somente super-admin. Sem conectar
  numero real ate Jordao ler o QR. Riscos: deploy/restart reconecta,
  protocolo Baileys pode mudar e numero pode sofrer restricao Meta;
  promocao em massa por QR e proibida no suporte e escala recorrente pede
  API oficial/templates.
- Botoes existentes preservados: WhatsApp do ticket agora abre Conversas e
  mantem fallback externo; Teams continua externo; WhatsApp de Motoristas
  nao foi removido.

## 76. Incidentes server-time/login/503 (2026-12-16)

- `/auth/server-time` lento repetido (3-4,8s): a resolucao de fuso fazia ate
  6 consultas sequenciais ao Supabase sem cache a cada sync do cabecalho.
  Correcao: ondas paralelas preservando precedencia e isolamento por
  empresa + cache do fuso por usuario/unidade por 5 min com dedupe em voo;
  o instante devolvido continua fresco.
- `/auth/login` lento pontual: select estreitado as colunas usadas e
  tipo_remuneracao/tipo_conta em paralelo (login e /auth/me).
- 503 unico em `/notificacoes/nao-lidas/count` (15/12 22:51): soluco do
  Supabase estourou o timeout de autoridade de 3s. Timeout padrao 2s e um
  retry curto apenas para falha de dependencia na validacao de sessao
  (leitura idempotente); erro de dominio nao repete e falha persistente
  continua 503 fail-closed.
- Estado QR entre instancias (correcao 2026-12-16 apos pareamento do
  suporte): conectado vale pelo canal com lease vigente no banco, nao so
  pelo socket local de quem responde capabilities/status; QR atual fica
  criptografado no cofre de auth existente (tipo qr-atual, sem migration
  nova) para polling em outra instancia nao apagar o codigo da tela nem
  exigir segundo clique. Frontend usa uma unica fonte de estado do
  conector (polling vence capabilities inicial) tambem na aba Conversas,
  para o composer liberar quando o canal esta conectado.
- Reconexao QR apos deploy (correcao 2026-12-16): Baileys v7 pode emitir
  connection:open sem marcar creds.registered; sessao registrada vale por
  registered, creds.me.id ou numero ja confirmado no canal. No open o flag
  e persistido. Shutdown/fechamento de instancia antiga so altera status
  se ainda for dona do lease (heartbeat restaura conectado da dona atual)
  e fechamento 440 de deploy reconecta com backoff limitado, sem apagar
  sessao nem exigir novo QR quando a auth esta preservada.


## 77. Botao WhatsApp sempre visivel no ticket (2026-12-16)

- Detalhe do ticket na fila (super-admin/analista com tickets.view_all)
  sempre mostra WhatsApp ao lado de Teams/e-mail. Telefone valido abre
  Conversas vinculada ao ticket/usuario/empresa pelo canal de suporte,
  sem enviar automaticamente, preservando fallback externo.
- Solicitante sem telefone ou com telefone invalido nao faz o botao
  sumir: ele fica desabilitado como "WhatsApp (sem telefone)", com
  orientacao para pedir/atualizar o cadastro. Backend expoe
  whatsapp_disponivel/whatsapp_motivo e abrir-ticket recusa telefone
  invalido com 422 antes de criar conversa inutil.
## 78. Tickets: histórico, reabertura, satisfação e ranking (2026-12-16)

- Chamado encerrado em Meus chamados mostra resolução, data, reaberturas e
  histórico completo (conversa, anexos, responsáveis, prazos e eventos).
  Nada é apagado ao reabrir: mesmo ticket, motivo obrigatório, vínculo e
  contador de reaberturas preservados.
- Super-admin configura nas Definições SLA: prazo de reabertura (padrão
  7 dias), prazo de avaliação (padrão 30 dias) e destino da reabertura
  (mesmo analista ou fila geral). Prazo vale para o usuário; fila/super
  reabre fora do prazo com motivo auditado.
- Satisfação: só o solicitante avalia o próprio chamado encerrado, uma
  vez por ciclo de resolução — nota do analista, nota do sistema, resolveu
  ou não e comentário opcional. Nasce pendente.
- Validação de feedback é só do super-admin (aprovar/ocultar/invalidar
  com motivo, sem apagar). Ranking de atendimentos é visível para a fila
  de suporte, só com feedback aprovado, médias/resolução/reabertura/SLA
  e nunca comentário do usuário.
- Migration 118 aditiva/idempotente (`support_ticket_feedback` + colunas
  de encerramento). Sem aplicar, feedback/ranking respondem 503 honesto.

## 79. Meu perfil: coluna celular (2026-12-16)

- Causa do "Erro ao atualizar perfil": a tela sempre teve Telefone e
  Celular distintos, mas `usuarios` so tinha `telefone`; o PATCH
  /auth/me inteiro falhava no PostgREST e nada salvava.
- Migration 119 aditiva cria `usuarios.celular` com backfill de movel
  valido. Backend valida telefone/celular/CEP (422 com motivo) e, sem a
  migration, responde 503 honesto em vez de 500 generico.
- WhatsApp do ticket/Conversas prefere celular valido e cai para
  telefone; consultas toleram a coluna ainda ausente (fallback).

## 80. Resolver sem assumir: aviso e assumir e resolver (2026-12-16)

- A trava esta correta: chamado novo/reaberto ou sem responsavel nao
  resolve direto. O modal de resolucao avisa antes do texto que e preciso
  assumir e oferece "Assumir primeiro" (mantem o modal e a resolucao
  digitada) e "Assumir e resolver" (acao atomica assumir_e_resolver).
- Erro ao assumir/resolver nao fecha o modal nem apaga a resolucao.
- Ticket de outro analista continua bloqueado para analista comum;
  super-admin assumindo por cima informa motivo no proprio modal.
  Aguardando gestor continua sem resolver antes da decisao.
- Correcao pos-PR #717: o rascunho da resolucao (e motivo de assumir)
  vive no estado da pagina por ticket, persistido na sessao do navegador,
  nao no formulario aninhado que remonta ao recarregar apos "Assumir
  primeiro". So limpa apos resolver com sucesso.

## 81. Ticket aberto sobreposto à fila, altura útil cheia (2026-12-16)

- Não existe página separada de ticket: abrir chamado é sempre o card
  sobreposto à Fila de tickets (ou a Meus chamados), ocupando quase toda
  a altura útil da tela, sem espaço morto embaixo; a leitura rola só
  dentro do card, com cabeçalho e botões fixos no topo dele.
- Retorno de Conversas ("Voltar ao ticket na fila") abre o mesmo ticket
  sobreposto: `/tickets?ticket=<id>`. Deep link antigo `/tickets/:id`
  (e-mails, outra aba/modo trabalho) redireciona para esse formato,
  preservando parâmetros como autorização do gestor.
- Fechar (X, fundo ou Escape) limpa o parâmetro e volta à fila como
  estava. Sidebar, cabeçalho, botões e funções preservados.

## 82. Nota interna sem recarregar e Enter envia (2026-12-17)

- Enviar mensagem/nota interna no ticket aberto atualiza a linha do
  tempo no lugar: sem recarregar a página, sem fechar o ticket, com a
  rolagem ancorada no campo e o foco de volta. Causa do comportamento
  anterior: `carregarDetalhe()` sem id zerava o detalhe no modo
  `?ticket=` e a fila recarregava piscando atrás do modal. Anexos idem.
- Campos de mensagem do ticket e de Conversas: Enter envia,
  Ctrl+Enter (e Shift+Enter) quebra a linha sem enviar; botão/ícone
  Enviar preservado. Em Conversas, Enter respeita canal desconectado
  (nota interna continua permitida).

## 83. Configurações de e-mail editáveis do super-admin (2026-12-17)

- "Configurações de e-mail" na Fila de tickets deixou de ser só auditoria:
  super-admin edita assunto/texto de todos os e-mails automáticos do
  chamado (abertura, nova mensagem, cada ação da fila, assumido pela
  administração, autorização ao gestor, cópia ao solicitante sem links,
  decisão do gestor) e dos modelos que o analista escolhe ao enviar
  e-mail pelo chamado. Prévia com valores de exemplo (sem enviar),
  restaurar padrão por tipo e ativar/desativar por tipo onde seguro.
- Guardado em `support_sla_definitions.definicoes.email_templates`
  (jsonb, sem migration), com auditoria de antes/depois. Variáveis por
  whitelist de cada tipo (`{{numero}}`, `{{titulo}}` etc.); variável
  desconhecida não salva. Template salvo inválido cai no padrão do código.
- Segurança: links de decisão só existem como variáveis obrigatórias do
  e-mail ao gestor, que não pode ser desativado; token real nunca aparece
  em configuração/prévia (prévia usa exemplo sem token) e a cópia ao
  solicitante nunca recebe os links. Modelos do analista usam
  `{codigo}`/`{titulo}`/`{solicitante}` e são servidos à fila por
  `GET /tickets/email/modelos`, com fallback local na tela.

## 84. Fila de tickets: uma área por vez e Ranking/Validar rápidos (2026-12-17)

- Botões da Fila de tickets na ordem: Novo ticket, Fila de tickets,
  Definições SLA, Ranking de atendimentos, Validar feedbacks,
  Configurações de e-mail. Só uma área fica na página por vez,
  inclusive a fila e o formulário de novo ticket — nada empilha.
  Ticket aberto continua sobreposto e deep link `?ticket=` preservado.
- Área já carregada reaparece na hora (cache de 30s na tela, atualiza
  em segundo plano vencido); hover/foco pré-carrega Ranking/Validar/
  SLA/E-mail. Validar feedback invalida o cache do ranking.
- Latência Ranking/Validar: backend em uma onda só ao Supabase, com
  nomes/ticket embutidos pelas FKs e select estreito em feedbacks
  (antes `select *` + segunda onda só para nomes).
- Filtros da fila: Buscar ticket no mesmo modelo visual do select de
  prioridades (fundo/borda/altura, sem setinha); Responsável é
  combobox digitável (filtra pelo nome sem acento, teclado
  setas/Enter/Escape, limpar com X), preservando Todos/Sem responsável.

## 85. SLA em numeros fechados, sem fracao (2026-12-17)

- SLA de ticket nunca aparece como fracao de dia (nada de "0,17" na
  resolucao S1 nem "2,88 dias" no card). Exibicao composta em numeros
  inteiros conforme a magnitude: 42 min, 1 h e 30 min, 4 h, 12 h,
  1 dia, 2 dias e 21 h. Vale para fila, detalhe, Meus chamados, baloes
  e app do motorista. O prazo real nao muda: backend segue guardando e
  contando minutos inteiros exatos (restante_min/resolucao_min).
- Definicoes SLA (super-admin): 1a resposta E resolucao sao valor
  inteiro + unidade (minutos/horas/dias), conversao exata para minutos
  (4 horas = 240, 2 dias = 2880). A unidade padrao e a maior que divide
  o prazo exatamente (240 abre como 4 horas; 90 abre como 90 minutos,
  nao 1,5 hora). Trocar para unidade que nao divide o prazo nao altera
  o prazo nem inventa fracao: o campo abre em branco para o novo valor
  inteiro naquela unidade. Tabela de niveis usa a mesma formatacao.
- Auditoria dos demais SLAs: Central de Pendencias ja era dias inteiros
  (passou a recusar fracao ao salvar); ciencia da Torre e minutos
  inteiros (passou a recusar fracao); ranking e percentual inteiro;
  e-mail usa primeira_resposta_min inteiro em minutos.

## 86. Meus chamados do cliente e movimentação sem recarregar (2026-12-17)

- Cliente: card inteiro de Meus chamados é clicável (mouse e teclado),
  sem opção Outra aba (só analista/super-admin). Card e barra superior
  do chamado mostram "Status: ..." evidente e sutil e o nome do
  analista responsável (ou aguardando analista). Timeline mostra quem
  assumiu/transferiu (`autor_nome` no detalhe, sem e-mail do analista).
- Fila: atribuir a mim (três pontinhos ou detalhe), transferir,
  escalar, prioridade, setor, pausar/retomar, mover/arrastar, resolver
  e demais ações atualizam a lista silenciosamente, sem estado de
  carregamento desmontando a página, preservando rolagem, filtros e
  chamado aberto. Atribuir pelo menu só desloca o ticket; não abre o
  detalhe sozinho.
- Escopo da fila: "Todos os responsáveis" é só do super-admin. Analista
  vê somente a própria fila (sem responsável para assumir + atribuídos
  a ele) na tela e na API (lista e detalhe/ações de ticket de outro
  analista retornam fora de escopo); super-admin mantém todos.

## 87. Hierarquia de Suporte TI e invisibilidade da plataforma (2026-12-17)

- Três níveis de suporte, todos sem billing, segredos, exclusão ou regra
  de SLA: **Analista Júnior — Suporte TI** trabalha só a própria fila
  (tickets atribuídos a ele; sem novos, transferir ou ranking);
  **Analista Pleno — Suporte TI** vê a própria fila e tickets novos sem
  responsável, atribui/transfere com motivo obrigatório e vê ranking
  sem comentários; **Analista Sênior — Gerente de Suporte TI** vê todos
  os responsáveis (combobox Todos os responsáveis), atribui/transfere
  com motivo, valida feedbacks, acompanha ranking/SLA da fila e
  cria/desativa somente Júnior e Pleno.
- Super-admin cria Sênior; Sênior não cria Sênior nem super-admin e não
  exclui ninguém (desativar é status). Cliente nunca vê usuários de
  suporte/super ancorados na empresa dele — lista, detalhe de
  permissões, edição, exclusão, troca de perfil, templates, registry e
  overrides da plataforma são fechados para não-super. Templates de
  suporte não aparecem para cliente; Sênior só lista Júnior/Pleno.
- Escopo vale na tela e na API: lista/detalhe/ações de ticket e
  conversa vinculada seguem o nível (Júnior dele, Pleno dele+novos,
  Sênior todos). Transferir exige motivo e destino da equipe de
  suporte. Ranking só Pleno/Sênior/super, sem comentários; validar
  feedbacks só Sênior/super; Definições SLA e Configurações de e-mail
  continuam só super-admin.
- Chaves novas platformOnly: `tickets.view_new`, `tickets.view_team`,
  `support.ranking.view`, `support.feedback.validate`,
  `support.team.manage` (`tickets.view_all` = trabalha na fila, escopo
  pelo nível). Migration 120 cria templates Júnior/Pleno/Sênior por
  empresa, RPC de provisionamento para empresas novas e migra usuários
  do legado `analista_suporte` para Pleno sem apagar ninguém nem
  overrides. Código sem a 120 aplicada não cria os perfis novos no
  banco: aplicar uma vez no SQL Editor com pré/pós-checagem e registrar
  no livro-razão antes de declarar a hierarquia ativa em produção.

## 88. Sessão não fecha em soluço de deploy (2026-12-17)

- Incidente 02:35: navegando no menu logo após deploy, o sistema fechou
  com mensagem de não conseguir validar a identidade/sessão. Causa:
  deploy novo recarrega a aba (versionCheck) enquanto o backend pode
  estar reiniciando, e a restauração/revalidação de sessão fazia uma
  única tentativa de `/auth/me` — diferente da hidratação pós-login,
  que já repetia em falha transitória.
- Restauração/revalidação agora repete falha transitória (rede, 408,
  429, 5xx, refresh recuperável) com esperas curtas e, se a
  indisponibilidade persistir, tenta de novo sozinha por até ~2 min.
  Continua fail-closed: conteúdo protegido só abre após `/auth/me`
  autoritativo OK, token só é apagado em falha definitiva e a guarda
  de geração impede resposta antiga de derrubar login novo.
- Refresh web: falha transitória (5xx/rede/SessionConflict) repete uma
  vez após 600 ms; colisão entre abas espera até ~1 s pelo access
  publicado pela aba vencedora. Reuse/revogação/expiração continuam
  definitivos, sem repetição e sem afrouxar a segurança.

## 89. Invisibilidade da plataforma reforçada (2026-12-17)

- Complemento ao §87: além dos templates de suporte, conta/perfil da
  plataforma inclui template customizado que concede qualquer
  `PLATFORM_ONLY_KEYS` e usuário com override `allow` de chave da
  plataforma. Classificação única e fail-closed em
  `backend/services/permissions/platformUsers.js`.
- Cliente (não-super e não-Sênior gerenciando Júnior/Pleno) não lista,
  detalha, edita, exclui, reseta, troca perfil/template nem altera
  overrides de conta interna; alvo direto responde como inexistente.
  Registry/templates/contagens, Motoristas (conta dual), Estrutura
  Operacional (membership/responsável), aceites de termos e a UI de
  Perfis e Permissões também não expõem suporte/super ao cliente.
- Sênior mantém somente o escopo do §87 (listar/criar/desativar e trocar
  Júnior/Pleno); super-admin mantém visão e gestão completas.
  Administrador continua perfil do tenant, sem privilégio de plataforma.
## 90. Meu painel: números da fila/operação e contador proporcional (2026-12-17)

- Relato do dono com print: contadores grandes/largos demais e números
  sem relação com a fila de tickets. Causa: cards de pendências/SLA
  liam `/fleet/pendencias` da empresa vinculada (super-admin via zeros
  ou a frota de uma empresa só), bloqueados só contava quem estava em
  viagem e empresas contava frete pendente como ativo.
- Fonte única `GET /dashboard/metricas-painel` (super-admin/analistas):
  chamados abertos, SLA vencido, vencem em até 7 dias e agendados ou
  adiados da fila no escopo de quem olha (super plataforma, Júnior dele,
  Pleno dele+novos, Sênior todos); motoristas em viagem e empresas com
  fretes ativos são fretes `ativo` distintos (empresa do frete);
  bloqueados é o total no escopo. Layout pessoal salvo preservado
  (ids/títulos não mudam; só o padrão novo diz "Chamados").
- Clique no card de chamado abre a fila já filtrada pelo mesmo recorte
  (`/tickets?filtro=abertos|vencido|vencem-7-dias|agendadas-adiadas`).
- Número do contador em padrão único proporcional: 32px (26px em
  anel/medidor/ponteiro), encolhendo conforme os dígitos.

## 91. Matriz de perfis por plano e estrutura (2026-12-17)

- Plano controla capacidade, perfil controla função, vínculo controla
  escopo. **Autônomo Solo**: nenhum perfil de painel (só Motorista no
  app). **Autônomo + Admin**: somente Administrador no painel.
  **Empresa** (Start/Essencial/Growth/Scale/Enterprise): Administrador,
  Gestor, Operador, Gerente de Frota, Financeiro, Comercial/Mesa de
  Frete, Gerente de Filial, Gerente Regional, Gerente Nacional e
  perfis personalizados (contenção do ator; permissão de funcionalidade
  não contratada fica inativa). Motorista (cadastro próprio), Embarcador
  (identidade externa) e suporte Júnior/Pleno/Sênior (plataforma) nunca
  são equipe do cliente.
- Isolamento por filial/região só com entitlement efetivo
  `estrutura_operacional` (plano, add-on, cortesia ou negociação).
  Sem ele, Gerente de Filial/Regional/Nacional é hierarquia interna com
  selo honesto "Escopo: empresa inteira" e oferta da Estrutura
  Operacional. Com ele, Filial exige unidade (LOCAL), Regional exige
  região (REGIONAL) e Nacional recebe GLOBAL da empresa; grupo de
  empresas só com capacidade/contrato próprio. Usuário e vínculo de
  escopo nascem na mesma operação (falha desfaz/reverte), para ninguém
  nascer regional sem região nem bloqueado em modo enforced. Delegar
  vínculo exige gerenciar a estrutura e só dentro do próprio escopo.
- Backend é a autoridade em listar perfis, listar atribuíveis,
  autorizar atribuição (criar, trocar e rota de templates) e editar
  template — inclusive para o super-admin, porque a capacidade é da
  empresa-alvo. Frontend só apresenta: grupos Essenciais / Gestão e
  hierarquia / Especialistas / Personalizados, selo de escopo no
  seletor, na lista de usuários e em Perfis e Permissões.
- Downgrade/perda de add-on não apaga nem rebaixa usuário existente:
  perfil fora da matriz com gente dentro aparece como legado congelado,
  novas atribuições isoladas ficam congeladas, o selo mostra o impacto
  ("isolamento congelado, acesso legado mantido") e o acesso segue até
  o administrador ajustar escopo/plano. Upgrade/add-on não muda escopo
  sozinho: vincular unidade/região antes de ativar enforcement.
- Migration 121 cria a funcionalidade `painel_administrador` (Solo
  indisponível; +Admin e empresas incluída) para a matriz ler o
  entitlement efetivo em vez do nome do plano; antes dela, o backend
  usa fallback por tipo/nome. Aplicar uma vez no SQL Editor com
  pré/pós-checagem e registrar no livro-razão. Administrador e Gestor
  seguem com o mesmo baseline; a tela avisa a equivalência (diferenciar
  é decisão separada).

## 92. Importação de motoristas em lote (2026-12-17)

- Motoristas → **Importar em lote** abre card sobreposto para Excel
  (.xlsx), CSV, XML, Word (.docx) e PDF com texto (foto escaneada sem
  OCR é recusada com orientação). Até 500 linhas/5 MB, permissão
  `drivers.manage`, capacidade do plano conferida antes de criar.
- Reconhecimento flexível: cabeçalho procurado nas 10 primeiras linhas,
  colunas fora de ordem e sinônimos (condutor, WhatsApp, correio
  eletrônico etc.); mapeamento editável coluna a coluna e prévia com
  correção de nome/e-mail/CPF/celular por linha. Nada é criado antes
  de **Inserir N motorista(s)**.
- Ficha ampliada pela migration 122 (pesquisa de fichas reais de
  transportadoras): RG, nascimento, filiação, PIS/NIT, CNH
  número/categoria/validade/EAR, toxicológico, MOPP, RNTRC,
  gerenciadora de risco e validade, vínculo, admissão, emergência,
  banco/agência/conta/Pix e observações. Formulário individual antigo
  não tinha esses campos.
- Escolhas do lote: senha inicial temporária, paga comissão e
  percentual padrão (linha pode sobrescrever), finalizar pelo app e,
  por documento (CNH, RG/CPF, residência, toxicológico, MOPP, RNTRC,
  foto, banco/Pix), **exigir no app** ou **dispensado** porque a
  empresa já conferiu (`motoristas.documentos_app`, exposto no
  `/auth/me` dentro de `motoristas`).
- Validação por linha: nome/e-mail obrigatórios, CPF com dígito
  verificador, datas, comissão 0–100, duplicidade de e-mail/CPF no
  lote e contra a empresa. Linha com erro não é criada, é notificada
  no resultado e não derruba as válidas. Lote idempotente por
  `lote_key` e auditável em `importacao_motoristas_lotes` (sem senha),
  com notificação ao operador ao concluir.
- Migration 122 aditiva/idempotente: aplicar uma vez no SQL Editor
  com pré/pós-checagem e registrar no livro-razão; sem ela, confirmar
  responde 503 honesto `migration_122_pendente`.

## §93 Incidentes 2026-12-17 — envelope digital e /tickets/meus (500)
- `GET /fretes/:id/envelope-digital` (e o relatório de fechamento)
  encadeava `.catch()` no builder do PostgREST, que é thenable mas não
  tem `.catch`: frete com motorista derrubava com TypeError → 500.
  Builder do Supabase nunca recebe `.catch` encadeado; erro vem em
  `{ data, error }`.
- `GET /tickets/meus` não existia e caía em `GET /tickets/:id` com
  id='meus', recusado como uuid pelo Postgres → 500. Alias explícito
  `/meus` (só chamados do próprio solicitante, empresa do token) antes
  de `/:id`, e id que não é número nem uuid responde 404.

## §94 Admin de tenant limpo sem template = painel travado (2026-12-17)
- E2E de tenant limpo em produção provou: `register-empresa` criava o
  admin `tipo='admin'` SEM `permission_template_id`. Desde a Frente B,
  interno sem template é default-deny no resolver (sem dual-read por
  tipo), então o dono do tenant novo entrava e recebia 403 em tudo
  (usuários, motoristas, fretes, frota, estrutura, configurações e
  `/contratacao/*`).
- Correção: `registerEmpresa` e o administrador do autônomo+admin
  atribuem o template baseline `administrador` logo após inserir o
  usuário (`assignTemplateByTipo`); se a atribuição falhar, o cadastro
  é desfeito com erro claro em vez de entregar tenant travado.
- Regra: todo caminho que cria usuário interno precisa atribuir
  template na criação. Tenants já criados travados precisam de
  atribuição pontual pelo super-admin (não backfill cego por
  `tipo='admin'`, que re-escalaria Operador legado sem perfil).

## §95 Relatório de fechamento 500: created_at inexistente (2026-12-17)
- E2E de tenant limpo em produção: `GET /fretes/:id/relatorio-fechamento`
  respondia 500 para admin e motorista, com frete ativo ou finalizado.
  Causa: os selects de `despesas`/`abastecimentos`/`vales` pediam
  `created_at`, coluna que essas tabelas não têm (a data do lançamento
  é `data`); o PostgREST errava e o handler lançava.
- Correção: selecionar `data` nos três selects. Teste de regressão lê
  a fonte porque o mock do fechamento ignora colunas do select.
- Regra: select explícito só com coluna provada no schema/listagem
  real; mock que ignora colunas não prova contrato com o banco.
