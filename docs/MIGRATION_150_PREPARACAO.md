# PR-2 — Migration 150: preparação (PR #911 criada, NÃO aplicada)
2026-12-24, revisão 3. Base: main pós-PR #910 (`73546c9c`); PR #911 criada com 3 arquivos (migration 150, linha no livro-razão e este documento), sem merge e sem aplicação. Introspecção viva somente leitura de 24/12. Correções incorporadas: inventário de ACL efetiva (incl. implícita/PUBLIC), PUBLIC em tabelas/sequences, default privileges globais × por schema (fora da 150, R3.3), rollback com grantor validado em ambiente isolado, matriz com evidência reproduzível. Aplicação em produção segue gate separado de Jordão.

**Implementação na PR #911 (correções da revisão do SQL):** a migration não contém hashes gravados nem comandos gerados à mão — ela (1) recalcula os 7 conjuntos canônicos e compara com os hashes aprovados fornecidos na sessão (`set matopiba.m150_hash_*`, fail-closed sem eles), (2) gera as revogações seletivas do catálogo na própria transação (só privilégio explícito existente; EXECUTE implícito de função é a exceção intencional), incluindo `planos` pela regra geral (sem exceção), grants de coluna e CREATE no schema, (3) trata `ensure_*`/helpers seletivamente por assinatura, preservando grant existente de `service_role`/`authenticated` e seu grantor, e (4) verifica o resultado exato, os conjuntos intocados (policies/defaults/roles) e o hash do estado final projetado. O advisory lock coordena só sessões que o adquiram e não impede DDL concorrente de terceiros — a janela com pausa de DDL continua exigida.

## 1. Pré-voo: inventário completo de ACL efetiva (somente leitura)
O erro da revisão 1: filtrar `relacl IS NOT NULL` omite objetos com ACL nula, que usam o padrão do PostgreSQL (tabelas/sequences: só o dono; funções: EXECUTE a PUBLIC; schema: USAGE a PUBLIC). O inventário correto usa `acldefault()` e registra também a ACL bruta e o dono:
```sql
-- Tabelas, particionadas, sequences, views (public)
select n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) as owner,
       c.relacl is null as acl_implicita, c.relacl::text as acl_bruta,
       (aclexplode(coalesce(c.relacl,
          acldefault((case c.relkind when 'S' then 'S' else 'r' end)::"char", c.relowner)))).*
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind in ('r','p','S','v','m');
-- Funções (todas, com assinatura completa e SECURITY DEFINER)
select p.proname, pg_get_function_identity_arguments(p.oid) as assinatura,
       p.prosecdef, pg_get_userbyid(p.proowner) as owner,
       p.proacl is null as acl_implicita, p.proacl::text as acl_bruta,
       (aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))).*
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public';
-- Schema
select nspname, pg_get_userbyid(nspowner) as owner, nspacl is null as acl_implicita,
       nspacl::text, (aclexplode(coalesce(nspacl, acldefault('n', nspowner)))).*
from pg_namespace where nspname='public';
-- Default privileges: globais (defaclnamespace=0) E por schema, com dono da regra
select pg_get_userbyid(d.defaclrole) as role_dona,
       coalesce(n.nspname,'(global)') as escopo, d.defaclobjtype, d.defaclacl::text,
       (aclexplode(d.defaclacl)).*
from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace;
-- Roles: atributos e herança/memberships relevantes
select rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
       rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil, rolconfig
from pg_roles; -- TODAS as roles: é o universo do hash de roles
select pg_get_userbyid(member) as membro, pg_get_userbyid(roleid) as herda_de,
       admin_option, inherit_option, set_option from pg_auth_members;
-- Policies/RLS/FORCE (provar que não mudam) e colunas com grant próprio
select tablename, policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname='public';
select relname, relrowsecurity, relforcerowsecurity from pg_class c
join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relkind in ('r','p');
-- Colunas pelo catálogo (information_schema filtra pelas roles da sessão):
select c.relname, att.attname, att.attacl is null as acl_implicita,
       (aclexplode(att.attacl)).*
from pg_attribute att join pg_class c on c.oid=att.attrelid
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and att.attnum>0 and not att.attisdropped;
```
**Roteiro de geração dos 8 hashes (obrigatório, mesmas consultas/settings):** em sessão somente leitura com `set search_path = pg_catalog, public; set timezone = 'UTC'; set datestyle = 'ISO, YMD';`, criar as funções `pg_temp.m150_hash_*` copiadas verbatim da migration e registrar os 7 hashes pré; o hash pós só nasce aplicando a migration no ambiente isolado fiel (mesmo executor aprovado, `set matopiba.m150_executor = '<role>'`) e lendo `pg_temp.m150_hash_pos()` do estado resultante — nunca por projeção manual. Hash divergente entre pré-voo e guarda = novo inventário aprovado, sem ajuste na janela.
Notas: `grantee=0` em `aclexplode` = PUBLIC (inclui o implícito de funções com `proacl` nulo). Arquivar a saída completa datada fora do repo; sem inventário arquivado = não aplicar. A introspecção de 24/12 não achou grant a PUBLIC em tabelas e achou 0 grants de coluna — o pré-voo precisa reconfirmar incluindo sequences e ACL implícita.

