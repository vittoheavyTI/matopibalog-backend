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
-- Conjunto literal E1b: policy do bucket documentos fora do conjunto, ou
-- qualquer uma das 4 divergindo do literal (nome, comando, roles,
-- permissive, qual, with_check), ou restante ausente, aborta sem tocar em
-- nada. Nome esperado com expressão divergente também aborta (a isenção
-- abaixo só vale p/ o literal conferido).
--
-- Fora do conjunto E1b, NENHUMA heurística de texto: procurar
-- 'documentos'/bucket_id na expressão não prova restrição — bypasses
-- conhecidos da guarda anterior (LIKE): bucket_id <> 'comprovantes',
-- (bucket_id = 'comprovantes'::text) OR true, cast
-- 'documentos'::character varying e policy p/ role custom herdada por
-- authenticated (GRANT papel TO authenticated) alcançavam documentos sem
-- abortar. Correção (mesmo scanner da 151/PR #913): qualquer policy
-- PERMISSIVE alcançável por anon, authenticated, PUBLIC ou role herdada
-- por anon/authenticated (pg_has_role 'member'), fora do conjunto literal
-- E1b, só passa com PROVA de outro bucket — a espinha AND da expressão
-- relevante (qual p/ SELECT/DELETE, with_check p/ INSERT, os dois p/
-- UPDATE/ALL com COALESCE(with_check, qual)) nomeia bucket(s) em
-- igualdade exata (bucket_id = '<outro>'::text) e nenhum é 'documentos'.
-- Sem prova (OR no topo, <>, cast divergente, sem bucket, forma não
-- analisável) aborta p/ revisão manual no gate. Policy restritiva não
-- concede acesso e não entra; policy só de service_role (backend, bypass
-- de RLS) idem — mas anon herdando authenticated/service_role, ou
-- authenticated herdando service_role, aborta (a isenção do literal
-- deixaria de valer). Com o conjunto E1b presente e RLS desligado em
-- storage.objects, aborta: remover a alvo não protegeria nada.
-- Ambiente sem storage.objects: NOTICE, no-op. Sem nenhuma policy do
-- conjunto (restore só de migrations): a guarda da espinha roda mesmo
-- assim e, sem policy alcançável sem prova, NOTICE sem criar policy.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
--   SELECT policyname, permissive, roles, cmd, qual, with_check
--     FROM pg_policies
--    WHERE schemaname='storage' AND tablename='objects'
--    ORDER BY policyname;
--   SELECT id, public FROM storage.buckets WHERE id='documentos';
--   -- herança perigosa (esperado: nenhuma linha):
--   SELECT member.rolname AS quem, papel.rolname AS herda
--     FROM pg_auth_members m
--     JOIN pg_roles member ON member.oid = m.member
--     JOIN pg_roles papel ON papel.oid = m.roleid
--    WHERE (member.rolname = 'anon'
--           AND papel.rolname IN ('authenticated', 'service_role'))
--       OR (member.rolname = 'authenticated'
--           AND papel.rolname = 'service_role');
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

-- Scanner da guarda (temporário, removido abaixo; mesmo da migration
-- 151/PR #913): devolve os buckets nomeados por conjunções da ESPINHA AND
-- da expressão decomposta por pg_get_expr (pg_policies.qual/with_check)
-- na forma exata (bucket_id = '<bucket>'::text). Expressão verdadeira
-- exige TODAS as conjunções da espinha verdadeiras, logo bucket da
-- espinha diferente de 'documentos' prova que a policy nunca alcança
-- 'documentos' — as demais conjunções só estreitam. OR no topo, NOT,
-- <>, IN/ANY, CASE, função envolvendo a igualdade, cast divergente ou
-- qualquer forma fora da espinha devolvem conjunto vazio (fail-closed).
-- NULL = expressão não analisável, também fail-closed. Ciente de
-- literais ''...'' e identificadores "..." — texto dentro de literal
-- nunca vira conjunção.
CREATE OR REPLACE FUNCTION pg_temp.matopiba_156_buckets_espinha(expr text)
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
      RETURN pg_temp.matopiba_156_buckets_espinha(substring(e, 2, n - 2));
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
    sub := pg_temp.matopiba_156_buckets_espinha(parte);
    IF sub IS NULL THEN RETURN NULL; END IF;
    resultado := resultado || sub;
  END LOOP;
  RETURN resultado;
END;
$fn$;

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
  v_sem_prova text[];
  v_admin_presente boolean;
  v_tem_esperada boolean;
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE '156: storage.objects ausente; nada a remover';
    RETURN;
  END IF;

  LOCK TABLE storage.objects IN SHARE ROW EXCLUSIVE MODE;

  -- Herança que invalida a isenção do conjunto literal: anon herdando
  -- authenticated/service_role, ou authenticated herdando service_role,
  -- alcançaria policies que o literal reserva a outra role.
  IF (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
        AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
        AND pg_has_role('anon', 'authenticated', 'member'))
     OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
        AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')
        AND pg_has_role('anon', 'service_role', 'member'))
     OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
        AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')
        AND pg_has_role('authenticated', 'service_role', 'member')) THEN
    RAISE EXCEPTION '156 abortada: herança de role perigosa (anon/authenticated herdando authenticated/service_role); revisão manual no gate';
  END IF;

  -- Conjunto do bucket documentos (expressão referencia o bucket na forma
  -- literal E1b). Isto só IDENTIFICA o conjunto; a prova de não-alcance
  -- das demais policies é a espinha AND abaixo, nunca este LIKE.
  SELECT COALESCE(array_agg(policyname ORDER BY policyname), '{}')
    INTO v_presentes
    FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND (COALESCE(qual, '') LIKE '%''documentos''::text%'
          OR COALESCE(with_check, '') LIKE '%''documentos''::text%');

  SELECT EXISTS (SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = ANY (v_esperadas)) INTO v_tem_esperada;

  SELECT COALESCE(array_agg(p ORDER BY p), '{}') INTO v_desconhecidas
    FROM unnest(v_presentes) AS p
   WHERE NOT (p = ANY (v_esperadas));
  IF cardinality(v_desconhecidas) > 0 THEN
    RAISE EXCEPTION '156 abortada: policies inesperadas do bucket documentos (%); revisão manual no gate',
      array_to_string(v_desconhecidas, ', ');
  END IF;

  -- Literal E1b campo a campo, sempre que houver policy do conjunto ou
  -- com nome esperado (nome esperado + expressão qualquer NÃO é isenção).
  -- A alvo pode já estar ausente (reaplicação); as 3 restantes são
  -- obrigatórias — sem elas, remover a alvo trancaria o acesso legítimo.
  IF cardinality(v_presentes) > 0 OR v_tem_esperada THEN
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
    END IF;

  -- Fora do conjunto literal E1b (já conferido acima), qualquer policy
  -- PERMISSIVE alcançável por anon/authenticated/PUBLIC/role herdada só
  -- passa com prova de outro bucket na espinha AND da expressão
  -- relevante. Sem prova, aborta — inclusive quando não há policy do
  -- conjunto (o retorno "sem legado" não pode pular esta guarda).
  SELECT COALESCE(array_agg(p.policyname ORDER BY p.policyname), '{}')
    INTO v_sem_prova
    FROM pg_policies p
    CROSS JOIN LATERAL (SELECT
      pg_temp.matopiba_156_buckets_espinha(p.qual) AS b_qual,
      pg_temp.matopiba_156_buckets_espinha(COALESCE(p.with_check, p.qual)) AS b_check
    ) g
   WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
     AND p.permissive = 'PERMISSIVE'
     AND NOT (p.policyname = ANY (v_esperadas))
     AND EXISTS (SELECT 1 FROM unnest(p.roles) AS r(role)
       WHERE r.role = 'public'
          OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
              AND pg_has_role('anon', r.role::text, 'member'))
          OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
              AND pg_has_role('authenticated', r.role::text, 'member')))
     AND NOT (
       CASE p.cmd
         WHEN 'SELECT' THEN
           g.b_qual IS NOT NULL AND cardinality(g.b_qual) > 0
           AND NOT ('documentos' = ANY (g.b_qual))
         WHEN 'DELETE' THEN
           g.b_qual IS NOT NULL AND cardinality(g.b_qual) > 0
           AND NOT ('documentos' = ANY (g.b_qual))
         WHEN 'INSERT' THEN
           g.b_check IS NOT NULL AND cardinality(g.b_check) > 0
           AND NOT ('documentos' = ANY (g.b_check))
         ELSE -- UPDATE / ALL: os dois lados provam outro bucket
           g.b_qual IS NOT NULL AND cardinality(g.b_qual) > 0
           AND NOT ('documentos' = ANY (g.b_qual))
           AND g.b_check IS NOT NULL AND cardinality(g.b_check) > 0
           AND NOT ('documentos' = ANY (g.b_check))
       END
     );
  IF cardinality(v_sem_prova) > 0 THEN
    RAISE EXCEPTION '156 abortada: policies permissivas alcançáveis por anon/authenticated/PUBLIC/herdada sem prova de outro bucket em storage.objects (%); revisão manual no gate',
      array_to_string(v_sem_prova, ', ');
  END IF;

  IF cardinality(v_presentes) = 0 THEN
    RAISE NOTICE '156: nenhuma policy do bucket documentos (ambiente sem o legado) e nenhuma alcançável sem prova de outro bucket; nada a remover';
    RETURN;
  END IF;

  -- Sem RLS ligado, policy nenhuma protege: remover a alvo seria teatro.
  IF NOT EXISTS (SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'storage' AND c.relname = 'objects'
        AND c.relrowsecurity) THEN
    RAISE EXCEPTION '156 abortada: RLS desligado em storage.objects; revisar antes de aplicar 156';
  END IF;

  v_admin_presente := 'Admin ve documentos da empresa' = ANY (v_presentes);
  IF v_admin_presente THEN
    DROP POLICY "Admin ve documentos da empresa" ON storage.objects;
    RAISE NOTICE '156: policy "Admin ve documentos da empresa" removida';
  ELSE
    RAISE NOTICE '156: policy alvo já ausente; conjunto restante íntegro (idempotente)';
  END IF;
END $$;

DROP FUNCTION pg_temp.matopiba_156_buckets_espinha(text);

COMMIT;
