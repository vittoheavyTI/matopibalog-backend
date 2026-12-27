-- Migration 153: default privileges seletivos do schema public — objeto
-- futuro não nasce com grant a PUBLIC/anon/authenticated; service_role
-- preservado. NÃO aplicada por este PR — aplicação é gate de Jordão, em
-- janela própria, depois do pré-voo abaixo. Sem merge = sem aplicação.
-- Numeração: aplicar depois da 152 (ordem declarada; PRs separadas porque
-- risco, gate e rollback são distintos).
--
-- ── FATOS (leitura viva de Jordão, 2026-12-27) ───────────────────────────
--   * postgres concede SELECT automático em tabelas futuras de public a
--     anon/authenticated (regra de nascimento vigente);
--   * supabase_admin tem privilégios amplos de nascimento em
--     tabelas/sequências/funções;
--   * a migration 150 corrigiu os objetos EXISTENTES; nenhum
--     ALTER DEFAULT PRIVILEGES existe no repo (auditoria itens 2–3).
--
-- ── ESCOPO E DESVIO TÉCNICO PROVADO ──────────────────────────────────────
-- Tabelas e sequências: correção SOMENTE no schema public, owners
-- postgres + supabase_admin, só PUBLIC/anon/authenticated. Nenhum schema
-- interno (auth/storage/extensions/graphql/…) é tocado; service_role não
-- é revogado nem concedido (preserva exatamente o default vigente dele —
-- o backend depende dele, migration 128; grant explícito por objeto
-- continua sendo o padrão das migrations).
-- Funções: regra só-schema NÃO fecha o nascimento — provado em PostgreSQL
-- isolado (Frente A): (1) sem regra global, função nova nasce com EXECUTE
-- a PUBLIC pelo padrão do PostgreSQL e o REVOKE IN SCHEMA public não o
-- remove (a entrada de schema nasce vazia e soma ao implícito/global);
-- (2) grant global soma ao de schema (revoke de schema não vence global).
-- Por isso, e só para o owner postgres (via principal: migrations manuais
-- rodam como postgres), esta migration também revoga EXECUTE de funções
-- de PUBLIC/anon/authenticated na regra GLOBAL desse owner. EFEITO GLOBAL
-- declarado: fora de public, função futura criada por postgres em qualquer
-- outro schema também nasce sem EXECUTE p/ PUBLIC/anon/authenticated
-- (service_role intocado; EXECUTE público futuro só com grant explícito
-- por objeto). Para supabase_admin NÃO se faz o revoke global (blast
-- radius na plataforma: funções internas futuras da plataforma poderiam
-- perder EXECUTE) — o resíduo "objeto criado por supabase_admin em public
-- ainda nasce amplo" é tratado pela decisão A+C de Jordão (2026-12-27):
-- extensão sempre WITH SCHEMA extensions + guard de CI/monitoramento
-- (docs/DB_DEFAULT_PRIVILEGES_153.md). B (revoke dele) não foi escolhida:
-- só via Supabase Support. Esta migration, sozinha, não fecha esse
-- nascimento — aplicada sem membership, pula supabase_admin com WARNING.
-- Types/domains: fora do escopo (USAGE implícito do PostgreSQL permanece).
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
--   select pg_get_userbyid(d.defaclrole) as owner,
--          coalesce(n.nspname,'(global)') as escopo, d.defaclobjtype,
--          d.defaclacl::text
--   from pg_default_acl d
--   left join pg_namespace n on n.oid = d.defaclnamespace
--   where pg_get_userbyid(d.defaclrole) in ('postgres','supabase_admin')
--   order by 1,2,3;
--   select current_user,
--          pg_has_role(current_user,'supabase_admin','member') as membro_supabase_admin;
-- A própria migration aborta se houver regra GLOBAL de tabelas/sequências
-- concedendo a PUBLIC/anon/authenticated (correção só-schema não venceria
-- o global — decisão de Jordão, não contorno silencioso) e avisa
-- (WARNING) se não puder alterar a regra de supabase_admin.
-- WARNING NÃO É PROVA DE CORREÇÃO: WARNING de membership/role inexistente/
-- sessão que não é postgres significa que os defaults DAQUELE owner NÃO
-- foram alterados (correção parcial, resíduo aberto). A pós-checagem só
-- cobre owners que a sessão pode alterar. Fechar exige reaplicar com
-- sessão membro daquele owner e reler pg_default_acl. Sucesso com WARNING
-- nunca relatar como "defaults de supabase_admin corrigidos".
--
-- ── ROLLBACK (gerado do pré-voo arquivado, nunca presumido) ──────────────
-- Para cada regra alterada, restaurar os privilégios EXATOS do pré-voo:
--   alter default privileges for role <owner> in schema public
--     grant <privilégios do pré-voo> on <tables|sequences|functions>
--     to <grantee>;
--   alter default privileges for role postgres  -- só funções/global
--     grant execute on functions to public;  -- se era o estado anterior
-- Confirmado a restaurar no mínimo (fato vivo): SELECT em tabelas futuras
-- p/ anon/authenticated na regra de postgres em public. Query geradora do
-- rollback a partir do inventário: docs/DB_DEFAULT_PRIVILEGES_153.md
-- (agrupamento explícito por owner/tipo/grantee; geração e execução dos
-- comandos gerados testadas em PG isolado no pgtest da 153).
-- Rollback não altera objetos existentes, só o nascimento futuro.