## 2. SQL proposto (gerado do inventário, não genérico)
Princípio novo: a migration **não** usa `REVOKE ... ON ALL TABLES` cego, porque revogar de quem não tem grant materializa ACL explícita onde ela era nula e o rollback deixaria de ser exato. Em vez disso:
1. Do inventário, gerar comandos explícitos só onde existe privilégio efetivo de `PUBLIC`, `anon` ou `authenticated`:
   - tabelas (incl. `planos`): `revoke <privilégios existentes> on public.<tabela> from public, anon, authenticated;`
   - `planos`: regra geral, sem exceção — inventário de consumidores (2026-12-24) não encontrou acesso direto: catálogo público via backend `service_role` (`GET /planos/publicos`), painel só Auth, app sem acesso direto. Revogar também o SELECT de PUBLIC/anon/authenticated.
   - sequences: `revoke <existentes> on sequence public.<seq> from public, anon, authenticated;`
   - `ensure_*` (assinaturas do §4): `revoke execute on function ... from public, anon, authenticated;` + `grant execute ... to service_role;` só se o inventário mostrar que `service_role` ainda não tem.
   - schema: `revoke create on schema public from public, anon, authenticated;` (USAGE permanece: necessário a helpers/objetos via backend; `planos` não é acesso direto).
2. Guarda na própria migration: bloco `DO` inicial que aborta (`raise exception`) se encontrar qualquer grant efetivo a PUBLIC/anon/authenticated fora do conjunto inventariado — protege contra divergência entre inventário e janela de aplicação.
3. Bloco `DO` final de verificação: aborta se restar DML efetivo de PUBLIC/anon/authenticated sem exceção, ou EXECUTE anon/authenticated nas `ensure_*`.
Escopo declarado: só schema `public`; schemas gerenciados (`auth`, `storage`, `extensions`, `graphql_public`) e USAGE implícito de types ficam fora — a migration não alega zero acesso direto fora de `public`, e grant explícito em type/domain de `public` faz a guarda abortar. Não tocados: policies, RLS/FORCE, 5 helpers RLS (`empresa_id`, `is_super_admin`, `rls_empresa_id`, `rls_is_company_admin`, `rls_is_super_admin` — EXECUTE de `authenticated` é dependência das policies, reconfirmar no inventário), grants de `service_role`/`postgres`.

