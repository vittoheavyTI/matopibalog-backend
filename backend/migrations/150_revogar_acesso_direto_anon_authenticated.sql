-- Migration 150 — revogar acesso direto de PUBLIC/anon/authenticated (PR-2, revisão 3)
-- ESTADO: CRIADA NA PR #911, NÃO APLICADA. Aplicação em produção é gate
-- separado de Jordão. Ver docs/MIGRATION_150_PREPARACAO.md.
--
-- Como esta migration está implementada (correções da revisão da PR #911):
--  * Guarda de estado exato COMPLETA: os 7 conjuntos canônicos (objetos,
--    funções, colunas, schema, default privileges, roles/memberships,
--    policies/RLS) são recalculados aqui, com as mesmas consultas do
--    pré-voo, e comparados hash a hash com os valores aprovados. Os hashes
--    aprovados NÃO ficam gravados neste arquivo (ficariam obsoletos entre o
--    inventário e a janela); são fornecidos na sessão de aplicação:
--      set matopiba.m150_hash_objetos  = '<sha256 do inventário aprovado>';
--      set matopiba.m150_hash_funcoes  = '...';  -- idem colunas, schema,
--      set matopiba.m150_hash_colunas  = '...';  -- defaults, roles,
--      set matopiba.m150_hash_schema   = '...';  -- policies e pos
--      set matopiba.m150_hash_defaults = '...';
--      set matopiba.m150_hash_roles    = '...';
--      set matopiba.m150_hash_policies = '...';
--      set matopiba.m150_hash_pos      = '<sha256 do estado final projetado,
--                                          obtido aplicando esta migration
--                                          no ambiente isolado fiel>';
--    Sem qualquer um deles, aborta antes de tocar em nada (fail-closed).
--  * Revogações REAIS e seletivas, geradas do catálogo na própria transação:
--    só onde existe privilégio explícito de PUBLIC/anon/authenticated
--    (tabelas, sequences, colunas, schema) — revogar de quem não tem grant
--    materializaria ACL explícita onde ela era implícita e quebraria o
--    rollback exato. Exceção: EXECUTE implícito de função (proacl nulo =
--    PUBLIC) precisa de REVOKE para fechar, e isso é intencional.
--  * planos: estado final exato — anon/authenticated somente SELECT sem
--    grant option, PUBLIC sem nada. Pressupõe consumidor público confirmado
--    na matriz; sem consumidor, remover o SELECT antes de aplicar.
--  * ensure_* (9 assinaturas explícitas): revoga EXECUTE só de quem o tem
--    (PUBLIC/anon/authenticated) e só concede a service_role se ele ainda
--    não tiver grant explícito — grants existentes e seu grantor são
--    preservados. Helpers RLS (5): authenticated preservado, PUBLIC/anon
--    removidos se existirem. Qualquer outra SECURITY DEFINER executável por
--    anon/authenticated fora dessas listas aborta a guarda.
--  * Sem ALTER DEFAULT PRIVILEGES (mudança separada), sem tocar policies,
--    RLS/FORCE ou grants de service_role/postgres além do item acima.
--  * O advisory lock abaixo coordena apenas sessões que o adquiram; ele NÃO
--    impede DDL/ACL concorrente de terceiros. A janela operacional continua
--    exigindo pausa de DDL manual — a guarda por hashes detecta divergência
--    anterior à verificação, não substitui a janela.

begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
select pg_advisory_xact_lock(hashtext('matopiba_migration_150'));

-- ---------------------------------------------------------------------------
-- Conjuntos canônicos (mesmas consultas do pré-voo; linha = jsonb inequívoco,
-- ordenação determinística, nulos explícitos, nomes qualificados/assinaturas).
-- ---------------------------------------------------------------------------
create or replace function pg_temp.m150_hash(p_linhas text[]) returns text
language sql immutable as $$
  select encode(sha256(convert_to(
    coalesce((select string_agg(l, E'\n' order by l) from unnest(p_linhas) l), ''),
    'UTF8')), 'hex')
$$;

create or replace function pg_temp.m150_hash_objetos() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array(n.nspname, c.relname, c.relkind,
             pg_get_userbyid(c.relowner), c.relacl is null, c.relacl::text,
             pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable)::text as linha
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl,
      acldefault(case c.relkind when 'S' then 'S' else 'r' end, c.relowner))) a
    where n.nspname = 'public' and c.relkind in ('r','p','S','v','m')
  ) s
