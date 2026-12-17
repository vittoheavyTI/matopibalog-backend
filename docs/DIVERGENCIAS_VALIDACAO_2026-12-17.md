# Divergências da validação — 2026-12-17

## Despesas: Centro de Relatórios × Histórico/Autônomos

Valores observados: R$ 18.423,50 × R$ 6.600,50 (diferença de
R$ 11.823,00). Causas, em ordem:

1. **Bug de período (corrigido):** `GET /abastecimentos` e `GET /vales`
   ignoravam `data_inicio`/`data_fim`; só `GET /despesas` filtrava. O
   Centro somava abastecimentos/vales aprovados/finalizados de qualquer
   data, enquanto o Histórico só conta lançamentos vinculados a frete
   finalizado do período. Os dois controllers agora recortam por `data`,
   igual a despesas.
2. **Escopo diferente (não é bug):** "Todas" no Centro é todas as
   empresas e os dois grupos (vinculados + autônomos); o recorte
   "autônomos" do Histórico é só esse grupo. Para comparar, usar o mesmo
   grupo/empresa nos dois.
3. **Regra de inclusão diferente (não é bug):** o Centro soma
   lançamentos aprovados/finalizados do período (inclusive de frete
   ativo, fora frete cancelado); o Histórico soma só os vinculados a
   frete finalizado do período, por motorista no escopo. Mesmo com o
   período corrigido, os totais só batem quando não há lançamento de
   frete ativo/órfão no período.

## Torre: período dezembro, todas as empresas, 0 viagens

Bug de escopo (corrigido): a Torre do super-admin em "todas as
empresas" monta escopo `SUPER_ALL` com `authorized_empresa_ids`, mas
`aplicarEscopoOperacionalQuery` não tratava esse modo e caía no filtro
`unidade_operacional_id = 00000000-…`, zerando qualquer período —
inclusive o frete E2E finalizado em 17/12/2026. `SUPER_ALL` agora
recorta só pelas empresas autorizadas, como `SUPER_ADMIN`/`GLOBAL`.

## POD ausente no detalhe/relatório

- Relatório de fechamento: a API buscava colunas inexistentes do
  `frete_epod` (`entregue_em`/`recebedor_nome`) e o erro era ignorado,
  então `epod` vinha sempre nulo no PDF. Corrigido no PR #752
  (`comprovado_em`/`recebido_por`); o PDF já tinha a seção e passa a
  mostrar status, recebedor e data — ou "Nenhum registro" quando o
  frete realmente não tem POD (caso do frete E2E, que nunca registrou
  comprovação).
- Detalhe do Histórico de Fretes: não montava o componente de
  comprovação/ocorrências (só Fretes e Torre montavam). Agora o
  detalhe da viagem no Histórico mostra a comprovação de entrega com
  evidências e validação, igual às outras telas.