## 3. Default privileges: global × schema (correção P0)
Fatos a confirmar no inventário: regras de `supabase_admin` em `public` concedem tudo a anon/authenticated em tabelas/sequences novas e EXECUTE em funções novas; além disso, função nova sem regra aplicável nasce com EXECUTE a PUBLIC pelo padrão do PostgreSQL — revogar só de anon/authenticated, ou só no schema, não fecha isso para outros schemas nem para a regra global.
Proposta, em ordem, cada tentativa registrada com resultado (exige membership na role dona da regra; sem privilégio, **não contornar**):
```sql
-- Global (sem IN SCHEMA): fecha o padrão para qualquer schema
alter default privileges for role supabase_admin revoke execute on functions from public, anon, authenticated;
alter default privileges for role supabase_admin revoke all on tables from public, anon, authenticated;
alter default privileges for role supabase_admin revoke all on sequences from public, anon, authenticated;
-- Por schema public (se a global falhar ou coexistir regra específica)
alter default privileges for role supabase_admin in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role supabase_admin in schema public revoke all on tables from public, anon, authenticated;
alter default privileges for role supabase_admin in schema public revoke all on sequences from public, anon, authenticated;
```
Verificação: reler `pg_default_acl` (global e schema) e, em ambiente isolado, criar tabela/sequence/função como a role e conferir a ACL de nascimento. Se não houver privilégio: risco residual documentado no livro-razão + controles compensatórios verificáveis — objeto novo só via migration como `postgres` (default restrito confirmado), introspecção recorrente na vigília alertando grant novo a PUBLIC/anon/authenticated sem exceção, pós-checagem de ACL registrada no livro a cada objeto novo. Regra operacional não substitui a verificação de ACL efetiva.

## 4. `ensure_*`: todas as assinaturas e chamador legítimo
Família completa no código (todas `(p_empresa_id uuid)`, chamador legítimo único: backend via `service_role` em `backend/services/permissions/permissionProvisioning.js`):
`ensure_permission_templates_for_empresa`, `ensure_baseline_template_permissions_for_empresa`, `ensure_operation_campaign_template_permissions_for_empresa`, `ensure_dispatch_v1_template_permissions_for_empresa`, `ensure_shipper_portal_template_permissions_for_empresa`, `ensure_shipper_portal_b_permissions_for_empresa`, `ensure_support_hierarchy_templates_for_empresa`, `ensure_gestor_template_for_empresa`, `ensure_comercial_template_for_empresa`.
Introspecção viva: só as duas últimas são executáveis por anon (PUBLIC explícito); as demais já estão restritas a `service_role`. Contagem viva fecha com 5 trigger functions: anon executava 7 funções (2 `ensure_*` + 5 restantes) e authenticated 12 (2 + 5 helpers + as mesmas 5) — compatível com 5 funções de trigger com EXECUTE implícito de PUBLIC, nomes/assinaturas a confirmar no pré-voo. A migration trata essa classe por tipo de retorno (`trigger`/`event_trigger`), sem lista de nomes: revoga EXECUTE de PUBLIC/anon/authenticated (chamada direta é impossível e o disparo não exige EXECUTE do usuário do DML, provado isolado), sem grant compensatório a `service_role` (grant explícito prévio dele permanece). Se as 5 restantes não forem trigger, a guarda aborta — fail-closed, sem revogação genérica. Pré-voo reconfirma por assinatura (overloads incluídos). Compatibilidade: criação de empresa nova em teste exercita o provisionamento inteiro antes/depois.

## 5. Rollback exato, incluindo grantor
Gerado do inventário do §1, nunca de grants presumidos:
- Para cada privilégio removido: `grant <priv> on <objeto> to <grantee> [with grant option];` agrupado por **grantor**, executado sob `set role <grantor>;` … `reset role;` quando a sessão puder assumir a role (superuser/membership). Sem isso, o `grantor` gravado seria o da sessão e a ACL restaurada não seria idêntica à original.
- Tabelas/sequences/colunas/schema com ACL implícita não são tocados na ida (§2: só privilégio explícito é revogado), logo não precisam de restauração nem de edição de catálogo. **Exceção real: funções.** `proacl` nulo significa EXECUTE a PUBLIC; fechar `ensure_*`/helpers exige REVOKE, que materializa `proacl` explícito. GRANT/REVOKE de rollback restaura os privilégios efetivos, mas **não** a representação nula — declarar isso "diff zero" redefinindo o critério está proibido. A restauração da representação exige o passo de normalização do §5.1.
- Default privileges alterados: rollback restaura as regras a partir do inventário (global e schema, com a mesma ressalva de membership).
- **Validação prévia obrigatória em ambiente isolado** (PostgreSQL descartável): reconstruir o estado do inventário, aplicar a migration, aplicar o rollback e comparar ACL efetiva objeto a objeto — dono, grantor, grantee (incl. PUBLIC), privilégio, grant option, ACL implícita × explícita e `pg_default_acl`. Diff zero é o critério; qualquer diferença residual (ex.: grantor não assumível) é declarada e vira decisão de gate, não surpresa.
- Critério de uso em produção: fluxo legítimo da matriz quebrar sem causa externa. Após rollback em produção, re-introspectar e comparar com o inventário (mesmo diff zero).

