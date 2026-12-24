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

DO $$
DECLARE existente storage.buckets%ROWTYPE;
BEGIN
  SELECT * INTO existente FROM storage.buckets WHERE id = 'avatars';
  IF FOUND AND (existente.name <> 'avatars' OR existente.public IS NOT TRUE
      OR existente.file_size_limit IS DISTINCT FROM 10485760
      OR existente.allowed_mime_types IS DISTINCT FROM ARRAY['image/jpeg','image/png','image/webp']) THEN
    RAISE EXCEPTION 'bucket avatars já existe com configuração divergente; inventariar antes de aplicar 151';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
             WHERE schemaname = 'storage' AND tablename = 'objects'
               AND roles && ARRAY['anon','authenticated','public']::name[]
               AND (COALESCE(qual,'') LIKE '%avatars%' OR COALESCE(with_check,'') LIKE '%avatars%'
                    OR (COALESCE(qual,'') NOT LIKE '%bucket_id%' AND COALESCE(with_check,'') NOT LIKE '%bucket_id%'))) THEN
    RAISE EXCEPTION 'policy anon/authenticated genérica ou para avatars já existe; revisar antes de aplicar 151';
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
--   SELECT policyname, cmd, roles FROM pg_policies
--    WHERE schemaname = 'storage' AND tablename = 'objects'
--      AND (qual LIKE '%avatars%' OR with_check LIKE '%avatars%');
--   -- esperado: nenhuma policy de escrita p/ anon/authenticated
--   -- (backend grava via service_role, que ignora RLS)
-- ROLLBACK (só se nenhum avatar novo tiver sido gravado no bucket):
--   DELETE FROM storage.buckets WHERE id = 'avatars';
--   -- com objetos dentro, esvaziar antes; foto_url já regravada para o
--   -- bucket novo quebraria — por isso o rollback real é voltar o código
--   -- ao caminho legado e manter o bucket.