BEGIN;

DO $$
DECLARE
  v_owner text;
  v_global text;
BEGIN
  -- Pré-voo embutido: regra global de tabelas/sequências concedendo a
  -- PUBLIC/anon/authenticated tornaria a correção só-schema inócua
  -- (global soma ao schema). Abortar p/ decisão, nunca contornar.
  SELECT string_agg(format('%s/%s: %s', pg_get_userbyid(d.defaclrole),
                           d.defaclobjtype, d.defaclacl::text), '; ')
    INTO v_global
  FROM pg_default_acl d
  WHERE d.defaclnamespace = 0
    AND d.defaclobjtype IN ('r', 'S')
    AND pg_get_userbyid(d.defaclrole) IN ('postgres', 'supabase_admin')
    AND EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) a
                WHERE a.grantee = 0
                   OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'));
  IF v_global IS NOT NULL THEN
    RAISE EXCEPTION '153 abortada: regra GLOBAL de default privileges concede tabelas/sequências a PUBLIC/anon/authenticated (%). Correção só-schema não vence o global; decisão de Jordão antes de aplicar.', v_global;
  END IF;

  FOREACH v_owner IN ARRAY ARRAY['postgres', 'supabase_admin'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_owner) THEN
      RAISE WARNING '153: role % inexistente neste banco — regra ignorada', v_owner;
      CONTINUE;
    END IF;
    IF current_user <> v_owner
       AND NOT pg_has_role(current_user, v_owner, 'member') THEN
      -- Sem membership não há como alterar a regra de outra role.
      -- Não contornar: registrar o resíduo (gate decide). Este WARNING
      -- não é prova de correção dos defaults deste owner — é o oposto:
      -- eles NÃO foram alterados nesta execução.
      RAISE WARNING '153: sessão % sem membership em % — default privileges de % em public NÃO alterados (resíduo registrado)', current_user, v_owner, v_owner;
      CONTINUE;
    END IF;
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
      'REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated', v_owner);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
      'REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated', v_owner);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
      'REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated', v_owner);
    RAISE NOTICE '153: default privileges de % em public revogados p/ PUBLIC/anon/authenticated (service_role preservado)', v_owner;
  END LOOP;

  -- Funções do owner postgres: fechar também o EXECUTE implícito/global
  -- (ver desvio técnico provado no cabeçalho). service_role intocado.
  IF current_user = 'postgres'
     OR pg_has_role(current_user, 'postgres', 'member') THEN
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres
      REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
    RAISE NOTICE '153: EXECUTE global de funções futuras de postgres revogado de PUBLIC/anon/authenticated';
  ELSE
    RAISE WARNING '153: sessão % não é postgres nem membro — EXECUTE implícito de funções futuras NÃO fechado (resíduo)', current_user;
  END IF;

  -- Pós-checagem embutida: nenhuma regra de public (tabelas/sequências/
  -- funções) dos owners alteráveis pode conceder a PUBLIC/anon/authenticated,
  -- nem a regra GLOBAL de funções do owner postgres (o desvio provado).
  SELECT string_agg(format('%s/%s: %s', pg_get_userbyid(d.defaclrole),
                           d.defaclobjtype, d.defaclacl::text), '; ')
    INTO v_global
  FROM pg_default_acl d
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  WHERE ((n.nspname = 'public' AND d.defaclobjtype IN ('r', 'S', 'f'))
         OR (d.defaclnamespace = 0 AND d.defaclobjtype = 'f'
             AND pg_get_userbyid(d.defaclrole) = 'postgres'))
    AND pg_get_userbyid(d.defaclrole) IN ('postgres', 'supabase_admin')
    AND (current_user = pg_get_userbyid(d.defaclrole)
         OR pg_has_role(current_user, pg_get_userbyid(d.defaclrole), 'member'))
    AND EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) a
                WHERE a.grantee = 0
                   OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'));
  IF v_global IS NOT NULL THEN
    RAISE EXCEPTION '153 abortada na pós-checagem: regra de public ainda concede a PUBLIC/anon/authenticated (%)', v_global;
  END IF;
END $$;

COMMIT;