### 5.1 Normalização de `proacl` implícito no rollback (ressalva fechada no desenho, gate de permissão aberto)
Para cada função que o inventário registrou com `proacl IS NULL` e a migration tocou — `ensure_*`, helpers e trigger functions revogadas por tipo de retorno — o rollback gerado executa, nesta ordem e na mesma transação:
1. GRANT/REVOKE agrupados por grantor até a ACL efetiva ser exatamente o padrão da função (dono EXECUTE + PUBLIC EXECUTE, sem outros grantees e sem grant option além do dono);
2. normalização de catálogo **guardada por igualdade de conjuntos** (não por igualdade textual do array, cuja ordem difere): `update pg_proc set proacl = null` somente onde `aclexplode(proacl)` e `aclexplode(acldefault('f', proowner))` forem conjuntos idênticos (grantor, grantee, privilégio, grant option) — qualquer divergência faz o UPDATE afetar 0 linhas e o rollback aborta para revisão, nunca força;
3. conferência de `pg_shdepend`: GRANT/REVOKE mantêm dependências compartilhadas de ACL (`deptype='a'`); o UPDATE de catálogo não as limpa. Antes e depois da normalização, conferir que não resta linha `deptype='a'` da função para grantee diverso do dono (no caminho provado, revogar o grant criado na ida já remove a linha; qualquer resíduo aborta para revisão, sem delete manual presumido);
4. conferência final: hash de funções igual ao do inventário, incluindo a flag implícita × explícita.
Função originalmente explícita — mesmo que igual ao padrão — **nunca** é normalizada: a lista vem do inventário, não do estado pós-rollback.
**Gate de permissão (não presumir):** editar `pg_catalog.pg_proc` exige privilégio que dono comum não tem (provado em PostgreSQL isolado: dono não-superuser recebe `permission denied for table pg_proc`). O pré-voo da janela precisa registrar, somente leitura, `rolsuper` da role da sessão, `current_setting('allow_system_table_mods')` e `has_table_privilege(<role>, 'pg_catalog.pg_proc', 'update')` — privilégio de tabela sozinho não prova que DML em catálogo execute; a prova é a normalização funcionar no isolado fiel com role equivalente à da sessão de produção. Se a sessão de aplicação não puder normalizar, o rollback exato de representação é impossível por GRANT/REVOKE e a aplicação só avança com decisão formal de Jordão alterando o critério — nunca por redefinição silenciosa de "diff zero".
**Prova isolada (2026-12-24):** função implícita → revoke PUBLIC + grant service_role (materializou) → rollback por grants (efetivo restaurado, explícito, ordem do array divergente do `acldefault`) → normalização por igualdade de conjuntos afetou 1 linha e restaurou `proacl NULL`; função explícita fora do padrão não foi normalizada (0 linhas); dono não-superuser foi negado no catálogo. Isto prova o mecanismo, não a permissão no Supabase de produção.

