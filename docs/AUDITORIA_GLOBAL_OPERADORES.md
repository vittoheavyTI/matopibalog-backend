# Auditoria global de operadores — cobertura e lacunas

Regra do proprietário (2026-12-11): tudo que for atribuído, criado,
excluído ou qualquer outra ação feita por operadores dentro do sistema
precisa estar disponível para conferência em relatório e auditoria, com
todos os detalhes necessários. Regra registrada em
`docs/agents/AGENTS.md` §12.

## O que já existia (auditoria de cobertura)

| Área | Trilha existente | Limite |
|---|---|---|
| Auth/sessões | `auth_event_audit` (quem, resultado, motivo, `ip_hash`, user-agent) | Só autenticação |
| Fretes | envelope digital E3.8 + `fretes_financeiro_auditoria` (antes/depois, motivo) + agregação unificada de leitura (migration 085) | Só frete/financeiro |
| Lançamentos | auditoria append-only de despesas/abastecimentos/vales (070) | Só lançamentos |
| Permissões/escopo | `permission_change_events`, auditoria de escopo operacional (antes/depois) | Só permissão/escopo |
| Frota | histórico derivado de `created_by/updated_by` + `/fleet/audit` e `/fleet/report` | Sem antes/depois, sem IP, sem motivo em várias ações |
| Central de Pendências | `pending_task_events` (assumir/agendar/adiar/retomar com motivo) | Só pendências |
| Contratos/promoções/parceiros | eventos próprios por domínio | Fragmentado, sem relatório único |
| **Demais módulos** (admin/usuários, configurações, campanhas, dispatch, integrações, planos, portal etc.) | **sem trilha global** | **Lacuna prioritária** |

Conclusão: havia auditorias boas por domínio, mas nenhuma trilha global
de escrita nem relatório único de "quem fez o quê" na empresa.

## O que esta entrega implementa

- **Middleware global** `backend/middlewares/operatorAudit.js`: toda
  requisição de escrita (POST/PUT/PATCH/DELETE) fora de `/auth` gera
  registro em `public.operator_audit_events` (migration 092) com:
  quem (id, nome, papel, super-admin), quando (`created_at`), empresa,
  ação, módulo, entidade e id, método/rota, status e sucesso, motivo
  (do corpo ou do handler), antes/depois, payload e resposta
  sanitizados (senha/token sempre redigidos), IP, user-agent, IDs de
  correlação e duração.
- **Append-only**: RLS só permite SELECT para admin da própria empresa
  ou super-admin; escrita apenas pelo backend (service_role). Nenhuma
  policy de UPDATE/DELETE.
- **Fail-open**: se a migration ainda não foi aplicada ou o insert
  falhar, a operação do operador não é afetada (log único de aviso).
- **Relatório**: `GET /relatorios/auditoria-operadores` com permissão
  própria `audit.view` (Administrador/Gestor/gerentes no baseline —
  migration 106; `permissions.manage` aceita como transição pré-106),
  tenant-scoped, filtros
  `modulo/acao/ator/entidade_id/de/ate/resultado/limite/offset` com
  `total` real, `ate` só-data inclusivo e exportação `?formato=csv`
  com BOM e aviso de truncamento no teto de 500. Gerente sem
  `permissions.manage` só enxerga módulos operacionais (a trilha não
  guarda unidade/região; recorte por módulo é o limite vigente).
- **Tela**: Relatórios → Auditoria de Operadores
  (`/relatorios/auditoria-operadores`), com cards de métrica, filtros,
  paginação, PDF padronizado numerado e CSV. Super-admin escolhe a
  empresa; menu/rota/API na mesma permissão.
- **Antes/depois reais**: handler pode informar
  `req.auditContext = { entityType, entityId, action, reason, before, after }`.
  Sem isso, `before_snapshot` fica nulo e payload+resposta são a
  evidência — estado anterior nunca é inventado.

## Lacunas restantes (próximos passos, em ordem)

1. ~~Aplicar a migration 092~~ — aplicada em produção em 2026-12-11;
   validar o relatório com ação real de operador segue no checklist visual.
2. Enriquecer handlers críticos com `req.auditContext` antes/depois:
   usuários/permissões, configurações/SLA, frota (arquivar/cancelar),
   fretes (cancelar), financeiro/acerto, planos/contratação.
3. ~~Tela no painel~~ — entregue no lote 2 de 2026-12-14 (Relatórios →
   Auditoria de Operadores, `audit.view` substituindo
   `reports.operational.view`/`permissions.manage`, PDF padronizado e
   CSV). Restam aplicar as migrations 105 (login GitHub no Supabase) e
   depois 106 (`audit.view` + `drivers.view` do Financeiro); até lá
   `permissions.manage` segue aceita como transição.
4. Motivo obrigatório na UI para cancelar/arquivar/excluir onde ainda
   não é exigido, para o campo `reason` vir sempre preenchido.
5. Retenção/arquivamento da trilha (política de prazo + exportação
   fria) quando o volume crescer; nunca purge sem registro.

## Critério de fechamento de funcionalidade nova

A ação do operador aparece em `GET /relatorios/auditoria-operadores`
com quem/quando/motivo/antes/depois conferíveis. Se não aparece, a
funcionalidade não está pronta (§12).


## Atualização 2026-12-14 — PDFs, Relatórios e identidade do gerador

Auditoria pedida por Jordão concluiu: empresa sem logo caía na logo global
Matopiba no PDF e nenhum PDF registrava quem gerou; Relatórios quebrava
para o perfil Financeiro, imprimia período errado em Mensal/Anual e não
tinha tela de auditoria nem item no menu do super-admin. Regra vigente:
PDF sai com dados/logo da empresa de quem gera; identidade do super-admin
só quando ele gera; todo PDF registra gerador, data/hora e filtros/período.
Correção entregue no lote 2 (branding na fonte única, tela Auditoria de
Operadores, `audit.view`, migration 106 após a 105). Estado detalhado em
`docs/agents/AGENTS.md` §29.

## Atualização 2026-12-14 — modo de trabalho registrado (lotes 3+4)

Assumir o trabalho de uma empresa pela subpágina
(`POST /painel-admin/empresas/:id/modo-trabalho`, só super-admin) grava
`modo_trabalho_assumido` na auditoria global (empresa, autor, quando) e
notifica quem tem `company.settings.manage` na conta, excluindo o autor,
com dedupe de 1 minuto contra duplo clique. Não concede permissão nem
troca identidade: a aba nova usa a mesma sessão do super-admin. Estado
detalhado em `docs/agents/AGENTS.md` §30.
