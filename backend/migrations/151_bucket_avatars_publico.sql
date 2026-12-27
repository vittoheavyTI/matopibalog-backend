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

-- Scanner da guarda (temporário, removido abaixo): devolve os buckets
-- nomeados por conjunções da ESPINHA AND da expressão decomposta por
-- pg_get_expr (pg_policies.qual/with_check) na forma exata
-- (bucket_id = '<bucket>'::text). Semântica: expressão verdadeira exige
-- TODAS as conjunções da espinha verdadeiras, logo um bucket da espinha
-- diferente de 'avatars' prova que a policy nunca alcança 'avatars' —
-- as demais conjunções (auth.uid(), foldername, OR interno, subquery)
-- só estreitam. OR no topo, NOT, <>, IN/ANY, CASE, função envolvendo a
-- igualdade ou qualquer forma fora da espinha devolvem conjunto vazio
-- (fail-closed: revisão manual no gate). NULL = expressão não analisável
-- (string/parênteses não fechados), também fail-closed. O scanner é
-- ciente de literais ''...'' e identificadores "..." — texto dentro de
-- literal nunca vira conjunção. pg_get_expr normaliza $$/E''/U&'' para
-- literal simples com aspas duplicadas e parentiza AND/OR, por isso a
-- gramática aceita é só a forma decomposta.
CREATE OR REPLACE FUNCTION pg_temp.matopiba_151_buckets_espinha(expr text)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
AS $fn$
DECLARE
  e text := btrim(expr);
  n int; i int; depth int; ch text;
  em_string boolean; em_ident boolean;
  fecha_em int;
  partes text[] := '{}'; inicio int;
  parte text; sub text[]; resultado text[] := '{}'; m text[];
BEGIN
  IF e IS NULL OR e = '' THEN RETURN NULL; END IF;
  n := length(e);
  -- Remove um par de parênteses que envolva a expressão inteira.
  IF left(e, 1) = '(' AND right(e, 1) = ')' THEN
    depth := 0; em_string := false; em_ident := false; fecha_em := NULL;
    i := 1;
    WHILE i <= n LOOP
      ch := substring(e, i, 1);
      IF em_string THEN
        IF ch = '''' THEN
          IF substring(e, i + 1, 1) = '''' THEN i := i + 1; ELSE em_string := false; END IF;
        END IF;
      ELSIF em_ident THEN
        IF ch = '"' THEN
          IF substring(e, i + 1, 1) = '"' THEN i := i + 1; ELSE em_ident := false; END IF;
        END IF;
      ELSIF ch = '''' THEN em_string := true;
      ELSIF ch = '"' THEN em_ident := true;
      ELSIF ch = '(' THEN depth := depth + 1;
      ELSIF ch = ')' THEN
        depth := depth - 1;
        IF depth = 0 THEN fecha_em := i; EXIT; END IF;
        IF depth < 0 THEN RETURN NULL; END IF;
      END IF;
      i := i + 1;
    END LOOP;
    IF em_string OR em_ident OR fecha_em IS NULL THEN RETURN NULL; END IF;
    IF fecha_em = n THEN
      RETURN pg_temp.matopiba_151_buckets_espinha(substring(e, 2, n - 2));
    END IF;
    -- Parêntese inicial não envolve tudo (ex.: COALESCE(...)): cai para
    -- a divisão/átomo abaixo, que não reconhece bucket fora da espinha.
  END IF;
  -- Divide por AND/OR de topo (profundidade 0, fora de literal/ident).
  depth := 0; em_string := false; em_ident := false; inicio := 1; i := 1;
  WHILE i <= n LOOP
    ch := substring(e, i, 1);
    IF em_string THEN
      IF ch = '''' THEN
        IF substring(e, i + 1, 1) = '''' THEN i := i + 1; ELSE em_string := false; END IF;
      END IF;
    ELSIF em_ident THEN
      IF ch = '"' THEN
        IF substring(e, i + 1, 1) = '"' THEN i := i + 1; ELSE em_ident := false; END IF;
      END IF;
    ELSIF ch = '''' THEN em_string := true;
    ELSIF ch = '"' THEN em_ident := true;
    ELSIF ch = '(' THEN depth := depth + 1;
    ELSIF ch = ')' THEN
      depth := depth - 1;
      IF depth < 0 THEN RETURN NULL; END IF;
    ELSIF depth = 0 AND substring(e, i, 4) IN
        (' OR ', ' OR' || chr(10), chr(10) || 'OR ', chr(10) || 'OR' || chr(10)) THEN
      -- OR de topo: igualdade de bucket dentro dele não restringe nada.
      -- (pg_get_expr emite AND/OR com newline junto a CASE.)
      RETURN '{}'::text[];
    ELSIF depth = 0 AND substring(e, i, 5) IN
        (' AND ', ' AND' || chr(10), chr(10) || 'AND ', chr(10) || 'AND' || chr(10)) THEN
      partes := partes || substring(e, inicio, i - inicio);
      inicio := i + 5;
      i := i + 4;
    END IF;
    i := i + 1;
  END LOOP;
  IF em_string OR em_ident OR depth <> 0 THEN RETURN NULL; END IF;
  IF cardinality(partes) = 0 THEN
    -- Átomo: só a igualdade exata de bucket conta.
    m := regexp_match(e, '^bucket_id = ''([a-z0-9][a-z0-9_-]*)''::text$');
    IF m IS NULL THEN RETURN '{}'::text[]; END IF;
    RETURN ARRAY[m[1]];
  END IF;
  partes := partes || substring(e, inicio);
  FOREACH parte IN ARRAY partes LOOP
    sub := pg_temp.matopiba_151_buckets_espinha(parte);
    IF sub IS NULL THEN RETURN NULL; END IF;
    resultado := resultado || sub;
  END LOOP;
  RETURN resultado;
