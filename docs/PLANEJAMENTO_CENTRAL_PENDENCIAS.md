# Central de Pendências

Card flutuante discreto com contador de pendências abertas (vermelho quando há
SLA vencido) e painel lateral com todas as pendências juntas, sem bloquear o
trabalho do operador. Começa pela Frota e é extensível ao sistema inteiro.

## Como funciona (entregue na Frota)

- **Derivação, não duplicação**: as pendências nascem do estado real do
  domínio (ativo sem composição/motorista, composição sem motorista,
  manutenção aberta/agendada, documento vencido/vencendo). Resolver é a ação
  do domínio de origem; quando a causa some, a pendência some junto.
- **SLA padrão por tipo**: documento vencido vence no vencimento; manutenção
  aberta, 3 dias da abertura; ativo/composição sem vínculo, 7 dias; documento
  vencendo, na data de vencimento; manutenção agendada, na data agendada.
  Prioridade alta/média/baixa derivada do tipo e da proximidade.
- **Filtros**: Hoje / Semana / Mês / Todas (por SLA, incluindo vencidas) e
  prioridade.
- **Gestão por permissão**: quem tem `fleet.view` vê o card e o painel; quem
  tem `fleet.manage` pode **assumir** (responsável), **agendar a resolução**,
  **adiar com motivo obrigatório** e **retomar**. Sem permissão de gestão,
  só visualiza e resolve pelo fluxo de origem quando autorizado.
- **Persistência e auditoria**: estado em `pending_task_states` e trilha em
  `pending_task_events` (migration 090), genéricos por
  `(source, code, entity_id)`. Antes da migration, a central lista as
  pendências derivadas e avisa que assumir/agendar/adiar aguarda a 090.
- **Endpoints**: `GET /fleet/pendencias` (`fleet.view`) e
  `PATCH /fleet/pendencias/:key` (`fleet.manage`, ações
  `assume|unassign|schedule|snooze|resume|sla`).

## Expansão planejada

1. Outros domínios registram derivadores com a mesma forma
   (documentos de motoristas, fretes parados, aprovações, alertas de
   vencimento) e o card passa a ser global no layout, somando as fontes que
   o usuário tem permissão de ver/resolver.
2. SLA configurável por empresa/tipo e escalonamento (responsável → gestor →
   administrador) conforme `docs/PLANEJAMENTO_ALERTAS_VENCIMENTO.md`.
3. Notificação (painel/app) quando SLA vence ou pendência é atribuída, sem
   spam: um aviso por janela, agrupado por responsável.
4. Relatório de SLA: tempo médio de resolução, adiamentos e motivos mais
   frequentes, a partir de `pending_task_events`.
