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
