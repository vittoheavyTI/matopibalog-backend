# Central de Pendências

Card flutuante discreto com contador de pendências abertas (vermelho quando há
SLA vencido) e painel lateral com todas as pendências juntas, sem bloquear o
trabalho do operador. Começa pela Frota e é extensível ao sistema inteiro.

## Como funciona (entregue na Frota)

- **Derivação, não duplicação**: as pendências nascem do estado real do
  domínio (ativo sem composição/motorista, composição sem motorista,
  manutenção aberta/agendada, documento vencido/vencendo). Resolver é a ação
  do domínio de origem; quando a causa some, a pendência some junto.
- **SLA configurável por empresa e tipo** (migration 091): na própria
  Central, botão **Prazos (SLA)** para quem tem `pendencias.sla.manage`
  (Administrador e Gerente de Frota no baseline; delegável por template/
  override). Editáveis: manutenção aberta (padrão 3 dias da abertura),
  ativo/composição sem vínculo (7 dias do cadastro), manutenção agendada
  (relação com a data agendada e prazo sem data), documento vencido
  (tolerância após o vencimento, padrão 0) e documento vencendo (janela de
  aviso padrão 30 dias, prioridade média a partir de 7 dias e SLA em relação
  ao vencimento). Sem configuração salva valem os padrões, idênticos ao
  comportamento anterior; prazo individual ajustado numa pendência continua
  prevalecendo sobre a regra da empresa. Cada alteração grava auditoria com
  antes/depois e autor em `pending_task_sla_setting_events`. Antes da
  migration 091 em produção, a leitura usa os padrões e salvar responde 503
  claro, sem derrubar a Central.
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
- **Endpoints**: `GET /fleet/pendencias` (`fleet.view`, inclui
  `sla_settings`), `PATCH /fleet/pendencias/:key` (`fleet.manage`, ações
  `assume|unassign|schedule|snooze|resume|sla`), `GET /fleet/pendencias/sla`
  (`fleet.view`) e `PUT /fleet/pendencias/sla` (`pendencias.sla.manage`).

## Expansão planejada

1. Outros domínios registram derivadores com a mesma forma
   (documentos de motoristas, fretes parados, aprovações, alertas de
   vencimento) e o card passa a ser global no layout, somando as fontes que
   o usuário tem permissão de ver/resolver.
2. Escalonamento de SLA (responsável → gestor → administrador) conforme
   `docs/PLANEJAMENTO_ALERTAS_VENCIMENTO.md`.
3. Notificação (painel/app) quando SLA vence ou pendência é atribuída, sem
   spam: um aviso por janela, agrupado por responsável.
4. Relatório de SLA: tempo médio de resolução, adiamentos e motivos mais
   frequentes, a partir de `pending_task_events`.

## Gerenciamento por setor/gestor — agendado (decisão de Jordão, 2026-12-14)

Não implantado nesta etapa; desenho para a macrofrente seguinte:

- Cada tipo de pendência tem **setor dono** e **perfil responsável por
  receber e liberar** (ex.: CNH vencida → setor de documentos/RH
  operacional; quem confere o documento novo é quem libera). O sistema
  identifica a área e encaminha direto ao setor/profissional, sem o
  usuário precisar caçar o responsável.
- **Gestor responsável** por gerenciar a Central da empresa: atribuir
  responsabilidade, transferir entre setores/profissionais, acompanhar
  SLA e **gerir os prazos de SLA que aparecem para os usuários**
  (hoje `pendencias.sla.manage` já está no baseline do Gestor,
  Administrador e gerentes — consolidar/restringir no gestor faz parte
  deste desenho, sem retirar de quem opera até a transição).
- Acesso do gestor: a Central atual **mais subpágina/seletor de
  gerenciamento** (visão por setor, fila sem responsável, carga por
  profissional, SLA por setor), reaproveitando a fila de tickets como
  padrão visual.
- **Conexão usuários↔gestores**: vínculo explícito de quem responde a
  quem (por setor/unidade), para escalonamento responsável → gestor →
  administrador e notificação só a quem precisa agir.
- Liberação com trava (já na parte do usuário): pendência real só sai
  quando o setor responsável confere e libera no fluxo de origem;
  registrar quem liberou, quando e com base em quê (auditoria §12).
- Sugestões: regra de roteamento editável pelo gestor por tipo de
  pendência (setor + perfil + SLA), fila "sem responsável" com alerta
  ao gestor, transferência com motivo obrigatório e histórico, e
  relatório de liberação por setor/profissional.
