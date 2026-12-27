# Default privileges seletivos (schema public) — migration 153 (preparada, não aplicada)

Frente A das complementações da auditoria (2026-12-27). PR separada da 152
(risco, gate e rollback distintos; numeração 152→153 declara a ordem de
aplicação). Sem merge, sem aplicação, nenhum privilégio vivo tocado.

**Decisão de Jordão (2026-12-27): A+C.** (A) convenção de extensão sempre
em `extensions` + (C) guard de CI e monitoramento por introspecção.
Alternativa B (revoke dos defaults de `supabase_admin`, schema ou global)
**não escolhida**: a sessão `postgres` não tem membership em
`supabase_admin` e não pode obtê-la (reservada à plataforma) — B só seria
executável via Supabase Support, com blast radius fora de `public` e
rollback/recuperação também dependentes do suporte. Isolado ≠ produção:
nenhum teste desta frente prova o estado vivo atual.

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
  Nuance: "preservado" é o grant **explícito** de `service_role`; se ele
  dependia do EXECUTE implícito via PUBLIC numa função futura de
  `postgres` (fora de `public`, sem default explícito), esse caminho
  fecha junto — função nova que o backend chama precisa de grant
  explícito a `service_role`, como já é o padrão das migrations.
- **Resíduo declarado (A+C):** aplicada pela sessão real (`postgres` sem
  membership em `supabase_admin`, fato vivo `__10` de 2026-12-27), a 153
  fecha o caminho `postgres` e **pula `supabase_admin` inteiro com
  WARNING** — nem o revoke só-schema dele acontece. Objeto futuro dele em
  `public` continua nascendo amplo (tabela/sequência ALL, função EXECUTE,
  p/ anon/authenticated/service_role/postgres). Hoje o resíduo é teórico:
  zero objetos dele em `public` no inventário vivo (164 tabelas, 118
  funções, 3 sequências, 587 índices — todos `postgres`; views/matviews/
  types não inventariados). O vetor real é extensão instalada em `public`
  (a maioria das extensões é criada como `supabase_admin` mesmo rodando
  como `postgres`; serviços Auth/Storage/Realtime usam schemas próprios).
  A+C ataca o vetor (prevenção) e detecta o nascimento (monitoramento);
  **não remedia**: REVOKE de não-dono em objeto dele é WARNING no-op e
  `SET SCHEMA` mantém a ACL — remediação exigiria dono/suporte (B).

## A+C — convenção, guard de CI e monitoramento

**A — convenção obrigatória** em migration/SQL novo:

```sql
CREATE SCHEMA IF NOT EXISTS extensions; -- no-op no Supabase (já existe)
CREATE EXTENSION IF NOT EXISTS <nome> WITH SCHEMA extensions;
```

Em `extensions`, o default de `supabase_admin` concede só a `postgres`
(com grant option; E3 vivo) — tabela/sequência nascem sem anon/
authenticated e fora da Data API. Resíduo menor: função mantém EXECUTE a
PUBLIC implícito do PostgreSQL (sem regra global dele) e `service_role`
não recebe default lá — grant explícito por objeto se o backend precisar.
Nunca instalar extensão pelo Dashboard sem conferir o schema escolhido.
Legado: 26 migrations criam `pgcrypto` sem schema (014…136) e 4 já são
conformes (061 `pg_trgm`, 068/084/085 `pgcrypto`, WITH SCHEMA extensions).
O legado **não é reescrito** (histórico aplicado); em ambiente novo/
restore, pré-instalar a extensão em `extensions` antes de replayar o
legado, senão o primeiro `CREATE EXTENSION` sem schema a cria em `public`.

**C — guard de CI** `backend/tests/extensoesSchemaGuard.test.js` (roda no
backend-ci existente, `node --test tests/*.test.js`, sem workflow novo):
varre `backend/migrations/*.sql` + `backend/sql/*.sql` e falha o CI se
houver `CREATE EXTENSION` sem schema ou com schema ≠ `extensions`,
`ALTER EXTENSION ... SET SCHEMA public`, ou ocorrência além do legado
congelado (allowlist por arquivo+contagem; arquivo legado que some, muda
de contagem ou é corrigido exige atualizar a lista no mesmo PR). Exceção
(extensão não-relocável/schema próprio da plataforma) só com decisão
registrada de Jordão e entrada explícita no guard. O guard **não** enxerga
Dashboard/SQL Editor manual, DDL por concatenação de strings nem
instalação pela plataforma — e CI vermelho só bloqueia merge se a
proteção de branch o exigir (não verificado).

**C — monitoramento (detecção, somente leitura, fora do CI):** rodar no
pré-voo da 153, após qualquer instalação de extensão e na vigília
periódica; qualquer linha = resíduo materializado, escalar p/ decisão
(não tentar REVOKE como `postgres`: é no-op).

