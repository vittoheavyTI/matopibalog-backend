# Matopiba Log — Estrutura do sistema atualizada

> Atualizado em 2026-12-11, no fechamento da macrofrente Frota.
> Este é o documento de estrutura vigente para guardar na pasta do sistema.
> Ele resume o que existe e o que ainda falta; não substitui o código,
> as migrations nem os documentos históricos de cada frente.
> Regra: ao fechar cada macrofrente, atualizar este documento e remover
> do planejamento o que foi concluído (`docs/agents/AGENTS.md` §11).

## 1. Visão do produto

Plataforma operacional para transportadoras, empresas com frota própria e
motoristas autônomos. Não é só um TMS/ERP: a direção registrada é integração
total com IA para guiar operador e motorista — inclusive com baixa
alfabetização — do início ao fim de cada fluxo, com conferência, aprovação,
câmera guiada e monitoramento preventivo. Essa camada de IA é planejamento
futuro (`docs/PLANEJAMENTO_IMPORTACAO_OCR_IA.md`), não funcionalidade atual.

Princípios permanentes:

- Ativos pertencem à empresa; motorista é vínculo temporal, e a troca de
  motorista em relação ao ativo/composição deve ser simples e objetiva.
- Tudo o que é registrado permanece disponível para relatório e auditoria.
- Cancelar/excluir só com permissão elevada por perfil, mantendo a trilha.
- Página só é entregue 100% funcional, com pt-BR revisado, auditoria de
  produção, auditoria de todos os elementos interativos e teste final
  simulando o operador em produção (responsividade, usabilidade,
  idempotência, notificações e atratividade).
- Sessão não derruba o operador que está trabalhando: atividade real
  (mouse, teclado, rolagem, toque, foco) conta como uso.

## 2. Arquitetura e serviços

Monorepo `vittoheavyTI/matopibalog-backend`:

| Parte | Tecnologia | Papel |
|---|---|---|
| `painel_web/` | React + TypeScript + Vite | Painel web do operador/gestor (GitHub Pages, `matopibalog.com.br`) |
| `backend/` | Node.js + Express | API (`api.matopibalog.com.br`, Railway) |
| `app_android/` | Flutter | App do motorista (APK via Codemagic/CI) |
| Banco/Auth/Storage | Supabase (PostgreSQL) | Dados, autenticação e arquivos privados |
| Push | Firebase (FCM) | Notificações do app; não é autoridade de usuário |
| Cobrança | Asaas | Gated/desarmado até gate comercial próprio |

Autorização efetiva em todo o sistema:
**entitlement do plano AND permissão do perfil AND escopo operacional**,
sempre com isolamento por empresa (tenant) validado no backend.

Infraestrutura: VPS somente quando o sistema começar a gerar receita.
Backup PostgreSQL organizado (preferencialmente em Drive), com restauração
testada, está no backlog (`docs/INFRA_VPS_BACKLOG.md`) porque o plano
gratuito do Supabase não oferece backup utilizável.

## 3. Domínios entregues (resumo)

- **Identidade e permissões:** sessões revogáveis (SEC-1), templates de
  permissão por empresa + exceções individuais, provisionamento de equipe
  com contenção de privilégio, renovação de sessão por atividade real.
- **Fretes:** criação idempotente (retry/duplo envio não duplica), execução,
  lançamentos auditáveis (despesa, abastecimento, vale/adiantamento),
  realtime web↔app, rentabilidade, acerto do motorista, ePOD, ocorrências,
  rastreamento leve e Torre de Controle.
- **Frota:** macrofrente fechada em 2026-12-11 — detalhe na seção 4.
- **Campanhas e despacho:** plano aprovado, materialização idempotente de
  fretes, progresso/elegibilidade, dispatch com oferta/aceite atômico,
  orquestrador guiado e replanejamento do residual.
- **Rota inteligente:** estimativa por provider abstraído (desligado por
  padrão em produção; sem provedor real ativado).
- **Portal do embarcador e rede privada de parceiros:** fundações técnicas
  em produção, comercialmente inertes até uso real; sem preço/adjudicação
  de parceiros (gate de produto pendente).
- **ERP Integration Hub:** núcleo operacional persistente (outbox,
  idempotência, mapa de identidades); sem provedor real, credencial ou
  chamada externa.
- **Auditoria e envelope digital:** auditoria unificada, envelope formal
  de fechamento e relatórios formais (envelope e fechamento em PDF).
- **Comercial SaaS:** catálogo de funcionalidades/entitlements, planos,
  trial, contratos com assinatura interna; cobrança Asaas gated.
- **Qualidade/CI:** Flutter fixado em 3.50.2 (AGP 9.3.1, Gradle 9.5.0,
  Kotlin 2.4.20, Java 21), emulador Android em CI com smoke test do app
  até a tela de login.

## 4. Frota — macrofrente fechada (2026-12-11)

A página `/frota` está funcional em produção e validada visualmente por
Jordão em 2026-12-11. Dados fictícios prefixados `TESTE-FROTA-20261211`
(2 ativos, 1 composição, motorista trocado e retornado, 2 pneus,
2 manutenções, 2 documentos e odômetros) foram deixados de propósito para
validação e **não devem ser apagados** sem instrução dele.

Entregue e verificado:

- Ativos, composições com adicionar/remover membros, vínculo e troca de
  motorista por ativo/composição (handoff temporal auditado).
