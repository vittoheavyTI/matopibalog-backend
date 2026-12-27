-- Migration 154: remover a policy global "Admin pode tudo em configuracoes"
-- (preparada, NÃO aplicada — aplicação é gate de Jordão, em janela própria,
-- depois do pré-voo abaixo. Sem merge = sem aplicação; merge ≠ aplicação).
--
-- ── ACHADO (E2c, leitura viva de 2026-12-27) ─────────────────────────────
-- public.configuracoes tem 6 policies PERMISSIVE para authenticated:
--   1. "Admin pode tudo em configuracoes" — FOR ALL, with_check NULL
--      (o PostgreSQL reutiliza o USING como WITH CHECK), qual literal:
--        (( SELECT usuarios.tipo
--           FROM usuarios
--          WHERE (usuarios.id = auth.uid())) = 'admin'::text)
--      Sem filtro de empresa: qualquer usuarios.tipo='admin', mesmo com
--      empresa_id preenchido, lê/insere/atualiza/apaga TODAS as linhas.
--   2. super_admin_tudo_configuracoes — FOR ALL,
--      USING/WITH CHECK is_super_admin()
--      (critério vivo E2: tipo='admin' AND empresa_id IS NULL).
--   3-6. usuario_empresa_{select,insert,update,delete}_configuracoes —
--      empresa_id = empresa_id() (a empresa do próprio usuário).
--
-- tipo='admin' NÃO é papel de administrador no produto atual: é a classe
-- legada de conta interna. Todo usuário interno criado pelo painel
-- (adminController.createUsuario, inclusive Operador/Gerente/Financeiro),
-- o dono criado no cadastro público de empresa
-- (authController.registerEmpresa) e o administrador de autônomo nascem
-- tipo='admin' COM empresa_id. Logo a policy 1 concede, a qualquer
-- usuário interno de qualquer empresa, acesso total a configuracoes —
-- inclusive à linha global id=1, cujo blob dados carrega configuração de
-- sistema e integrações da plataforma (ex.: integracao_asaas) — sempre
-- que authenticated tiver grant DML na tabela. A migration 150 (aplicada
-- em 2026-12-24) revogou grants diretos de anon/authenticated, o que
-- torna a policy latente hoje; ela volta a valer integralmente se um
-- grant for restaurado (default privileges, restore, grant manual).
-- Policy errada não se mantém porque o grant está revogado.
--
-- ── CORREÇÃO ──────────────────────────────────────────────────────────────
-- DROP somente da policy 1. Restam, sem alteração:
--   * usuário de empresa (admin ou não): só linhas da própria empresa
--     (usuario_empresa_*), nenhum privilégio implícito por tipo='admin';
--   * superadmin global autorizado (is_super_admin(): admin sem
--     empresa): todas as linhas (super_admin_tudo_configuracoes).
-- Não toca grants, helpers, dados nem as outras 5 policies. Backend usa
-- service_role (bypass de RLS) e não depende da policy removida.
-- RLS é (re)assegurada ENABLE (sem FORCE): se estivesse desligada, as
-- policies restantes seriam inertes e a correção, ilusória.
--
-- ── GUARDA FAIL-CLOSED ────────────────────────────────────────────────────
-- Aborta sem tocar em nada se:
--   * existir qualquer policy em configuracoes fora do conjunto esperado
--     (as 6 do E2c antes; as 5 restantes depois — idempotência);
--   * qualquer policy do conjunto divergir do literal E2c (nome, comando,
--     roles, permissive, qual, with_check) — divergência é revisão
--     manual no gate, nunca correção silenciosa;
--   * a policy global já estiver ausente mas alguma das 5 restantes
--     também estiver (estado parcial não é declarado corrigido).
-- Ambiente sem nenhuma das 6 (restore só de migrations, onde as policies
-- legadas nunca foram versionadas): nada a remover e nenhum privilégio
-- global presente — conclui com NOTICE, sem criar policy alguma.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ──────────
--   SELECT policyname, permissive, roles, cmd, qual, with_check
--     FROM pg_policies
--    WHERE schemaname='public' AND tablename='configuracoes'
--    ORDER BY policyname;
--   SELECT relrowsecurity, relforcerowsecurity FROM pg_class
--    WHERE oid='public.configuracoes'::regclass;
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--    WHERE table_schema='public' AND table_name='configuracoes'
--      AND grantee IN ('anon','authenticated','PUBLIC');
-- Gate: conjunto divergente do E2c ⇒ re-revisar esta migration antes de
-- aplicar. Pós-voo: repetir a 1ª consulta (5 policies, sem a global) e
-- registrar em docs/MIGRATIONS_APLICADAS.md.
--
-- Rollback (só com autorização expressa; reabre o vazamento cross-tenant):
--   CREATE POLICY "Admin pode tudo em configuracoes"
--     ON public.configuracoes FOR ALL TO authenticated
--     USING ((( SELECT usuarios.tipo FROM usuarios
--               WHERE (usuarios.id = auth.uid())) = 'admin'::text));

