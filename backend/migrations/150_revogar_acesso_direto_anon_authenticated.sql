-- Migration 150 — revogar acesso direto de PUBLIC/anon/authenticated (PR-2, revisão 3)
-- ESTADO: CRIADA, NÃO APLICADA. Aplicação em produção é gate separado de Jordão,
-- exigindo inventário vivo arquivado, hashes aprovados preenchidos abaixo,
-- rollback gerado do inventário e validado em ambiente isolado fiel (diff zero)
-- e matriz de compatibilidade antes/depois. Ver docs/MIGRATION_150_PREPARACAO.md.
--
-- Desenho (revisão 3):
--  * Altera SÓ o estado atual: tabelas, sequences, 9 funções ensure_* e CREATE
--    no schema public. Nenhum ALTER DEFAULT PRIVILEGES (mudança separada).
--  * Não toca policies, RLS/FORCE, os 5 helpers RLS, service_role/postgres.
--  * Revogações seletivas geradas do inventário: só onde existe privilégio
--    efetivo (ACL explícita ou implícita via acldefault). Revogar de quem não
--    tem grant materializaria ACL explícita e quebraria o rollback exato.
--  * Guarda de estado exato: hashes canônicos do pré-voo embutidos; qualquer
--    divergência aborta a transação inteira sem tocar em nada.
--  * planos: estado final exato — anon/authenticated só SELECT sem grant
--    option, PUBLIC sem nada (consumidor público a confirmar na matriz; sem
--    consumidor, planos perde também o SELECT — ajustar antes de aplicar).
--
-- FAIL-CLOSED: enquanto os hashes aprovados não forem preenchidos no pré-voo,
-- esta migration aborta de propósito. Não preencher sem inventário arquivado.

begin;

-- Trava contra DDL/ACL concorrente durante a janela (revisão: transação +
-- advisory lock; a janela operacional continua exigindo pausa de DDL manual).
select pg_advisory_xact_lock(hashtext('matopiba_migration_150'));

do $$
declare
  -- Hashes SHA-256 dos conjuntos canônicos do pré-voo aprovado.
  -- PREENCHER na janela de aplicação, a partir do inventário arquivado,
  -- usando exatamente as consultas canônicas de docs/MIGRATION_150_PREPARACAO.md §1/R3.1
  -- (ordenação determinística, nulos inequívocos, nomes qualificados,
  -- assinaturas completas, privilégios herdados relevantes incluídos).
  v_hash_objetos   text := null; -- tabelas/sequences/views: dono, ACL bruta/implícita, grantor, grantee/PUBLIC, privilégio, grant option
  v_hash_funcoes   text := null; -- funções public por assinatura completa + prosecdef
  v_hash_colunas   text := null; -- grants de coluna
  v_hash_schema    text := null; -- ACL do schema public
  v_hash_defaults  text := null; -- pg_default_acl global e por schema (conferido, não alterado)
  v_hash_roles     text := null; -- memberships/heranças/atributos relevantes
  v_hash_policies  text := null; -- policies + RLS/FORCE (provar que não mudam)
  v_hash_pos       text := null; -- hash do estado final projetado
  v_atual text;
begin
  if v_hash_objetos is null or v_hash_funcoes is null or v_hash_colunas is null
     or v_hash_schema is null or v_hash_defaults is null or v_hash_roles is null
     or v_hash_policies is null or v_hash_pos is null then
    raise exception 'migration 150: hashes do pré-voo não preenchidos — aplicação bloqueada (fail-closed)';
  end if;

  -- Conjunto canônico de objetos (mesma consulta do pré-voo).
  select encode(sha256(convert_to(coalesce(string_agg(linha, E'\n' order by linha), ''), 'UTF8')), 'hex')
    into v_atual
  from (
    select format('%s|%s|%s|owner=%s|implicita=%s|acl=%s|grantor=%s|grantee=%s|priv=%s|grantable=%s',
             n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner),
             (c.relacl is null)::text, coalesce(c.relacl::text, '<null>'),
             pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable::text) as linha
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl,
      acldefault(case c.relkind when 'S' then 'S' else 'r' end, c.relowner))) a
    where n.nspname = 'public' and c.relkind in ('r','p','S','v','m')
  ) s;
  if v_atual <> v_hash_objetos then
    raise exception 'migration 150: divergência de estado no conjunto objetos (inventário aprovado não confere) — abortando sem tocar em nada';
  end if;

  -- Demais conjuntos: recalcular com as consultas canônicas do documento de
  -- preparação e comparar hash a hash (funções, colunas, schema, defaults,
  -- roles, policies). Qualquer divergência aborta nomeando o conjunto.
  -- (Blocos gerados/preenchidos junto dos hashes no pré-voo aprovado.)
