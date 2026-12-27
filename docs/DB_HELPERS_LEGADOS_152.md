# Helpers legados `empresa_id()` / `is_super_admin()` — migration 152 (preparada, não aplicada)

Frente A do complemento da auditoria (2026-12-27). PR #916 sem merge;
aplicação é gate de Jordão. **EXECUTE de `authenticated` não é revogado.**

## Correção desta rodada

A reconstrução anterior equivalia `is_super_admin()` a
`rls_is_super_admin()` (coluna booleana `usuarios.is_super_admin`). A
leitura viva E2 (2026-12-27, PostgreSQL 17.6) prova o contrário:

- `public.is_super_admin()` viva:
  `EXISTS (SELECT 1 FROM public.usuarios WHERE id = auth.uid() AND tipo = 'admin' AND empresa_id IS NULL)`;
- `public.rls_is_super_admin()` viva:
  `COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false)`.

Divergem nos dois sentidos: admin sem empresa com coluna `false` é
super pelo helper legado e não pelo `rls_*`; não-admin (ou admin com
empresa) com coluna `true` é super pelo `rls_*` e não pelo legado.
Unificar os helpers mudaria quem é super nas policies de
`configuracoes` — só com decisão própria, fora desta migration.
Aplicar a 152 em produção não mudaria o corpo vivo (ela não substitui
função existente); o risco corrigido era ambiente novo/restore nascer
com o critério errado.

## As 5 funções vivas (E2, campo a campo)

Todas: schema `public`, sem argumentos, `LANGUAGE sql`, `STABLE`,
`SECURITY DEFINER`, owner `postgres`, `search_path=public, pg_catalog`,
`strict=false`, paralelismo `u`, não retornam conjunto, sem ACL
implícita de PUBLIC, EXECUTE `anon=false`, `authenticated=true`,
`service_role=true`. ACL bruta das legadas:
`{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`
(nas `rls_*` a ordem service_role/authenticated inverte; mesmo conjunto).

| Função | Retorno | Corpo vivo (`prosrc`, CRLF no banco) |
|---|---|---|
| `empresa_id()` | `uuid` | `SELECT empresa_id FROM public.usuarios WHERE id = auth.uid();` |
| `is_super_admin()` | `boolean` | `SELECT EXISTS (SELECT 1 FROM public.usuarios WHERE id = auth.uid() AND tipo = 'admin' AND empresa_id IS NULL);` |
| `rls_empresa_id()` | `uuid` | `SELECT empresa_id FROM usuarios WHERE id = auth.uid();` |
| `rls_is_company_admin()` | `boolean` | `SELECT COALESCE((SELECT tipo = 'admin' FROM usuarios WHERE id = auth.uid()), false);` |
| `rls_is_super_admin()` | `boolean` | `SELECT COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false);` |

`empresa_id()` ≡ `rls_empresa_id()` em comportamento (qualificação
`public.` a mais na legada, mesmo `search_path` fixo). A 152 versiona
só as duas legadas; as `rls_*` já estão na migration 015.

Ressalva de bytes: `definicao_sha256` do E2 **reproduz** do CSV quando
o parse preserva o CRLF do corpo (verificado localmente nas 5,
2026-12-27); normalizar CRLF→LF — Excel, editores, `git autocrlf`,
leitura em modo texto universal — muda o hash sem mudar a semântica.
Por isso a migration grava o corpo com LF (tokens idênticos) e a
conferência byte-preservante usa o pacote SELECT abaixo, não o CSV.

## Dependências: `configuracoes` (E2b/E2c)

6 policies PERMISSIVE para `authenticated`: `super_admin_tudo_configuracoes`
(ALL, `is_super_admin()` nos dois lados), as 4
`usuario_empresa_{select,insert,update,delete}_configuracoes`
(`empresa_id = empresa_id()`) e `Admin pode tudo em configuracoes`
(ALL, subquery `tipo='admin'`, `with_check` NULL — não chama helper).
Achado registrado, não corrigido aqui: por essa última, qualquer
`tipo='admin'`, mesmo vinculado a uma empresa, alcança todas as linhas
de `configuracoes`. Decisão de Jordão se isso é o desenho ou resíduo.

## Comportamento da migration

- Função existente (produção): corpo preservado **só se conferir** com
  o E2 (retorno, linguagem, SECURITY DEFINER, STABLE, strict/paralelismo
  e corpo com CRLF normalizado); só reafirma `search_path`/grants da
  083. Divergente aborta para revisão — nunca preserva em silêncio um
  critério outro, nem substitui o corpo vivo. Owner ≠ `postgres` gera
  WARNING (conferir no pré-voo).
- Função ausente (ambiente novo/restore): cria com o corpo vivo do E2
  (LF no lugar de CRLF; demais atributos idênticos, owner = quem aplica).
- Idempotente. Rollback: nenhum se já existiam; `DROP FUNCTION` só em
  ambiente onde a 152 as criou e nenhuma policy as referencia.

## Pré-voo byte-preservante (somente leitura)

Pacote SELECT com base64/hex de `pg_get_functiondef` e `prosrc`,
sha256 calculado no servidor e metadados completos das 5 funções:
arquivo datado da frente A em
`workspace/goals/matopiba-log-development/files/` (pacote SQL
2026-12-27), para Jordão/o pai executar no SQL Editor e arquivar a
saída. Gate: divergência × tabela acima ⇒ corrigir a migration e
re-revisar antes de aplicar; nunca aplicar por cima de critério outro.

## Evidência

`backend/tests-pg/migration152_helpers_legados.pgtest.mjs` (PG isolado):
atributos campo a campo × E2, critério vivo positivo/negativo com
divergência × `rls_is_super_admin()` nos dois sentidos, as 6 policies
literais de `configuracoes`, aborto por retorno/corpo divergente
(existente com corpo E2 em CRLF passa; sentinela aborta sem ser
substituída) e idempotência. Nada aqui prova produção: a fonte
viva é a exportação E2/E2b/E2c de 2026-12-27.