BEGIN;

DO $$
DECLARE
  v_esperadas CONSTANT text[] := ARRAY[
    'Admin pode tudo em configuracoes',
    'super_admin_tudo_configuracoes',
    'usuario_empresa_delete_configuracoes',
    'usuario_empresa_insert_configuracoes',
    'usuario_empresa_select_configuracoes',
    'usuario_empresa_update_configuracoes'];
  v_presentes text[];
  v_desconhecidas text[];
  v_divergentes text[];
  v_admin_presente boolean;
BEGIN
  -- Restore só de migrations pode não ter a tabela legada: sem tabela não
  -- há privilégio global a remover. Qualquer outro estado segue a guarda.
  IF to_regclass('public.configuracoes') IS NULL THEN
    RAISE NOTICE '154: public.configuracoes ausente; nada a remover';
    RETURN;
  END IF;

  LOCK TABLE public.configuracoes IN SHARE ROW EXCLUSIVE MODE;

  SELECT COALESCE(array_agg(policyname ORDER BY policyname), '{}')
    INTO v_presentes
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'configuracoes';

  IF cardinality(v_presentes) = 0 THEN
    RAISE NOTICE '154: nenhuma policy em configuracoes (ambiente sem o legado); nada a remover';
    ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(p ORDER BY p), '{}') INTO v_desconhecidas
    FROM unnest(v_presentes) AS p
   WHERE NOT (p = ANY (v_esperadas));
  IF cardinality(v_desconhecidas) > 0 THEN
    RAISE EXCEPTION '154 abortada: policies inesperadas em configuracoes (%); revisão manual no gate',
      array_to_string(v_desconhecidas, ', ');
  END IF;

  -- Literal E2c campo a campo. A policy global pode já estar ausente
  -- (reaplicação); as 5 restantes são obrigatórias sempre que houver
  -- qualquer policy do conjunto — sem super_admin_tudo, remover a global
  -- trancaria o superadmin; sem usuario_empresa_*, trancaria a empresa.
  WITH esperado(policyname, cmd, qual, with_check) AS (VALUES
    ('Admin pode tudo em configuracoes', 'ALL',
     E'(( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = ''admin''::text)',
     NULL::text),
    ('super_admin_tudo_configuracoes', 'ALL',
     'is_super_admin()', 'is_super_admin()'),
    ('usuario_empresa_delete_configuracoes', 'DELETE',
     '(empresa_id = empresa_id())', NULL::text),
    ('usuario_empresa_insert_configuracoes', 'INSERT',
     NULL::text, '(empresa_id = empresa_id())'),
    ('usuario_empresa_select_configuracoes', 'SELECT',
     '(empresa_id = empresa_id())', NULL::text),
    ('usuario_empresa_update_configuracoes', 'UPDATE',
     '(empresa_id = empresa_id())', '(empresa_id = empresa_id())')
  )
  SELECT COALESCE(array_agg(e.policyname ORDER BY e.policyname), '{}')
    INTO v_divergentes
    FROM esperado e
    LEFT JOIN pg_policies p
      ON p.schemaname = 'public' AND p.tablename = 'configuracoes'
     AND p.policyname = e.policyname
   WHERE (e.policyname <> 'Admin pode tudo em configuracoes'
          AND p.policyname IS NULL)
      OR (p.policyname IS NOT NULL AND (
            p.permissive <> 'PERMISSIVE'
         OR p.roles::text <> '{authenticated}'
         OR p.cmd <> e.cmd
         OR p.qual IS DISTINCT FROM e.qual
         OR p.with_check IS DISTINCT FROM e.with_check));
  IF cardinality(v_divergentes) > 0 THEN
    RAISE EXCEPTION '154 abortada: policies divergentes/ausentes em configuracoes (%); conferir pré-voo E2c e re-revisar',
      array_to_string(v_divergentes, ', ');
  END IF;

  v_admin_presente := 'Admin pode tudo em configuracoes' = ANY (v_presentes);
  IF v_admin_presente THEN
    DROP POLICY "Admin pode tudo em configuracoes" ON public.configuracoes;
    RAISE NOTICE '154: policy global "Admin pode tudo em configuracoes" removida';
  ELSE
    RAISE NOTICE '154: policy global já ausente; conjunto restante íntegro (idempotente)';
  END IF;

  ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
END $$;

COMMIT;