## 6. Matriz de compatibilidade com evidência reproduzível
Mesmo roteiro executado antes e depois, com empresas descartáveis mantidas para teste; cada linha registra comando/endpoint, status HTTP, IDs de teste e horário — “funcionava antes” não conta como evidência.
| Fluxo | Antes (evidência) | Depois (critério) |
|---|---|---|
| Login, recuperação, cadastro/confirmação empresa | status + IDs | idem, sem 500 |
| Usuários/motoristas (CRUD, CPF duplicado 409) | status | idem |
| Fretes/Mesa/chamada/aceite | fluxo teste completo | idem |
| Documentos Portal (upload/idempotência/conflito/limite/isolamento) | IDs/SHA | idem, sem `legacy` |
| Comprovantes/financeiro (upload + signed URL) | status | idem |
| Portal embarcador (pedido/timeline/documentos) | status | idem |
| Administrativo/super-admin | status | idem |
| Criação empresa → 9 `ensure_*` via backend | templates criados | idem |
| Direto anon/authenticated em tabelas (PostgREST) | grants amplos, RLS barra | **negado por grant** (incl. SELECT em `planos`) |
| RPC `ensure_*` como anon e como authenticated | executável (risco) | **negado** nas 9 assinaturas |
| A×B direto: JWT da empresa A lendo/escrevendo dados de B, sessões distintas | RLS barra | negado por grant e RLS; e B×A idem |
| Helpers RLS como authenticated | executáveis | continuam executáveis |
| Triggers (DML via backend/service_role) | disparam | continuam disparando; EXECUTE direto de PUBLIC/anon/authenticated negado |

