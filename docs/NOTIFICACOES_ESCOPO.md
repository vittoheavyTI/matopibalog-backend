# Escopo de notificações — plataforma × empresa (2026-12-14)

Pedido de Jordão: tudo dos clientes aparecia no super-admin e lotaria a
caixa. Regra implantada: **super-admin recebe visão da plataforma**
(incidente/Saúde da Operação, escalonado, SLA estourando, ação do dono);
**operacional de cliente fica na empresa**, com resumo/agrupamento e
filtros, sem spam. Cliente só vê a própria empresa. Nada foi apagado:
o que sai da visão padrão continua acessível por filtro.

## Inventário antes × agora

| Superfície | Antes | Agora |
| --- | --- | --- |
| Fan-out `criarParaEmpresa` | Super-admin que fosse admin de uma empresa recebia todo o operacional dela (com bypass de permissão) na caixa e no push | Operacional não vai ao super-admin; só categoria `plataforma` (incidente, `metadata.escalado/sla_estourado/acao_super_admin/escopo=plataforma`, tipos de plataforma). Empresa recebe igual, por permissão efetiva, autor excluído, dedupe mantido |
| Caixa do super-admin (`GET /notificacoes`) | Todas as notificações da própria conta, operacional legado misturado | Padrão `escopo=plataforma`; `?escopo=operacional\|todos` resgata o resto; `?tipo=` e `?q=` (sem acento/caixa) filtram |
| Sino (contagem) | Linhas não lidas (operacional + repetições por admin inflavam) | Grupos não lidos no mesmo escopo da listagem |
| Feed da empresa impersonada | 1 linha por admin para o mesmo evento (frete = N linhas iguais) | Agrupado por empresa+tipo+entidade+texto, com `agrupadas`/`nao_lidas_agrupadas`; eventos distintos nunca fundem |
| Cliente/gestor/motorista | Só as próprias (`usuario_id`), incidente oculto | Igual, + agrupamento/filtros; escopo padrão `empresa` |
| Saúde da Operação (lote 0) | Já fechada em main: menu só no grupo super, rota `SuperAdminRoute`, API `somenteSuperAdmin`, trava na origem em `criarNotificacao`, incidente oculto na listagem/contagem do cliente e do feed impersonado | Conferido e coberto por teste novo (feed impersonado não vaza incidente). Gestor com `company.settings.manage` não acessa |
| Página Notificações (super) | Lista única sem filtro | Chips Plataforma / Operacional de clientes / Todas + busca; selo de categoria e de ocorrências agrupadas |

## Classificação (`backend/services/notificacaoEscopo.js`)

- `plataforma`: `metadata.modulo=observabilidade`, link `/saude-operacao`,
  `metadata.escopo/categoria=plataforma`, `escalado`, `sla_estourado`,
  `acao_super_admin`, tipos `sistema/incidente/nova_empresa/
  empresa_cadastrada/suporte_escalado/sla_*`, prefixos `plataforma_/
  assinatura_/incidente`.
- `operacional`: todo o resto (frete, lançamento, ePOD, ocorrência, frota,
  pendência, comissão, conta vinculada, estrutura, dashboard, reforma
  tributária, inadimplência da fatura do cliente).
- Toda notificação nova nasce com `metadata.categoria` carimbada na origem
  (`criarNotificacao`), para auditoria/filtro futuro sem reclassificar.
- Para escalar algo ao dono no futuro (ex.: SLA de pendência estourando,
  suporte escalado), o chamador marca `metadata: { escalado: true }` ou
  `{ sla_estourado: true }` — sem sistema novo, reaproveitando dedupe,
  Central de Pendências/SLA e Saúde existentes.

## Coordenação com frentes em andamento

- Base: main `2834f4f` (#624). Não toca arquivos do lote 1 Empresas
  (PR #626), da latência de login (PR #625, inclui o dropdown do sino) nem
  de PDFs/Relatórios/Auditoria/Torre.
- Dropdown do sino não foi alterado: ele consome a mesma API e já herda
  escopo padrão + contagem agrupada. Na empresa impersonada continua
  somente-leitura (não marca leitura dos clientes).
- `docs/agents/AGENTS.md` não foi tocado para não conflitar com #625/#626;
  incorporar esta regra lá no fechamento da fila.

## Checklist visual (validação de Jordão)

1. Super-admin sem empresa selecionada: sino e página Notificações mostram
   só plataforma (incidente/Saúde, escalonados); operacional antigo some
   do padrão e reaparece no chip "Operacional de clientes".
2. Super-admin dentro de uma empresa (`empresa_id` na URL): sino mostra o
   feed da empresa agrupado (mesmo evento 1×, com contagem de ocorrências
   na página), sem incidente de Saúde.
3. Cliente/gestor: sino igual ao de antes, só da própria empresa, sem
   Saúde/incidente; motorista idem no app.
4. Novo frete/lançamento numa empresa: responsáveis da empresa recebem;
   super-admin não recebe push/caixa, salvo se marcado escalado/SLA.