```sql
-- extensões fora de extensions/pg_catalog e objetos de supabase_admin em public
select e.extname, n.nspname as schema_extensao, pg_get_userbyid(e.extowner) as owner
from pg_extension e join pg_namespace n on n.oid = e.extnamespace
where n.nspname not in ('extensions','pg_catalog');
select 'relacao' as tipo, c.relname as objeto, c.relkind::text as detalhe
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and pg_get_userbyid(c.relowner) = 'supabase_admin'
union all
select 'funcao', p.proname, pg_get_function_identity_arguments(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and pg_get_userbyid(p.proowner) = 'supabase_admin'
union all
select 'tipo', t.typname, t.typtype::text
from pg_type t join pg_namespace n on n.oid = t.typnamespace
where n.nspname = 'public' and pg_get_userbyid(t.typowner) = 'supabase_admin'
  and t.typtype in ('e','d','r','m');
```

## Monitoramento agendado (desenho preparado, NÃO ativado)

Guard preparado em
`backend/scripts/reliability/monitor_supabase_admin_defaults.mjs`
(teste puro `backend/tests/monitorSupabaseAdminDefaults.test.js`).
Nada foi ativado: sem cron, sem workflow, sem secret, sem role nova e
**sem leitura de produção** — o script recusa host Supabase (exit 3)
salvo `MONITOR_153_PRODUCAO_AUTORIZADO=gate-jordao-153`, env que só pode
ser definida depois do gate abaixo. A env sozinha não é autorização.

**O que detecta** (uma coleta, transação `READ ONLY`, timeouts de
5s/1s, só catálogo): (1) objeto de `supabase_admin` em `public`
(relação/função/tipo) e extensão fora de `extensions`/`pg_catalog` —
crítico, resíduo materializado; (2) linhas de `pg_default_acl` dos
owners `postgres`/`supabase_admin` em `public`/global concedendo a
PUBLIC/anon/authenticated (via `aclexplode`, com grant option) —
default de `postgres` é crítico (pós-153, regressão), o de
`supabase_admin` é o resíduo declarado A+C (aviso); (3) drift: hash
SHA-256 canônico do retrato ≠ baseline arquivada
(`MONITOR_153_BASELINE_SHA256`). Retrato idêntico à baseline = estado
conhecido (inclusive pré-153), sem alerta repetido; baseline nunca
legitima objeto/extensão materializado. Exit 0 limpo/conhecido,
2 crítico/drift, 3 recusado/sem config. Saída JSON com hash, críticos,
avisos e retrato — sem segredo, sem dado de tabela.

**Frequência proposta:** diária + pós-evento (migration aplicada,
instalação de extensão, mudança no Dashboard). Nascimento só muda com
DDL; vigília de 15 min geraria custo/ruído sem ganho de detecção
proporcional. **Onde roda (decisão de Jordão):** recomendado começar na
vigília já existente do Jack (sem infra/custo novo, alerta no canal já
usado, dedupe pelo hash — silêncio se igual à baseline); alternativas
não escolhidas: cron no Railway (deploy/custo, gate), GitHub Actions
agendado (secret de produção no CI — não recomendado), `pg_cron` no
Supabase (extensão/DDL em produção + alerta externo difícil, gate).
**Alerta:** crítico/drift escala para Jordão com o retrato e o hash;
nunca remediar automaticamente (REVOKE de não-dono é no-op; remediação
é decisão B/suporte). Falha de coleta (rede/credencial) também alerta
— monitor cego não é monitor verde — com dedupe para não repetir o
mesmo erro a cada ciclo.

**Credencial (gate):** role dedicada só de leitura de catálogo, com
CONNECT e nenhum grant em tabela (catálogo é legível por qualquer
role); nunca `service_role`/`postgres`. Criar a role é DDL em produção
e guardar a senha no cofre é segredo — ambos gate de Jordão.
**Baseline (gate):** arquivar o hash do pré-voo datado antes da 153 e
re-arquivar após aplicá-la (defaults de `postgres` têm de sumir; os de
`supabase_admin` permanecem como aviso conhecido). Atualizar baseline
só com retrato revisado — nunca para silenciar alerta sem explicação.
**Ativação exige, nesta ordem:** Jordão aprova onde/frequência/canal →
role+cofre → baseline arquivada → teste de alerta com drift sintético
em isolado → ligar o agendamento. Até lá, o monitoramento é manual:
pré-voo da 153, pós-extensão e na vigília periódica, com as consultas
deste documento.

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

Somar ao pré-voo a consulta de monitoramento acima (`pg_extension` +
owners em `public` incl. views/matviews/types) — sem ela não está provado
onde `pgcrypto`/`pg_trgm` vivem hoje. A migration aborta se houver regra global de tabelas/sequências concedendo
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
Atenção: o pgtest concede membership local em `supabase_admin`, logo prova
a lógica com membership — **não** o comportamento da sessão de produção,
que pula esse owner com WARNING (reproduzido em PG isolado sem membership
na Frente B, 21/21; isolado ≠ produção).
`backend/tests/extensoesSchemaGuard.test.js`: casos sintéticos conforme/
não-conforme/ALTER + varredura do repo real contra o legado congelado.
