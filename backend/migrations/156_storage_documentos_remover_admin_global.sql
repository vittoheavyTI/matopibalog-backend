-- Migration 156: remover a policy "Admin ve documentos da empresa"
-- (storage.objects, bucket documentos) — preparada, NÃO aplicada.
-- Aplicação é gate de Jordão, em janela própria, depois do pré-voo abaixo.
-- Merge ≠ aplicação; sem merge = sem aplicação.
--
-- ── ACHADO (E1b, leitura viva de 2026-12-27) ─────────────────────────────
-- storage.objects tem 4 policies do bucket `documentos`:
--   1. "Admin ve documentos da empresa" — SELECT, authenticated, qual:
--        ((bucket_id = 'documentos'::text) AND
--         (((SELECT usuarios.tipo FROM usuarios
--             WHERE (usuarios.id = auth.uid())) = 'admin'::text)
--          OR ((storage.foldername(name))[1] =
--              (SELECT (usuarios.empresa_id)::text FROM usuarios
--                WHERE (usuarios.id = auth.uid())))))
--      O ramo `tipo='admin'` NÃO filtra empresa. E tipo='admin' é a classe
--      legada de conta interna: todo usuário interno do painel (inclusive
--      Operador), o dono do cadastro público e o admin de autônomo nascem
--      tipo='admin' COM empresa_id (ver migration 154). Logo qualquer
--      usuário interno de qualquer empresa lê (lista/baixa via Storage API
--      autenticada) os objetos de TODAS as empresas no bucket documentos.
--   2. "Empresa ve seus documentos" — SELECT, authenticated, só a pasta
--      da própria empresa ((storage.foldername(name))[1] = empresa_id).
--   3. "Empresa faz upload" — INSERT, authenticated, só a própria pasta.
--   4. "Backend service upload" — INSERT, service_role, bucket documentos.
--
-- A policy 1 é redundante para o acesso legítimo: quem é da empresa já lê
-- pela policy 2; o backend usa service_role (bypass de RLS). O único
-- acesso que ela acrescenta é o cross-tenant (e a leitura direta do
-- superadmin sem empresa, que não é caminho do produto — suporte lê pelo
-- backend). Mesmo padrão latente da 154: vale sempre que authenticated
-- tiver acesso ao Storage, que é o desenho normal da Storage API.
--
-- ── CORREÇÃO ─────────────────────────────────────────────────────────────
-- DROP somente da policy 1. Restam, sem alteração: leitura/upload só da
-- própria pasta (2/3) e upload do backend (4). Não toca bucket, objetos,
-- grants nem policies de outros buckets.
--
-- ── GUARDA FAIL-CLOSED ───────────────────────────────────────────────────
-- Escopo da guarda: policies de storage.objects cuja expressão referencia
-- o bucket 'documentos' (o conjunto literal E1b acima), mais qualquer
-- policy PERMISSIVE de anon/authenticated/PUBLIC sem restrição de bucket
-- na expressão relevante (alcançaria documentos por fora do conjunto).
-- Aborta sem tocar em nada se:
--   * houver policy do bucket documentos fora do conjunto E1b;
--   * qualquer policy do conjunto divergir do literal E1b (nome, comando,
--     roles, permissive, qual, with_check);
--   * a policy alvo já estiver ausente mas alguma das 3 restantes também
--     estiver (estado parcial não é declarado corrigido);
--   * existir policy permissiva anon/authenticated/PUBLIC sem `bucket_id`
--     na expressão (qual p/ SELECT/DELETE, with_check p/ INSERT,
--     ambos p/ UPDATE/ALL) — alcance irrestrito a revisar no gate.
-- Policies restritas a outros buckets não são tocadas nem bloqueiam.
-- Ambiente sem storage.objects ou sem nenhuma policy do bucket (restore
-- só de migrations): nada a remover — NOTICE, sem criar policy alguma.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
--   SELECT policyname, permissive, roles, cmd, qual, with_check
--     FROM pg_policies
--    WHERE schemaname='storage' AND tablename='objects'
--    ORDER BY policyname;
--   SELECT id, public FROM storage.buckets WHERE id='documentos';
-- Gate: conjunto do bucket divergente do E1b ⇒ re-revisar antes de
-- aplicar. Pós-voo: repetir a 1ª consulta (3 policies do bucket, sem a
-- "Admin ve documentos da empresa") e registrar em
-- docs/MIGRATIONS_APLICADAS.md.
--
-- Rollback (só com autorização expressa; reabre o vazamento cross-tenant):
--   CREATE POLICY "Admin ve documentos da empresa" ON storage.objects
--     FOR SELECT TO authenticated
--     USING ((bucket_id = 'documentos'::text) AND
--            (((SELECT usuarios.tipo FROM usuarios
--                WHERE (usuarios.id = auth.uid())) = 'admin'::text)
--             OR ((storage.foldername(name))[1] =
--                 (SELECT (usuarios.empresa_id)::text FROM usuarios
--                   WHERE (usuarios.id = auth.uid())))));

BEGIN;

