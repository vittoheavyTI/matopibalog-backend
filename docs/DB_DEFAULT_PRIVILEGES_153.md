# Default privileges seletivos (schema public) — migration 153 (preparada, não aplicada)

Frente A das complementações da auditoria (2026-12-27). PR separada da 152
(risco, gate e rollback distintos; numeração 152→153 declara a ordem de
aplicação). Sem merge, sem aplicação, nenhum privilégio vivo tocado.

## Fatos e escopo

- Vivo (Jordão, 2026-12-27): `postgres` concede SELECT automático em
  tabelas futuras de `public` a anon/authenticated; `supabase_admin` tem
  privilégios amplos de nascimento em tabelas/sequências/funções.
- Correção: revogar nascimento p/ PUBLIC/anon/authenticated **só em
  `public`**, owners `postgres`+`supabase_admin`, tabelas/sequências/
  funções. **`service_role` preservado** (nem revogado nem concedido).
  Nenhum schema interno tocado. Objetos existentes inalterados (a 150 já
  tratou a fotografia). Types/domains fora do escopo.
- **Desvio técnico provado (funções, owner postgres):** regra só-schema não
  fecha função nova — sem regra global ela nasce com EXECUTE a PUBLIC pelo
  padrão do PostgreSQL e o `REVOKE IN SCHEMA public` não remove o implícito
  (entrada de schema nasce vazia e soma ao global/implícito; grant global
  também soma ao de schema). Provado em PG isolado na Frente A. Por isso a
  153 revoga EXECUTE de funções de PUBLIC/anon/authenticated também na
  regra **global do owner postgres** (via das migrations manuais). **Efeito
  global declarado:** fora de `public`, função futura criada por `postgres`
  em qualquer outro schema também nasce sem EXECUTE p/ PUBLIC/anon/
  authenticated; `service_role` intocado. Quem precisar de EXECUTE público
  numa função futura de `postgres` concede explicitamente por objeto.
- **Resíduo declarado, decisão pendente de Jordão:** para `supabase_admin`
  não há revoke global (blast radius na plataforma). Função criada por
  `supabase_admin` em `public` perde os grants explícitos
  anon/authenticated, mas ainda nasce com EXECUTE a PUBLIC — a 153, sozinha,
  **não fecha** esse nascimento. Opções p/ Jordão: (a) aceitar + controle compensatório
  (REVOKE explícito por função nas migrations + introspecção recorrente de
  `pg_default_acl`/grants novos); (b) autorizar revoke global de funções
  também p/ `supabase_admin` em janela própria, ciente de funções internas
  futuras da plataforma; (c) guard de CI pós-migration (decisão de
  out/2026 sem evidência de implementação no repo). Recomendação: (a)+(c)
  agora, (b) só com evidência de objeto de plataforma nascendo em `public`.

## Pré-voo (somente leitura, arquivar datado)

```sql
select pg_get_userbyid(d.defaclrole) as owner,
       coalesce(n.nspname,'(global)') as escopo, d.defaclobjtype,
       d.defaclacl::text
from pg_default_acl d
left join pg_namespace n on n.oid = d.defaclnamespace
where pg_get_userbyid(d.defaclrole) in ('postgres','supabase_admin')
order by 1,2,3;
select current_user,
       pg_has_role(current_user,'supabase_admin','member') as membro_supabase_admin;
```

A migration aborta se houver regra global de tabelas/sequências concedendo
a PUBLIC/anon/authenticated (só-schema não venceria) e emite WARNING se a
sessão não puder alterar a regra de `supabase_admin` (resíduo registrado,
nunca contornado). Pós-checagem embutida relê as regras de `public`.

**WARNING não é prova de correção.** WARNING de membership (sessão sem
membership em `supabase_admin`), de role inexistente ou de sessão que não é
`postgres`/membro significa que os default privileges **daquele owner não
foram alterados** — a correção ficou parcial e o resíduo segue aberto. A
pós-checagem embutida só cobre os owners que a sessão pode alterar; ela não
valida o owner pulado. Fechar o resíduo exige reaplicar com sessão membro
daquele owner e reler `pg_default_acl` (pré-voo) conferindo a regra dele.
Sucesso da migration com WARNING nunca deve ser relatado como "defaults de
`supabase_admin` corrigidos".

## Rollback (gerado do pré-voo, nunca presumido)

Gerar os comandos a partir do inventário arquivado — um `GRANT` por
owner/tipo/grantee com os privilégios exatos:

```sql
select format(
  'alter default privileges for role %I in schema public grant %s on %s to %s;',
  pg_get_userbyid(d.defaclrole),
  string_agg(distinct a.privilege_type, ', '),
  case d.defaclobjtype when 'r' then 'tables'
                       when 'S' then 'sequences'
                       when 'f' then 'functions' end,
  case when a.grantee = 0 then 'public'
       else pg_get_userbyid(a.grantee) end) as comando_rollback
from pg_default_acl d
join pg_namespace n on n.oid = d.defaclnamespace and n.nspname = 'public'
cross join aclexplode(d.defaclacl) a
where pg_get_userbyid(d.defaclrole) in ('postgres','supabase_admin')
  and (a.grantee = 0
       or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
group by d.defaclrole, d.defaclobjtype, a.grantee
order by 1;
-- + se o pré-voo mostrar EXECUTE global de funções p/ PUBLIC (postgres):
-- alter default privileges for role postgres
--   grant execute on functions to public;
```

Agrupamento explícito pelas colunas não agregadas (owner, tipo, grantee):
`group by 1` é inválido aqui porque a primeira expressão contém
`string_agg` (o PostgreSQL recusa agregado no GROUP BY — reproduzido e
corrigido em 2026-12-27, com geração **e execução** dos comandos gerados
testadas em PostgreSQL isolado no pgtest da 153, que extrai esta consulta
deste documento). A geradora cobre só as regras explícitas de `public`
p/ PUBLIC/anon/authenticated (`service_role` não é tocado pela migration,
logo não entra no rollback) e não preserva `WITH GRANT OPTION`
(`aclexplode.is_grantable`) — conferir no pré-voo e acrescentar
manualmente se existir. Executar o rollback exige a mesma membership nos
owners; sem ela, o comando falha/não restaura aquele owner (WARNING ou
erro nunca é prova de restauração). Regra global de tabelas/sequências não
precisa de rollback: se existisse concedendo a PUBLIC/anon/authenticated,
a migration teria abortado antes de alterar qualquer coisa.

Mínimo confirmado a restaurar: SELECT em tabelas futuras p/ anon e
authenticated na regra de `postgres` em `public`. Rollback só afeta
nascimento futuro, nunca objetos existentes.

## Evidência

`backend/tests-pg/migration153_default_privileges.pgtest.mjs` (PG isolado):
simula o nascimento vigente dos dois owners + schema interno; prova tabela/
sequência/função de `postgres` fechadas com `service_role` preservado,
tabela/sequência de `supabase_admin` fechadas, resíduo PUBLIC da função
`supabase_admin` medido, schema interno intacto, existente inalterado,
geração do rollback pela consulta deste documento (extraída do próprio
doc, sem cópia divergente) **e execução** dos comandos gerados restaurando
o nascimento anterior dos dois owners, e reaplicar fecha (idempotente).
