# Matopiba Log — Estrutura do sistema atualizada

> Atualizado em 2026-12-14: direção visual B (sálvia/areia/relevo), latência
> de login PR #623, lote 1 busca/telefone/Relatórios/PUT empresas (#626),
> escopo de notificações plataforma × empresa (#627) e fila aprovada de
> Empresas/Torre/tickets-SLA. Estado e pendências em
> `docs/agents/AGENTS.md` §22–§24. Validação visual logada pendente.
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

Infraestrutura: VPS somente quando o sistema começar a gerar receita
(`docs/INFRA_VPS_BACKUP_BACKLOG.md`). Backup PostgreSQL automatizado para o
Drive (criptografado, upload+checksum confirmados em 2026-12-12,
`infra/backup/`); o plano gratuito do Supabase não oferece backup
utilizável. Restore do estado atual, backup dos buckets de Storage e
export das env vars para o cofre seguem pendentes — sem restore testado,
backup é hipótese, não garantia.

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
- **Rota inteligente / Mesa de Frete:** estimativa automática gratuita
  OSM + pedágio manual combinável (PR #586), persistida no frete
  (PR #588, migration 103 — confirmar aplicação); provedor pago de
  mapas/tráfego continua gate de gasto, não ativado.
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
  validação de faixas e auditoria antes/depois; migration 091 aplicada em
  produção em 2026-12-11. A Central ainda deriva pendências **só da
  Frota**; expansão multi-domínio é a próxima fatia
  (`docs/PLANEJAMENTO_CENTRAL_PENDENCIAS.md`).

## 6. Reforma Tributária — preparo para jan/2027 (2026-12-12)

Página Financeiro → Tributação (`/financeiro/reforma-tributaria`, renomeada no PR #590):
perfil fiscal da empresa (regime, CNAE, UF/município, documentos que
emite), parâmetros tributários editáveis por vigência (referência CBS
2027 do TCU, IBS 2029+, carga atual, créditos, split payment), simulador
de impacto no frete/margem rotulado como estimativa, calendário/alertas
da transição com fontes oficiais e destaque CBS/IBS preparado para
CT-e/MDF-e/NF-e **sem emitir nada** (gate fiscal/homologação fechado).
Backend `/fiscal/reforma-tributaria` com permissões `finance.tax.view` /
`finance.tax.manage`, auditoria antes/depois e notificação aos
administradores; migration 096 aditiva com fallback pré-migration
(leitura/simulador funcionam, escrita 503). Detalhes, cronograma, lacunas
e fontes: `docs/REFORMA_TRIBUTARIA_2027.md`.

## 6b. Estrutura Operacional e Observabilidade (2026-12-13)

- **Estrutura Operacional (etapa 4)**: filial com CNPJ validado, endereço/
  CEP nativo/responsável, centro de custo ligável a unidade ou empresa e
  setup guiado (PR #577, migration 101, validada em produção). Enforcement
  de escopo e páginas dos gerentes por escopo seguem com piloto
  multi-filial.
- **Observabilidade Fase 1 (Ver)**: incidentes 5xx/exceção/lentidão em
  `system_incidents` (migration 102), painel Saúde da Operação exclusivo
  do super-admin com detalhe/agrupamento por fingerprint e
  resolver/reabrir auditado (PRs #580/#584/#589). Alerta por e-mail é
  fail-closed e depende de configuração no Railway; backup ainda sem
  sinal automático no painel. Fases 2–4 em `docs/OBSERVABILIDADE_FASE1.md`.

## 7. Planejamento restante (só o que falta)

O mapa único de frentes — ordem de macrofrentes, dependências, gates,
critérios de pronto e estado produção x planejado — vive em
`docs/PLANEJAMENTO_COMPLETO.md` (atualizado em 2026-12-13). Resumo da
fila: fechar o aberto (validação visual, migration 103, restore do
backup, alerta de observabilidade) → páginas por perfil etapas 5–7 →
fluxo de frete ponta a ponta (portal Embarcador) →
Estrutura Operacional/filiais → rede de parceiras/transbordo → fiscal
CT-e/MDF-e/CIOT após homologação → documentos de motoristas e alertas →
importação/OCR/IA → aparelho físico e limpeza de tenants de teste.
Detalhe de cada frente no documento próprio linkado no planejamento.

## 8. Como manter este documento

Ao fechar cada macrofrente: atualizar esta estrutura, o roadmap/ledger e
os planejamentos afetados; remover do planejamento o que foi concluído;
registrar evidência (PR/merge, testes, produção, validação visual).
Documento desatualizado é defeito.
