# Helpers legados `empresa_id()` / `is_super_admin()` — migration 152 (preparada, não aplicada)

Frente A das complementações da auditoria (2026-12-27). PR sem merge;
aplicação é gate de Jordão. **EXECUTE de `authenticated` não é revogado.**

## Confirmado × reconstrução

| Item | Estado |
|---|---|
| `empresa_id()` usada por 4 policies de `configuracoes`; `is_super_admin()` por 1 | confirmado (leitura viva de Jordão, 2026-12-27) |
| Assinatura sem argumentos; `search_path=public, pg_catalog`; EXECUTE authenticated+service_role, sem PUBLIC/anon | confirmado (migration 083) |
| SECURITY DEFINER legadas pré-015, sem `CREATE FUNCTION` no repo | confirmado (auditoria itens 2–3) |
| Corpo `SELECT empresa_id FROM usuarios WHERE id = auth.uid()` / retorno `uuid` | **reconstrução** do uso + equivalência com `rls_empresa_id()` (015) |
| Corpo `COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false)` / retorno `boolean` | **reconstrução** idem, × `rls_is_super_admin()` |
| Critério de superadmin legado | **não confirmado**: pode ser a coluna `usuarios.is_super_admin` (como `rls_*`), `tipo='super_admin'`, ou ambos |

## Equivalência e diferença de critério

Na reconstrução, os legados são semanticamente idênticos aos canônicos
`rls_*` (provado em PG isolado para admin A, usuário B, super, sem empresa,
uid inexistente e NULL). Se o critério vivo de `is_super_admin()` divergir
(ex.: `tipo='super_admin'` sem a coluna, ou OR dos dois), ele **não** é
equivalente a `rls_is_super_admin()` e unificar os helpers mudaria quem é
super nas policies de `configuracoes` — por isso a 152 não substitui corpo
existente e o pré-voo compara a definição viva antes de qualquer aplicação.
Unificação futura (trocar policies p/ `rls_*` e aposentar legados) só depois
dessa leitura, em migration própria.

## Pré-voo (somente leitura, arquivar datado)

Queries no cabeçalho da migration. Gate: definição viva divergente da
reconstrução ⇒ corrigir a migration para a definição real e re-revisar;
nunca aplicar a reconstrução por cima.

## Comportamento da migration

- Função existente (produção): corpo preservado; só reafirma
  `search_path`/grants da 083. Retorno divergente de uuid/boolean aborta.
- Função ausente (ambiente novo/restore): cria a partir da reconstrução.
- Idempotente. Rollback: nenhum se já existiam; `DROP FUNCTION` só em
  ambiente onde a 152 as criou e nenhuma policy as referencia.

## Evidência

`backend/tests-pg/migration152_helpers_legados.pgtest.mjs` (PG isolado):
criação+contrato, equivalência × `rls_*`, regressão das 5 policies
reconstruídas de `configuracoes` (4 tenant com `empresa_id()` + 1 super com
`is_super_admin()`; A×B×super×sem-empresa×anon), preservação de corpo
divergente sentinela. Ressalva: policies/corpos do teste são reconstrução
do uso confirmado, não das expressões vivas.