END;
$fn$;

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
  -- em storage.objects ABORTA, salvo prova de que ela nunca alcança
  -- 'avatars': a espinha AND da expressão (qual/with_check conforme o
  -- comando; UPDATE/ALL sem WITH CHECK reutiliza o USING, como o
  -- PostgreSQL) contém igualdade exata (bucket_id = '<outro>'::text) e
  -- nenhuma igualdade da espinha nomeia 'avatars'; em UPDATE/ALL os dois
  -- lados nomeiam o mesmo conjunto de buckets. Policy restritiva não
  -- concede acesso e não entra na guarda; SELECT idem (leitura do bucket
  -- público é a do próprio bucket). Qualquer outra forma exige revisão
  -- manual no gate, não heurística.
  -- (2026-12-27: a versão anterior só aceitava a igualdade NUA, sem AND,
  -- e rejeitava policy legítima limitada a outro bucket com conjunção
  -- adicional — ex.: bucket 'documentos' AND auth.uid() IS NOT NULL —
  -- e UPDATE/ALL só com USING, cujo with_check é NULL em pg_policies.)
  -- Sem RLS ligado em storage.objects, policy nenhuma protege: grant de
  -- tabela decide e a guarda abaixo seria teatro. Fail-closed.
  IF NOT EXISTS (SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'storage' AND c.relname = 'objects'
        AND c.relrowsecurity) THEN
    RAISE EXCEPTION 'RLS desligado em storage.objects; revisar antes de aplicar 151';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies p
    CROSS JOIN LATERAL (SELECT
      pg_temp.matopiba_151_buckets_espinha(p.qual) AS b_qual,
      pg_temp.matopiba_151_buckets_espinha(COALESCE(p.with_check, p.qual)) AS b_check
    ) g
    WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
      AND p.permissive = 'PERMISSIVE'
      AND p.cmd IN ('INSERT','UPDATE','DELETE','ALL')
      -- Role alcançável por anon/authenticated também conta: policy p/
      -- role custom herdada (GRANT papel TO authenticated) concede a
      -- quem herda, mesmo sem nomear authenticated. PUBLIC idem.
      AND EXISTS (SELECT 1 FROM unnest(p.roles) AS r(role)
        WHERE r.role = 'public'
           OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
               AND pg_has_role('anon', r.role::text, 'member'))
           OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
               AND pg_has_role('authenticated', r.role::text, 'member')))
      AND NOT (
        CASE p.cmd
          WHEN 'INSERT' THEN
            g.b_check IS NOT NULL AND cardinality(g.b_check) > 0
            AND NOT ('avatars' = ANY (g.b_check))
          WHEN 'DELETE' THEN
            g.b_qual IS NOT NULL AND cardinality(g.b_qual) > 0
            AND NOT ('avatars' = ANY (g.b_qual))
          ELSE -- UPDATE / ALL: os dois lados, mesmo conjunto de buckets
            g.b_qual IS NOT NULL AND cardinality(g.b_qual) > 0
            AND NOT ('avatars' = ANY (g.b_qual))
            AND g.b_check IS NOT NULL AND cardinality(g.b_check) > 0
            AND NOT ('avatars' = ANY (g.b_check))
            AND (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(g.b_qual) AS x)
              = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(g.b_check) AS x)
        END
      )
  ) THEN
    RAISE EXCEPTION 'policy de escrita anon/authenticated/PUBLIC em storage.objects sem prova de não alcançar o bucket avatars; revisar antes de aplicar 151';
  END IF;
END $$;

DROP FUNCTION pg_temp.matopiba_151_buckets_espinha(text);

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
--   -- esperado: nenhuma, ou só as cuja espinha AND nomeia outro bucket
--   -- (bucket_id = '<outro-bucket>'::text) admitidas pela guarda
--   -- (backend grava via service_role, que ignora RLS)
-- ROLLBACK (só se nenhum avatar novo tiver sido gravado no bucket):
--   DELETE FROM storage.buckets WHERE id = 'avatars';
--   -- com objetos dentro, esvaziar antes; foto_url já regravada para o
--   -- bucket novo quebraria — por isso o rollback real é voltar o código
--   -- ao caminho legado e manter o bucket.
