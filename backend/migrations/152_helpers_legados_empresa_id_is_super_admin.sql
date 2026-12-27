-- Migration 152: versionar os helpers legados public.empresa_id() e
-- public.is_super_admin() (SECURITY DEFINER usados pelas policies de
-- configuracoes). NÃO aplicada por este PR — aplicação é gate de Jordão,
-- em janela própria, depois do pré-voo abaixo. Sem merge = sem aplicação.
--
-- ── DEFINIÇÃO VIVA CONFIRMADA (E2, leitura de 2026-12-27) ────────────────
-- Fonte: exportação E2 da leitura viva (PostgreSQL 17.6), 5 funções
-- (empresa_id, is_super_admin, rls_empresa_id, rls_is_company_admin,
-- rls_is_super_admin), todas: LANGUAGE sql, STABLE, SECURITY DEFINER,
-- owner postgres, search_path=public, pg_catalog, strict=false,
-- paralelismo 'u' (unsafe, padrão), retorna conjunto=false,
-- EXECUTE anon=false, authenticated=true, service_role=true,
-- sem ACL implícita de PUBLIC. Corpos vivos (prosrc, quebras CRLF no
-- banco; aqui normalizadas para LF, tokens idênticos):
--   empresa_id():      SELECT empresa_id FROM public.usuarios
--                      WHERE id = auth.uid();
--   is_super_admin():  SELECT EXISTS (SELECT 1 FROM public.usuarios
--                      WHERE id = auth.uid() AND tipo = 'admin'
--                        AND empresa_id IS NULL);
-- ACHADO QUE MOTIVOU ESTA CORREÇÃO: is_super_admin() viva usa
-- tipo='admin' AND empresa_id IS NULL — NÃO a coluna booleana
-- usuarios.is_super_admin (essa é o critério de rls_is_super_admin()).
-- A reconstrução anterior desta migration equivalia is_super_admin() a
-- rls_is_super_admin(); em ambiente novo/restore isso concederia super a
-- quem tem a coluna true sem ser admin sem empresa, e negaria a admin
-- sem empresa com a coluna false. Os dois helpers NÃO são equivalentes
-- e não devem ser unificados sem decisão própria.
-- empresa_id() ≡ rls_empresa_id() em comportamento (a viva qualifica
-- public.usuarios; a rls_* não qualifica — mesmo search_path fixo).
-- Ressalva de bytes: definicao_sha256 do E2 reproduz do CSV somente com
-- parse que preserva CRLF do corpo; normalizar CRLF→LF muda o hash sem
-- mudar a semântica. Pacote byte-preservante de conferência:
-- docs/DB_HELPERS_LEGADOS_152.md.
--
-- ── DEPENDÊNCIAS (E2b/E2c, 2026-12-27) ───────────────────────────────────
-- configuracoes tem 6 policies PERMISSIVE p/ authenticated:
--   super_admin_tudo_configuracoes (ALL, is_super_admin() nos dois lados);
--   usuario_empresa_{select,insert,update,delete}_configuracoes
--     (empresa_id = empresa_id());
--   "Admin pode tudo em configuracoes" (ALL, qual tipo='admin' por
--     subquery, with_check NULL — não chama helper legado).
-- EXECUTE de authenticated NÃO é revogado: as policies avaliam os
-- helpers como authenticated.
--
-- ── PRESERVAÇÃO DE COMPORTAMENTO ──────────────────────────────────────────
-- Se a função já existe (caso de produção), esta migration NÃO substitui
-- o corpo: só reafirma search_path e grants do contrato da 083. O corpo
-- versionado (critério vivo acima) só é criado se a função estiver
-- ausente (ambiente novo/restore). Retorno divergente de uuid/boolean
-- aborta sem corrigir em silêncio.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
-- Pacote SELECT byte-preservante (base64/hex + sha256 no servidor) em
-- docs/DB_HELPERS_LEGADOS_152.md. Gate: definição viva divergente da
-- acima (corpo, retorno, volatilidade, ACL) ⇒ corrigir ESTE arquivo
-- para a definição real e re-revisar antes de aplicar.
--
-- Rollback: se as funções já existiam, nada muda além de reafirmar
-- search_path/grants da 083 (rollback = nenhum). Se foram criadas por
-- esta migration num ambiente sem elas, rollback é DROP FUNCTION das
-- duas — somente após confirmar que nenhuma policy as referencia.

BEGIN;

DO $$
DECLARE
  v_ret text;
BEGIN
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
      STABLE SECURITY DEFINER
      SET search_path TO 'public', 'pg_catalog'
      AS $body$
  SELECT empresa_id FROM public.usuarios WHERE id = auth.uid();
$body$
    $create$;
    RAISE NOTICE '152: public.empresa_id() criada com o corpo vivo confirmado (E2)';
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
      STABLE SECURITY DEFINER
      SET search_path TO 'public', 'pg_catalog'
      AS $body$
  SELECT EXISTS (
    SELECT 1 FROM public.usuarios
    WHERE id = auth.uid() AND tipo = 'admin' AND empresa_id IS NULL
  );
$body$
    $create$;
    RAISE NOTICE '152: public.is_super_admin() criada com o critério vivo tipo=admin AND empresa_id IS NULL (E2)';
  END IF;
END $$;

-- Contrato da 083 reafirmado (idempotente), idêntico à ACL viva do E2:
-- {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}.
-- authenticated PERMANECE: as policies de configuracoes dependem dele.
ALTER FUNCTION public.empresa_id() SET search_path = public, pg_catalog;
REVOKE EXECUTE ON FUNCTION public.empresa_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.empresa_id() TO authenticated, service_role;

ALTER FUNCTION public.is_super_admin() SET search_path = public, pg_catalog;
REVOKE EXECUTE ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;

COMMIT;