$$;

create or replace function pg_temp.m150_hash_funcoes() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array(n.nspname, p.proname,
             pg_get_function_identity_arguments(p.oid), p.prosecdef,
             pg_get_userbyid(p.proowner), p.proacl is null, p.proacl::text,
             pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable)::text as linha
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where n.nspname = 'public'
  ) s
$$;

create or replace function pg_temp.m150_hash_colunas() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array(n.nspname, c.relname, att.attname,
             pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable)::text as linha
    from pg_attribute att
    join pg_class c on c.oid = att.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(att.attacl) a
    where n.nspname = 'public' and att.attacl is not null and att.attnum > 0
  ) s
$$;

create or replace function pg_temp.m150_hash_schema() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array(n.nspname, pg_get_userbyid(n.nspowner),
             n.nspacl is null, n.nspacl::text, pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable)::text as linha
    from pg_namespace n
    cross join lateral aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
    where n.nspname = 'public'
  ) s
$$;

create or replace function pg_temp.m150_hash_defaults() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array(pg_get_userbyid(d.defaclrole),
             coalesce(n.nspname, '(global)'), d.defaclobjtype, d.defaclacl::text,
             pg_get_userbyid(a.grantor),
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
             a.privilege_type, a.is_grantable)::text as linha
    from pg_default_acl d
    left join pg_namespace n on n.oid = d.defaclnamespace
    cross join lateral aclexplode(d.defaclacl) a
  ) s
$$;

create or replace function pg_temp.m150_hash_roles() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array('role', rolname, rolinherit, rolbypassrls, rolsuper)::text as linha
    from pg_roles
    where rolname in ('anon','authenticated','authenticator','service_role','postgres','supabase_admin')
    union all
    select jsonb_build_array('member', pg_get_userbyid(member), pg_get_userbyid(roleid),
             admin_option, inherit_option, set_option)::text
    from pg_auth_members
  ) s
$$;

create or replace function pg_temp.m150_hash_policies() returns text
language sql stable as $$
  select pg_temp.m150_hash(array_agg(linha)) from (
    select jsonb_build_array('policy', schemaname, tablename, policyname,
             roles::text, cmd, qual, with_check)::text as linha
    from pg_policies where schemaname = 'public'
    union all
    select jsonb_build_array('rls', c.relname, c.relrowsecurity, c.relforcerowsecurity)::text
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p')
  ) s
$$;

-- Hash do estado final: objetos + funções + schema + colunas pós-migration.
create or replace function pg_temp.m150_hash_pos() returns text
language sql stable as $$
  select pg_temp.m150_hash(array[
    pg_temp.m150_hash_objetos(), pg_temp.m150_hash_funcoes(),
    pg_temp.m150_hash_schema(), pg_temp.m150_hash_colunas()])
$$;

-- ---------------------------------------------------------------------------
-- Guarda de estado exato: todos os conjuntos, antes de tocar em qualquer coisa.
-- ---------------------------------------------------------------------------
do $$
declare
  v_esperado text;
  v_fora int;
  r record;