DO $$
DECLARE
  v_esperadas CONSTANT text[] := ARRAY[
    'Admin ve documentos da empresa',
    'Backend service upload',
    'Empresa faz upload',
    'Empresa ve seus documentos'];
  v_presentes text[];
  v_desconhecidas text[];
  v_divergentes text[];
  v_irrestritas text[];
  v_admin_presente boolean;
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE '156: storage.objects ausente; nada a remover';
    RETURN;
  END IF;

  LOCK TABLE storage.objects IN SHARE ROW EXCLUSIVE MODE;

  -- Conjunto do bucket documentos (expressão referencia o bucket).
  SELECT COALESCE(array_agg(policyname ORDER BY policyname), '{}')
    INTO v_presentes
    FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND (COALESCE(qual, '') LIKE '%''documentos''::text%'
          OR COALESCE(with_check, '') LIKE '%''documentos''::text%');

  IF cardinality(v_presentes) = 0 THEN
    RAISE NOTICE '156: nenhuma policy do bucket documentos (ambiente sem o legado); nada a remover';
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(p ORDER BY p), '{}') INTO v_desconhecidas
    FROM unnest(v_presentes) AS p
   WHERE NOT (p = ANY (v_esperadas));
  IF cardinality(v_desconhecidas) > 0 THEN
    RAISE EXCEPTION '156 abortada: policies inesperadas do bucket documentos (%); revisão manual no gate',
      array_to_string(v_desconhecidas, ', ');
  END IF;

  -- Literal E1b campo a campo. A alvo pode já estar ausente (reaplicação);
  -- as 3 restantes são obrigatórias sempre que houver qualquer policy do
  -- conjunto — sem elas, remover a alvo trancaria leitura/upload legítimos.
  WITH esperado(policyname, roles, cmd, qual, with_check) AS (VALUES
    ('Admin ve documentos da empresa', '{authenticated}', 'SELECT',
     E'((bucket_id = ''documentos''::text) AND ((( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = ''admin''::text) OR ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())))))',
     NULL::text),
    ('Backend service upload', '{service_role}', 'INSERT',
     NULL::text, '(bucket_id = ''documentos''::text)'),
    ('Empresa faz upload', '{authenticated}', 'INSERT',
     NULL::text,
     E'((bucket_id = ''documentos''::text) AND ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))))'),
    ('Empresa ve seus documentos', '{authenticated}', 'SELECT',
     E'((bucket_id = ''documentos''::text) AND ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))))',
     NULL::text)
  )
  SELECT COALESCE(array_agg(e.policyname ORDER BY e.policyname), '{}')
    INTO v_divergentes
    FROM esperado e
    LEFT JOIN pg_policies p
      ON p.schemaname = 'storage' AND p.tablename = 'objects'
     AND p.policyname = e.policyname
   WHERE (e.policyname <> 'Admin ve documentos da empresa'
          AND p.policyname IS NULL)
      OR (p.policyname IS NOT NULL AND (
            p.permissive <> 'PERMISSIVE'
         OR p.roles::text <> e.roles
         OR p.cmd <> e.cmd
         OR p.qual IS DISTINCT FROM e.qual
         OR p.with_check IS DISTINCT FROM e.with_check));
  IF cardinality(v_divergentes) > 0 THEN
    RAISE EXCEPTION '156 abortada: policies divergentes/ausentes do bucket documentos (%); conferir pré-voo E1b e re-revisar',
      array_to_string(v_divergentes, ', ');
  END IF;

  -- Nenhuma outra policy permissiva de anon/authenticated/PUBLIC pode
  -- alcançar o bucket por fora do conjunto: expressão relevante sem
  -- bucket_id = alcance irrestrito (service_role é o backend, isento).
  SELECT COALESCE(array_agg(policyname ORDER BY policyname), '{}')
    INTO v_irrestritas
    FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND permissive = 'PERMISSIVE'
     AND roles && ARRAY['anon', 'authenticated', 'public']::name[]
     AND NOT (policyname = ANY (v_esperadas))
     AND CASE cmd
           WHEN 'SELECT' THEN COALESCE(qual, '') NOT LIKE '%bucket_id%'
           WHEN 'DELETE' THEN COALESCE(qual, '') NOT LIKE '%bucket_id%'
           WHEN 'INSERT' THEN COALESCE(with_check, '') NOT LIKE '%bucket_id%'
           ELSE COALESCE(qual, '') NOT LIKE '%bucket_id%'
                OR COALESCE(with_check, '') NOT LIKE '%bucket_id%'
         END;
  IF cardinality(v_irrestritas) > 0 THEN
    RAISE EXCEPTION '156 abortada: policies permissivas sem restrição de bucket em storage.objects (%); revisão manual no gate',
      array_to_string(v_irrestritas, ', ');
  END IF;

  v_admin_presente := 'Admin ve documentos da empresa' = ANY (v_presentes);
  IF v_admin_presente THEN
    DROP POLICY "Admin ve documentos da empresa" ON storage.objects;
    RAISE NOTICE '156: policy "Admin ve documentos da empresa" removida';
  ELSE
    RAISE NOTICE '156: policy alvo já ausente; conjunto restante íntegro (idempotente)';
  END IF;
END $$;

COMMIT;
