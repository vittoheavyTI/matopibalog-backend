-- Migration 151: bucket público `avatars` (foto de perfil).
-- NÃO aplicada por este PR — aplicação é gate de Jordão, em janela própria,
-- ANTES do flip de `comprovantes` para privado (ver
-- docs/BUCKET_COMPROVANTES_PRIVADO.md).
--
-- Por quê: avatar hoje vive em comprovantes/avatars/<uid>/... com URL
-- pública em usuarios.foto_url, lida direto por painel/app. É o único
-- getPublicUrl restante e o bloqueador para privatizar `comprovantes`
-- (documento financeiro). Avatar não é dado sensível e precisa de URL
-- estável/cacheável; bucket público próprio resolve sem signed URL,
-- sem mudar consumidores e sem APK novo.
--
-- Escopo estrito: só cria o bucket `avatars` se ausente. Se já existir
-- com configuração divergente, ABORTA sem alterar nada (estado anterior
-- deve ser inventariado e decidido no gate; nada é sobrescrito em silêncio). Não toca
-- `comprovantes`, policies, RLS nem dados. Escrita continua exclusiva do
-- backend (service_role ignora RLS); nenhuma policy de escrita para
-- anon/authenticated é criada — leitura pública é a do bucket público.
-- Limites espelham o middleware de upload (10 MiB, JPEG/PNG/WebP com
-- magic bytes). Idempotente: reaplicar com a mesma configuração é no-op;
-- configuração divergente aborta (ver guarda acima).

BEGIN;
LOCK TABLE storage.buckets IN EXCLUSIVE MODE;
-- Trava DDL de policy concorrente entre a guarda abaixo e o INSERT
-- (CREATE/ALTER/DROP POLICY pede SHARE ROW EXCLUSIVE na tabela).
LOCK TABLE storage.objects IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE existente storage.buckets%ROWTYPE;
BEGIN
  SELECT * INTO existente FROM storage.buckets WHERE id = 'avatars';
  IF FOUND AND (existente.name <> 'avatars' OR existente.public IS NOT TRUE
      OR existente.file_size_limit IS DISTINCT FROM 10485760
      OR existente.allowed_mime_types IS DISTINCT FROM ARRAY['image/jpeg','image/png','image/webp']) THEN
    RAISE EXCEPTION 'bucket avatars já existe com configuração divergente; inventariar antes de aplicar 151';
  END IF;
  -- Guarda de escrita (fail-closed): QUALQUER policy PERMISSIVE de escrita
  -- (INSERT/UPDATE/DELETE/ALL) aplicável a anon, authenticated ou PUBLIC
  -- em storage.objects ABORTA — procurar 'bucket_id'/'avatars' no texto
  -- da expressão NÃO prova restrição (ex.: WITH CHECK com bucket_id e
  -- OR true passaria). Única exceção comprovadamente segura: expressão
  -- EXATA, sem AND/OR/função, restringindo a um único bucket DIFERENTE
  -- de 'avatars' — qual e with_check conforme o comando (INSERT só
  -- with_check; DELETE só qual; UPDATE/ALL os dois, mesmo bucket).
  -- Policy restritiva não concede acesso e não entra na guarda; SELECT
  -- idem (leitura do bucket público é a do próprio bucket). Qualquer
  -- outra forma exige revisão manual no gate, não heurística.
  IF EXISTS (
    SELECT 1 FROM pg_policies p
    WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
      AND p.permissive = 'PERMISSIVE'
      AND p.cmd IN ('INSERT','UPDATE','DELETE','ALL')
      AND p.roles && ARRAY['anon','authenticated','public']::name[]
      AND NOT (
        CASE p.cmd
          WHEN 'INSERT' THEN
            COALESCE(p.with_check,'') ~ '^\(bucket_id = ''[a-z0-9][a-z0-9_-]*''::text\)$'
            AND substring(p.with_check from '''([a-z0-9][a-z0-9_-]*)''') <> 'avatars'
          WHEN 'DELETE' THEN
            COALESCE(p.qual,'') ~ '^\(bucket_id = ''[a-z0-9][a-z0-9_-]*''::text\)$'
            AND substring(p.qual from '''([a-z0-9][a-z0-9_-]*)''') <> 'avatars'
          ELSE -- UPDATE / ALL: os dois lados exatos, mesmo bucket
            COALESCE(p.qual,'') ~ '^\(bucket_id = ''[a-z0-9][a-z0-9_-]*''::text\)$'
            AND COALESCE(p.with_check,'') ~ '^\(bucket_id = ''[a-z0-9][a-z0-9_-]*''::text\)$'
            AND substring(p.qual from '''([a-z0-9][a-z0-9_-]*)''') <> 'avatars'
            AND substring(p.qual from '''([a-z0-9][a-z0-9_-]*)''')
                = substring(p.with_check from '''([a-z0-9][a-z0-9_-]*)''')
        END
      )
  ) THEN
    RAISE EXCEPTION 'policy de escrita anon/authenticated/PUBLIC em storage.objects sem restrição exata a outro bucket; revisar antes de aplicar 151';
  END IF;
END $$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avatars', 'avatars', true, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'avatars' AND name = 'avatars'
      AND public IS TRUE AND file_size_limit = 10485760
      AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']) THEN
    RAISE EXCEPTION 'bucket avatars não convergiu para a configuração da 151';
  END IF;
END $$;

COMMIT;

-- VALIDAÇÃO (somente leitura, pós-aplicação):
--   SELECT id, public, file_size_limit, allowed_mime_types
--     FROM storage.buckets WHERE id = 'avatars';
--   -- esperado: public=true, 10485760, {image/jpeg,image/png,image/webp}
--   SELECT policyname, cmd, permissive, roles, qual, with_check
--     FROM pg_policies
--    WHERE schemaname = 'storage' AND tablename = 'objects'
--      AND permissive = 'PERMISSIVE'
--      AND cmd IN ('INSERT','UPDATE','DELETE','ALL')
--      AND roles && ARRAY['anon','authenticated','public']::name[];
--   -- esperado: nenhuma, ou só as de expressão exata
--   -- (bucket_id = '<outro-bucket>'::text) admitidas pela guarda
--   -- (backend grava via service_role, que ignora RLS)
-- ROLLBACK (só se nenhum avatar novo tiver sido gravado no bucket):
--   DELETE FROM storage.buckets WHERE id = 'avatars';
--   -- com objetos dentro, esvaziar antes; foto_url já regravada para o
--   -- bucket novo quebraria — por isso o rollback real é voltar o código
--   -- ao caminho legado e manter o bucket.