begin
  for r in
    select * from (values
      ('objetos',  pg_temp.m150_hash_objetos()),
      ('funcoes',  pg_temp.m150_hash_funcoes()),
      ('colunas',  pg_temp.m150_hash_colunas()),
      ('schema',   pg_temp.m150_hash_schema()),
      ('defaults', pg_temp.m150_hash_defaults()),
      ('roles',    pg_temp.m150_hash_roles()),
      ('policies', pg_temp.m150_hash_policies())
    ) as t(conjunto, atual)
  loop
    v_esperado := nullif(current_setting('matopiba.m150_hash_' || r.conjunto, true), '');
    if v_esperado is null then
      raise exception 'migration 150: hash aprovado do conjunto % não fornecido (set matopiba.m150_hash_% = ...) — aplicação bloqueada (fail-closed)', r.conjunto, r.conjunto;
    end if;
    if r.atual <> v_esperado then
      raise exception 'migration 150: divergência de estado no conjunto % (inventário aprovado não confere) — abortando sem tocar em nada', r.conjunto;
    end if;
  end loop;
  if nullif(current_setting('matopiba.m150_hash_pos', true), '') is null then
    raise exception 'migration 150: hash do estado final projetado não fornecido (set matopiba.m150_hash_pos = ...) — aplicação bloqueada (fail-closed)';
  end if;

  -- Nenhuma SECURITY DEFINER fora das listas explícitas pode estar executável
  -- por PUBLIC/anon/authenticated (divergência do desenho aprovado).
  select count(*) into v_fora
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where n.nspname = 'public' and p.prosecdef
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
    and p.proname not in (
      'ensure_permission_templates_for_empresa',
      'ensure_baseline_template_permissions_for_empresa',
      'ensure_operation_campaign_template_permissions_for_empresa',
      'ensure_dispatch_v1_template_permissions_for_empresa',
      'ensure_shipper_portal_template_permissions_for_empresa',
      'ensure_shipper_portal_b_permissions_for_empresa',
      'ensure_support_hierarchy_templates_for_empresa',
      'ensure_gestor_template_for_empresa',
      'ensure_comercial_template_for_empresa',
      'empresa_id','is_super_admin','rls_empresa_id',
      'rls_is_company_admin','rls_is_super_admin');
  if v_fora > 0 then
    raise exception 'migration 150: % grant(s) EXECUTE a PUBLIC/anon/authenticated em SECURITY DEFINER fora das listas explícitas — abortando', v_fora;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Revogações seletivas geradas do catálogo (só privilégio explícito existente,
-- exceto EXECUTE implícito de função e o estado final exato de planos).
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  -- Tabelas/views/particionadas (exceto planos) e sequences.
  for r in
    select c.relname, c.relkind,
           case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end as grantee,
           string_agg(distinct lower(a.privilege_type), ', ') as privilegios
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    where n.nspname = 'public' and c.relkind in ('r','p','S','v','m')
      and c.relname <> 'planos'
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
    group by c.relname, c.relkind, a.grantee
  loop
    execute format('revoke %s on %s public.%I from %I',
      r.privilegios,
      case when r.relkind = 'S' then 'sequence' else 'table' end,
      r.relname, r.grantee);
  end loop;

  -- Grants de coluna de PUBLIC/anon/authenticated (planos incluída: o SELECT
  -- final é de tabela, não de coluna).
  for r in
    select c.relname, att.attname,
           case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end as grantee,
           string_agg(distinct lower(a.privilege_type), ', ') as privilegios
    from pg_attribute att
    join pg_class c on c.oid = att.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(att.attacl) a
    where n.nspname = 'public' and att.attacl is not null and att.attnum > 0
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
    group by c.relname, att.attname, a.grantee
  loop
    execute format('revoke %s (%I) on table public.%I from %I',
      r.privilegios, r.attname, r.relname, r.grantee);
  end loop;

  -- planos: estado final exato.
  for r in
    select case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end as grantee,
           string_agg(distinct lower(a.privilege_type), ', ')
             filter (where a.grantee = 0 or a.privilege_type <> 'SELECT') as revogar,
           bool_or(a.privilege_type = 'SELECT' and a.is_grantable) as select_grant_option,
           bool_or(a.privilege_type = 'SELECT') as tem_select
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    where n.nspname = 'public' and c.relname = 'planos'
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
    group by a.grantee
  loop
    if r.revogar is not null then
      execute format('revoke %s on table public.planos from %I', r.revogar, r.grantee);
    end if;
    if r.grantee <> 'public' and r.select_grant_option then
      execute format('revoke grant option for select on table public.planos from %I', r.grantee);
    end if;
  end loop;
  -- Garante o SELECT final de anon/authenticated (consumidor público da matriz).
  for r in select unnest(array['anon','authenticated']) as grantee loop
    if not exists (
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(c.relacl) a
      where n.nspname = 'public' and c.relname = 'planos'
        and pg_get_userbyid(a.grantee) = r.grantee and a.privilege_type = 'SELECT'
    ) then
      execute format('grant select on table public.planos to %I', r.grantee);
    end if;
  end loop;

  -- CREATE no schema public (USAGE permanece). Só se explícito.
  for r in
    select case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end as grantee
    from pg_namespace n
    cross join lateral aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.privilege_type = 'CREATE'
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
  loop
    execute format('revoke create on schema public from %I', r.grantee);
  end loop;
end $$;

-- ensure_* e helpers: seletivo por assinatura, preservando grant existente
-- de service_role (ensure_*) / authenticated (helpers) e seu grantor.
do $$
declare
  r record;
  v_assinatura text;