- Pneus (estoque/instalação/remoção com confirmação), manutenção aberta e
  agendada separadas (com OS e data), odômetro como eventos.
- Documentos de ativo: upload, conferência com pré-visualização por URL
  assinada, vencimento e pendências de vencido/vencendo.
- Pendências clicáveis: cada card expande os itens afetados e oferece a
  ação direta de resolver (atribuir motorista, montar composição, agendar/
  concluir manutenção, ver/substituir documento).
- Resumo operacional com títulos, ícones e números alinhados com a
  sidebar aberta ou recolhida e em larguras diferentes (grade adaptativa).
- Histórico/auditoria visível com datas, usuário e ação, relatório/CSV de
  frota e auditoria (`/fleet/audit`, `/fleet/report`).
- Cancelar/arquivar/remover somente com a permissão elevada
  `fleet.delete` (Administrador e Gerente de Frota; migration 089 aplicada
  e registrada em produção), sempre com trilha auditável.
- Textos visíveis em pt-BR revisados; erro de carregamento da página
  corrigido na causa raiz e auditado em produção.
- Teste final como operador em produção executado, incluindo duplicidades
  bloqueadas, busca/filtros e detalhe/modal.

Evidência principal: PRs #515 (pt-BR), #516 (erro da Frota), #517 (botão e
auditoria interativa), #518 (regra de entrega final), #520 (sessão por
atividade), #521 (correções do teste operador + `fleet.delete`, 10/10
checks), #524/#526/#528 (alinhamento e responsividade dos cards, com
conferência visual em produção) e #527 (pendências clicáveis, validado em
produção). Migration 089 aplicada uma única vez e registrada, com
pós-check nos perfis Administrador e Gerente de Frota.

Fora do fechamento (planejamento, não pendência desta macrofrente):

- Edição de metadados, substituição versionada e conferência formal
  (aprovado/recusado) de documentos de ativo; lista padrão obrigatória por
  tipo de ativo.
- Motor de alertas de vencimento com janelas, escalonamento e canais
  (`docs/PLANEJAMENTO_ALERTAS_VENCIMENTO.md`); hoje a Frota mostra as
  pendências na página.
- Analytics avançada de pneus/manutenção e experiência de oficina.
- Snapshot/check-in/check-out formal de composição no frete.

## 5. Central de Pendências e SLA configurável (2026-12-11)

- Central com card flutuante/contador, painel Hoje/Semana/Mês/Todas,
  responsável, agendar/adiar com motivo e cards do Dashboard (PRs #530/#531;
  migration 090 aplicada em produção e validada).
- **Prazos (SLA) editáveis por empresa e tipo de pendência** na própria
  Central, só com a permissão `pendencias.sla.manage` (Administrador e
  Gerente de Frota no baseline), com padrões iguais aos prazos anteriores,
  validação de faixas e auditoria antes/depois. Código e migration 091
  neste PR; **aplicação da 091 em produção e validação visual pendentes**
  antes de declarar a configuração pronta em produção.
  Ver `docs/PLANEJAMENTO_CENTRAL_PENDENCIAS.md`.

## 6. Planejamento restante (só o que falta)

- **Usuários/motoristas:** documentos obrigatórios no primeiro acesso ao
  app, com lista padrão do gestor, ajuste por motorista/lote, uso
  obrigatório e liberação configurável pela empresa (padrão recomendado:
  após aprovação do operador; exceção urgente auditada).
  Ver `docs/PLANEJAMENTO_USUARIOS_DOCUMENTOS_MOTORISTAS.md`.
- **Alertas padrão de vencimento** para documentos e demais prazos, com
  responsável, escalonamento e anti-spam.
  Ver `docs/PLANEJAMENTO_ALERTAS_VENCIMENTO.md`.
- **Importação em massa** (CSV/XLSX/XML/PDF/Word) com mapeamento, prévia,
  validação, duplicidades, relatório de erros e idempotência; **OCR** por
  foto/documento com conferência humana; **assistente de IA** guiado.
  Ver `docs/PLANEJAMENTO_IMPORTACAO_OCR_IA.md`.
- **UX:** redesign com os templates de Jordão (barra inferior no app,
  botões/interações, menos visual genérico) e decisão da sidebar do PR
  #217 — depois da prioridade de funcionamento.
- **Performance:** reduzir latência percebida sem VPS (paralelizar/cache,
  payload, skeleton, atualização otimista).
- **Backup PostgreSQL** em Drive com restauração testada; **VPS** só com
  receita. Ver `docs/INFRA_VPS_BACKLOG.md`.
- **Validações físicas:** câmera/scanner, GPS e push em aparelho real
  (emulador em CI cobre abertura até o login).
- **Gates comerciais/fiscais:** Asaas em produção, NFS-e (entidade
  jurídica/CNAE), provedor ERP real, preço/adjudicação da rede de
  parceiros e demais relatórios-alvo (espelho, histórico, consumo).
- **Limpeza de tenants/usuários de teste:** somente após Jordão validar
  quais usa; preservar o tenant de evidência e os dados
  `TESTE-FROTA-20261211` até instrução contrária.

## 7. Como manter este documento

Ao fechar cada macrofrente: atualizar esta estrutura, o roadmap/ledger e
os planejamentos afetados; remover do planejamento o que foi concluído;
registrar evidência (PR/merge, testes, produção, validação visual).
Documento desatualizado é defeito.