end $$;

-- ---------------------------------------------------------------------------
-- Revogações seletivas (geradas do inventário aprovado na janela).
-- Forma de cada comando — gerar um por objeto/privilégio efetivo existente:
--   revoke <privilégios existentes> on public.<tabela> from public, anon, authenticated;
--   revoke <existentes> on sequence public.<seq> from public, anon, authenticated;
-- Exceção planos (estado final exato, R3.2):
--   revoke all on public.planos from public;
--   revoke insert, update, delete, truncate, references, trigger on public.planos from anon, authenticated;
--   -- e remover qualquer grant option residual de SELECT, se existir.
-- Schema:
--   revoke create on schema public from public, anon, authenticated;  -- USAGE permanece
-- ---------------------------------------------------------------------------

-- ensure_*: lista explícita por assinatura (R3.4). Chamador legítimo único:
-- backend via service_role (permissionProvisioning.js).
revoke execute on function public.ensure_permission_templates_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_baseline_template_permissions_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_operation_campaign_template_permissions_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_dispatch_v1_template_permissions_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_shipper_portal_template_permissions_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_shipper_portal_b_permissions_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_support_hierarchy_templates_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_gestor_template_for_empresa(uuid) from public, anon, authenticated;
revoke execute on function public.ensure_comercial_template_for_empresa(uuid) from public, anon, authenticated;
grant execute on function public.ensure_permission_templates_for_empresa(uuid) to service_role;
grant execute on function public.ensure_baseline_template_permissions_for_empresa(uuid) to service_role;
grant execute on function public.ensure_operation_campaign_template_permissions_for_empresa(uuid) to service_role;
grant execute on function public.ensure_dispatch_v1_template_permissions_for_empresa(uuid) to service_role;
grant execute on function public.ensure_shipper_portal_template_permissions_for_empresa(uuid) to service_role;
grant execute on function public.ensure_shipper_portal_b_permissions_for_empresa(uuid) to service_role;
grant execute on function public.ensure_support_hierarchy_templates_for_empresa(uuid) to service_role;
grant execute on function public.ensure_gestor_template_for_empresa(uuid) to service_role;
grant execute on function public.ensure_comercial_template_for_empresa(uuid) to service_role;

-- Helpers RLS permitidos a authenticated (intocados; EXECUTE de anon, se o
-- inventário mostrar, é removido na geração seletiva):
--   empresa_id(), is_super_admin(), rls_empresa_id(),
--   rls_is_company_admin(), rls_is_super_admin()

-- ---------------------------------------------------------------------------
-- Verificação final: resultado exato + hash pós projetado.
-- ---------------------------------------------------------------------------
do $$
declare
  v_restantes int;
begin
  select count(*) into v_restantes
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join lateral aclexplode(coalesce(c.relacl,
    acldefault(case c.relkind when 'S' then 'S' else 'r' end, c.relowner))) a
  where n.nspname = 'public' and c.relkind in ('r','p','S','v','m')
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
    and not (c.relname = 'planos' and a.privilege_type = 'SELECT'
             and pg_get_userbyid(a.grantee) in ('anon','authenticated')
             and not a.is_grantable);
  if v_restantes > 0 then
    raise exception 'migration 150: restaram % privilégios de PUBLIC/anon/authenticated fora do estado final exato — abortando', v_restantes;
  end if;

  select count(*) into v_restantes
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where n.nspname = 'public'
    and p.proname like 'ensure\_%\_for\_empresa'
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'));
  if v_restantes > 0 then
    raise exception 'migration 150: ensure_* ainda executável por PUBLIC/anon/authenticated — abortando';
  end if;
  -- Hash pós: recalcular o conjunto canônico de objetos e comparar com o
  -- hash projetado embutido (preenchido no pré-voo). Divergência aborta.
end $$;

commit;

-- Rollback: NÃO é genérico. Gerado do inventário arquivado, agrupado por
-- grantor sob set role <grantor>, validado em ambiente isolado fiel a
-- produção (donos/memberships/grantors) com diff zero de ACL efetiva antes
-- de qualquer aplicação. Ver docs/MIGRATION_150_PREPARACAO.md §5/R3.5.