begin
  for r in
    select * from (values
      ('ensure_permission_templates_for_empresa', 'service_role'),
      ('ensure_baseline_template_permissions_for_empresa', 'service_role'),
      ('ensure_operation_campaign_template_permissions_for_empresa', 'service_role'),
      ('ensure_dispatch_v1_template_permissions_for_empresa', 'service_role'),
      ('ensure_shipper_portal_template_permissions_for_empresa', 'service_role'),
      ('ensure_shipper_portal_b_permissions_for_empresa', 'service_role'),
      ('ensure_support_hierarchy_templates_for_empresa', 'service_role'),
      ('ensure_gestor_template_for_empresa', 'service_role'),
      ('ensure_comercial_template_for_empresa', 'service_role'),
      ('empresa_id', 'authenticated'),
      ('is_super_admin', 'authenticated'),
      ('rls_empresa_id', 'authenticated'),
      ('rls_is_company_admin', 'authenticated'),
      ('rls_is_super_admin', 'authenticated')
    ) as t(nome, manter)
  loop
    select pg_get_function_identity_arguments(p.oid) into v_assinatura
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = r.nome;
    if v_assinatura is null then
      raise exception 'migration 150: função public.% não encontrada — abortando', r.nome;
    end if;
    -- Revoga só de quem tem EXECUTE efetivo (explícito ou implícito via
    -- PUBLIC), exceto a role a manter.
    declare
      g record;
    begin
      for g in
        select distinct case when a.grantee = 0 then 'public'
                             else pg_get_userbyid(a.grantee) end as grantee
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where n.nspname = 'public' and p.proname = r.nome
          and a.privilege_type = 'EXECUTE'
          and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'))
          and (a.grantee = 0 or pg_get_userbyid(a.grantee) <> r.manter)
      loop
        execute format('revoke execute on function public.%I(%s) from %I',
          r.nome, v_assinatura, g.grantee);
      end loop;
      -- Concede à role a manter somente se ela não tiver grant explícito
      -- (se tinha só via PUBLIC implícito, o grant explícito é necessário
      -- para preservar o acesso após o revoke de PUBLIC).
      if not exists (
        select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join lateral aclexplode(p.proacl) a
        where n.nspname = 'public' and p.proname = r.nome
          and a.privilege_type = 'EXECUTE'
          and pg_get_userbyid(a.grantee) = r.manter
      ) then
        execute format('grant execute on function public.%I(%s) to %I',
          r.nome, v_assinatura, r.manter);
      end if;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Verificação final: resultado exato, conjuntos intocados e hash pós.
-- ---------------------------------------------------------------------------
do $$
declare
  v_restantes int;
  v_pos text;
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

  -- planos tem exatamente SELECT de anon e de authenticated.
  select count(*) into v_restantes
  from (values ('anon'), ('authenticated')) as t(grantee)
  where not exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    where n.nspname = 'public' and c.relname = 'planos'
      and pg_get_userbyid(a.grantee) = t.grantee
      and a.privilege_type = 'SELECT' and not a.is_grantable);
  if v_restantes > 0 then
    raise exception 'migration 150: planos sem o SELECT exato de anon/authenticated — abortando';
  end if;

  select count(*) into v_restantes
  from pg_namespace n
  cross join lateral aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
  where n.nspname = 'public' and a.privilege_type = 'CREATE'
    and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon','authenticated'));
  if v_restantes > 0 then
    raise exception 'migration 150: CREATE no schema public ainda concedido a PUBLIC/anon/authenticated — abortando';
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

  -- Conjuntos que a migration não pode alterar conferem com o pré-voo.
  if pg_temp.m150_hash_policies() <> current_setting('matopiba.m150_hash_policies')
     or pg_temp.m150_hash_defaults() <> current_setting('matopiba.m150_hash_defaults')
     or pg_temp.m150_hash_roles() <> current_setting('matopiba.m150_hash_roles') then
    raise exception 'migration 150: policies/defaults/roles divergiram durante a execução — abortando';
  end if;

  v_pos := pg_temp.m150_hash_pos();
  if v_pos <> current_setting('matopiba.m150_hash_pos') then
    raise exception 'migration 150: hash do estado final (%) difere do projetado aprovado — abortando', v_pos;
  end if;
end $$;

commit;

-- Rollback: NÃO é genérico. Gerado do inventário arquivado, agrupado por
-- grantor sob set role <grantor>, validado em ambiente isolado fiel a
-- produção (donos/memberships/grantors) com diff zero de ACL efetiva antes
-- de qualquer aplicação. Ver docs/MIGRATION_150_PREPARACAO.md §5/R3.5.
