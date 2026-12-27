-- Migration 152: versionar os helpers legados public.empresa_id() e
-- public.is_super_admin() (SECURITY DEFINER usados pelas policies de
-- configuracoes). NÃO aplicada por este PR — aplicação é gate de Jordão,
-- em janela própria, depois do pré-voo abaixo. Sem merge = sem aplicação.
--
-- ── CONFIRMADO × RECONSTRUÇÃO (Frente A, 2026-12-27) ─────────────────────
-- Confirmado (leitura viva de Jordão + repo):
--   * empresa_id() é usada por 4 policies de configuracoes e
--     is_super_admin() por 1 (produção, 2026-12-27);
--   * assinatura sem argumentos: migration 083 usa
--     to_regprocedure('public.empresa_id()') / ('public.is_super_admin()'),
--     fixa search_path = public, pg_catalog, revoga EXECUTE de PUBLIC/anon
--     e concede a authenticated + service_role (contrato preservado aqui;
--     EXECUTE de authenticated NÃO é revogado — policies dependem dele);
--   * são SECURITY DEFINER legadas pré-015, sem CREATE FUNCTION no repo
--     (auditoria itens 2–3, 2026-12-27).
-- Reconstrução (NÃO é leitura da definição viva):
--   * corpo e tipo de retorno abaixo são reconstruídos do uso nas policies
--     de configuracoes + equivalência com os helpers canônicos rls_* da
--     migration 015: empresa_id() ≡ rls_empresa_id() (uuid da empresa do
--     auth.uid()) e is_super_admin() ≡ rls_is_super_admin() (boolean da
--     coluna usuarios.is_super_admin, COALESCE p/ false).
--   * critério de superadmin legado NÃO confirmado: a definição viva pode
--     usar a coluna is_super_admin (como rls_*), tipo='super_admin', ou
--     ambos. Se divergir, trocar o corpo pelo real ANTES de aplicar —
--     nunca aplicar a reconstrução por cima de um critério diferente.
--
-- ── PRESERVAÇÃO DE COMPORTAMENTO ──────────────────────────────────────────
-- Se a função já existe (caso de produção), esta migration NÃO substitui o
-- corpo: só reafirma search_path e grants do contrato da 083. O corpo
-- versionado só é criado se a função estiver ausente (ambiente novo /
-- restore). Assim, aplicar a 152 em produção não muda comportamento nem
-- se a reconstrução divergir do legado — mas o pré-voo continua obrigatório
-- para o versionamento ser fiel.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
--   select proname, pg_get_function_identity_arguments(oid) as assinatura,
--          pg_get_userbyid(proowner) as owner, prosecdef, provolatile,
--          proconfig, proacl::text, pg_get_functiondef(oid) as definicao
--   from pg_proc where pronamespace='public'::regnamespace
--     and proname in ('empresa_id','is_super_admin',
--                     'rls_empresa_id','rls_is_super_admin');
--   select policyname, cmd, roles, qual, with_check from pg_policies
--   where schemaname='public' and tablename='configuracoes' order by 1;
-- Gate: se a definição viva divergir da reconstrução (corpo, retorno,
-- volatilidade), corrigir ESTE arquivo para a definição real e re-revisar
-- antes de aplicar. Divergência não é detalhe: é o objeto da migration.
--
-- Rollback: se as funções já existiam, nada muda além de reafirmar
-- search_path/grants da 083 (rollback = nenhum). Se foram criadas por esta
-- migration num ambiente sem elas, rollback é DROP FUNCTION das duas —
-- somente após confirmar que nenhuma policy as referencia.

BEGIN;

DO $$
DECLARE
  v_ret text;
BEGIN
  -- empresa_id(): retorno uuid esperado (reconstrução). Existente com outro
  -- retorno = estado divergente do inventário: abortar, não "corrigir".
  IF to_regprocedure('public.empresa_id()') IS NOT NULL THEN
    SELECT format_type(prorettype, NULL) INTO v_ret
    FROM pg_proc WHERE oid = to_regprocedure('public.empresa_id()');
    IF v_ret <> 'uuid' THEN
      RAISE EXCEPTION '152 abortada: public.empresa_id() retorna % (esperado uuid); conferir definição viva no pré-voo', v_ret;
    END IF;
    RAISE NOTICE '152: public.empresa_id() já existe — corpo preservado, só search_path/grants reafirmados';
  ELSE
    EXECUTE $create$
      CREATE FUNCTION public.empresa_id()
      RETURNS uuid
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path = public, pg_catalog
      AS $body$
        SELECT empresa_id FROM usuarios WHERE id = auth.uid();
      $body$
    $create$;
    RAISE NOTICE '152: public.empresa_id() criada a partir da reconstrução versionada';
  END IF;

  IF to_regprocedure('public.is_super_admin()') IS NOT NULL THEN
    SELECT format_type(prorettype, NULL) INTO v_ret
    FROM pg_proc WHERE oid = to_regprocedure('public.is_super_admin()');
    IF v_ret <> 'boolean' THEN
      RAISE EXCEPTION '152 abortada: public.is_super_admin() retorna % (esperado boolean); conferir definição viva no pré-voo', v_ret;
    END IF;
    RAISE NOTICE '152: public.is_super_admin() já existe — corpo preservado, só search_path/grants reafirmados';
  ELSE
    EXECUTE $create$
      CREATE FUNCTION public.is_super_admin()
      RETURNS boolean
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path = public, pg_catalog
      AS $body$
        SELECT COALESCE(
          (SELECT is_super_admin FROM usuarios WHERE id = auth.uid()),
          false
        );
      $body$
    $create$;
    RAISE NOTICE '152: public.is_super_admin() criada a partir da reconstrução versionada';
  END IF;
END $$;

-- Contrato da 083 reafirmado (idempotente). authenticated PERMANECE:
-- as 5 policies de configuracoes avaliam estes helpers como authenticated.
ALTER FUNCTION public.empresa_id() SET search_path = public, pg_catalog;
REVOKE EXECUTE ON FUNCTION public.empresa_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.empresa_id() TO authenticated, service_role;

ALTER FUNCTION public.is_super_admin() SET search_path = public, pg_catalog;
REVOKE EXECUTE ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;

COMMIT;