## 7. Aceite e gates
- Criação da PR: **feita (PR #911)**, diff restrito a `backend/migrations/150_*.sql` + linha no livro-razão (criada, não aplicada) + este documento. Merge aguarda revisão; CI verde não comprova execução/rollback da migration.
- Aplicação (gate separado): janela, inventário arquivado, rollback gerado e validado em ambiente isolado com diff zero, matriz antes/depois com evidência, introspecção pós (zero DML PUBLIC/anon/authenticated; `ensure_*` negado a anon/authenticated; A×B negado), health UP, livro atualizado.
- Não comprovado até aqui, declarado: nomes/assinaturas das 5 trigger functions deduzidas da contagem (pré-voo confirma; se não forem trigger, a guarda aborta), ACL efetiva objeto a objeto em produção (depende do pré-voo), privilégio para alterar default privileges de `supabase_admin`, grantor assumível em todas as restaurações, permissão de normalização de catálogo (`pg_proc.proacl`) da sessão de aplicação no Supabase (§5.1).

---

## Revisão 3 — fechamento pré-PR (2026-12-24)
Desenho aprovado com ressalvas; PR #911 criada a partir desta revisão, aplicação em produção sem autorização. Esta revisão fecha os cinco pontos exigidos e **substitui** o que conflitar nas seções 2–5 acima (histórico preservado).

### R3.1 Guarda de estado exato (P0)
A guarda inicial deixa de procurar só grants extras: ela compara o estado inteiro com o inventário aprovado e aborta em **qualquer** divergência relevante.
- O pré-voo gera, de cada consulta do §1, um conjunto canônico ordenado (uma linha por fato: objeto, dono, ACL bruta, flag implícita, grantor, grantee incl. PUBLIC, privilégio, grant option; idem colunas, schema, `pg_default_acl` global/schema, memberships, policies/RLS/FORCE) e o hash SHA-256 desse conjunto, arquivado com data/hora e o inventário completo.
- Os hashes aprovados são fornecidos na sessão (`set matopiba.m150_hash_*`, nunca embutidos no arquivo — ficariam obsoletos) e, no bloco `DO` inicial, a migration recalcula os mesmos conjuntos na sessão de aplicação e compara hash a hash. Divergência em qualquer conjunto → `raise exception` com o nome do conjunto divergente, sem tocar em nada (transação única; abortar = rollback total).
- Consequência prática: alteração manual/concorrente entre pré-voo e janela — grant novo, grant removido, troca de dono, grant option, policy editada, default privilege novo — invalida a migration e exige novo inventário aprovado, não ajuste na hora.
- Bloco final mantém a verificação de resultado (zero DML PUBLIC/anon/authenticated sem exceção; `ensure_*` negado; helpers preservados) e recalcula o hash pós, comparado ao projetado fornecido na sessão (`matopiba.m150_hash_pos`, obtido aplicando a migration no isolado fiel): o estado final precisa ser exatamente o projetado, não apenas "sem grants indevidos".

### R3.2 `planos`: regra geral, sem exceção (P0 resolvido por inventário)
Inventário de consumidores em 2026-12-24: nenhum acesso direto anon/authenticated a `planos`. O catálogo público é `GET /planos/publicos` no backend (`service_role`, whitelist de saída, só ativos); painel usa Supabase só para Auth; app não acessa o banco direto. Logo `planos` perde também o SELECT direto de PUBLIC/anon/authenticated; a policy `planos_select_public` permanece (policies fora do escopo), mas sem grant não concede acesso. Se um consumidor direto surgir, ele entra como decisão nova, não como exceção presumida.

### R3.3 Default privileges: fora da migration 150 (P0)
Separação explícita, conforme recomendação:
- **Migration 150 altera só o estado atual** dos objetos existentes (tabelas, sequences, funções `ensure_*`, CREATE no schema `public`). Nenhum `ALTER DEFAULT PRIVILEGES`, global ou por schema, entra nela.
- **Política de objetos futuros é mudança separada** (bloco/migration própria, aprovação explícita e rollback próprio), precedida de comprovação: quais objetos `supabase_admin` de fato cria, em quais schemas e por quais processos (Dashboard × migration como `postgres`). Só com essa evidência se decide escopo global × schema — alterar o global sem isso pode afetar schemas fora do Matopiba.
- Enquanto a mudança separada não existe: risco residual documentado no livro-razão + controles compensatórios verificáveis já definidos (objeto novo só via migration como `postgres`, introspecção recorrente na vigília com alerta de grant novo a PUBLIC/anon/authenticated sem exceção, pós-checagem de ACL registrada no livro a cada objeto novo). Controle operacional não substitui a verificação de ACL efetiva.

### R3.4 `ensure_*` e helpers: lista permitida explícita por assinatura (P1)
Sem regra genérica sobre SECURITY DEFINER. O inventário classifica cada função `public` por assinatura completa (`pg_get_function_identity_arguments`, overloads incluídos) em quatro conjuntos fechados:
1. **Revogar** — as 9 `ensure_* (p_empresa_id uuid)` do §4: EXECUTE sai de PUBLIC/anon/authenticated; `service_role` mantido/garantido (chamador legítimo único: `permissionProvisioning.js`).
2. **Permitidas a `authenticated`** — os 5 helpers RLS (`empresa_id()`, `is_super_admin()`, `rls_empresa_id()`, `rls_is_company_admin()`, `rls_is_super_admin()`), dependência das policies reconfirmada no inventário; EXECUTE de `anon` neles, se existir, é removido.
3. **Restritas já hoje** — demais SECURITY DEFINER só `service_role`/`postgres`: intocadas.
4. **Trigger functions** — retorno `trigger`/`event_trigger` (5 na contagem da introspecção, §4): EXECUTE revogado de PUBLIC/anon/authenticated por tipo de retorno; disparo preservado sem EXECUTE do usuário do DML.
5. **Fora da lista** — qualquer outra função executável por anon/authenticated que não esteja em 1, 2 ou 4 faz a guarda abortar (divergência do inventário aprovado), em vez de ser revogada por regra genérica.
Matriz prova os negativos nas 9 assinaturas como anon **e** como authenticated, e os helpers continuando executáveis por authenticated.

### R3.5 Rollback: ambiente isolado fiel a produção (P1)
Diff zero continua o critério, com fidelidade reforçada:
- O ambiente isolado reproduz, a partir do inventário, os **proprietários, memberships/heranças e grantors** relevantes (`postgres`, `supabase_admin`, `service_role`, `authenticator`, `anon`, `authenticated`, PUBLIC) e as ACLs implícitas × explícitas — não roles simplificadas.
- Roteiro: reconstruir estado → conferir hash = inventário → aplicar migration → conferir hash pós → aplicar rollback (agrupado por grantor, `set role <grantor>`) → comparar ACL efetiva completa com o inventário. Diff zero em dono, grantor, grantee/PUBLIC, privilégio, grant option, implícita × explícita e `pg_default_acl` (este último intocado pela 150, conferido mesmo assim).
- Se algum grantor não for assumível nem no isolado fiel, isso é declarado antes da aplicação e vira decisão de gate de Jordão — nunca descoberto durante um rollback real.

### R3.6 SQL final consolidado (estrutura) e diff para autorizar a criação da PR
Ordem dentro de transação única: (1) guarda de estado exato por hashes (R3.1); (2) revogações seletivas geradas do inventário — tabelas, `planos` exato (R3.2), sequences, 9 `ensure_*` (R3.4), CREATE no schema; (3) verificação final de resultado + hash pós. Sem default privileges (R3.3), sem tocar policies/RLS/FORCE/helpers/`service_role`.
Diff da PR #911, delimitado: `backend/migrations/150_*.sql` (revogações geradas do catálogo na transação, hashes aprovados fornecidos na sessão de aplicação) + linha no livro-razão (criada, não aplicada) + este documento. Merge e aplicação seguem autorizações separadas e independentes; nenhuma das duas foi dada.

### R3.7 Ressalva estratégica registrada
A migration 150 reduz a superfície de acesso direto, mas não valida as permissões funcionais do backend: com `service_role`, a segurança de cada endpoint depende das verificações de identidade, empresa, papel e autorização da aplicação. Validação endpoint a endpoint (nenhum confia só no `service_role`) é etapa própria, obrigatória antes de ampliar o piloto — não entra no escopo da PR-2.


## Execução isolada registrada (2026-12-24, revisão adversarial da PR #911)

PostgreSQL descartável local (pgserver), fixture com roles anon/authenticated/authenticator/service_role/supabase_admin, grants a PUBLIC (tabela, sequence, coluna, schema, função implícita e explícita), grant option, 9 `ensure_*(p_empresa_id uuid)` e 5 helpers. Arquivo real da migration executado ponta a ponta com os hashes do pré-voo da fixture e hash pós projetado: **passou**; estado final conferido (`planos`/`empresas` sem acesso anon/authenticated, `ensure_*` negado a anon e preservado a `service_role`, helper preservado a authenticated, CREATE no schema removido). Overload inesperado `ensure_gestor_template_for_empresa(text)` fez a guarda abortar. A execução achou e corrigiu bug real: `acldefault` exige `char` (casts adicionados). Rollback manual da fixture restaurou hashes de objetos/colunas/schema; em funções, a ACL efetiva volta, mas `proacl` implícito (nulo) de função tocada vira explícito — ou seja, **o critério original de diff zero incluindo implícita × explícita não foi atingido por GRANT/REVOKE**. Correção registrada no §5.1: normalização guardada por igualdade de conjuntos restaura o nulo (provada isolada), condicionada ao gate de permissão de catálogo da sessão; sem essa permissão, exige decisão formal de Jordão, não redefinição do critério. Isto valida a lógica SQL na fixture; não substitui inventário vivo, rollback fiel a produção nem matriz antes/depois (gates de aplicação).

## Correção trigger functions + hash pós isolado (2026-12-24)
Reprodução isolada antes da correção: fixture com 5 trigger functions (implícita, explícita a PUBLIC, grants a anon/authenticated, SECURITY DEFINER, grant a `service_role`) fez a guarda abortar com "5 grant(s) EXECUTE ... fora das listas" — a migration como estava abortaria em produção. Correção: classe por tipo de retorno na guarda, revogação seletiva e verificação final de resíduo. Prova isolada pós-correção com o arquivo real: hash pós aprendido na primeira aplicação da fixture (aborto fail-closed revelando o hash calculado) e segunda aplicação limpa com esse hash — mesmo procedimento exigido no isolado fiel, nunca projeção manual; `trg*_anon/authenticated=false`, grant explícito prévio de `service_role` preservado, trigger disparou pós-migration em DML de `service_role` e do dono, chamada direta como anon negada, guarda de membership segue abortando. Rollback focado na trigger implícita: grant de volta restaurou o efetivo com `proacl` explícito e a normalização §5.1 por igualdade de conjuntos restaurou `proacl NULL` — critério diff zero (efetivo + representação) mantido sem redefinição, condicionado ao gate de permissão de catálogo já declarado. Isto valida a lógica na fixture; nomes reais, inventário vivo, rollback fiel e matriz seguem gates de aplicação.
