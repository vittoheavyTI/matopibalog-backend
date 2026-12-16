-- 117: Conversas QR de suporte dentro do backend atual (piloto).
-- Decisao de Jordao (2026-12-16): por agora somente suporte no backend
-- atual; cliente/campanha continuam bloqueados e so entram separados na
-- VPS futura. Sessao Baileys persistida por registro, sempre criptografada
-- pela aplicacao (AES-GCM); texto puro nunca entra nestas tabelas.
-- Aplicacao manual no SQL Editor, apos pre-checagem; registrar no
-- docs/MIGRATIONS_APLICADAS.md. Nenhum numero nasce conectado.

CREATE TABLE IF NOT EXISTS public.conversa_controle_qr (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  habilitado BOOLEAN NOT NULL DEFAULT true,
  atualizado_por UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.conversa_controle_qr (id, habilitado)
VALUES (1, true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.conversa_canais
  ADD COLUMN IF NOT EXISTS lease_owner TEXT NULL,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS heartbeat_em TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS lease_generation BIGINT NOT NULL DEFAULT 0;

INSERT INTO public.conversa_canais (escopo, nome, status)
SELECT 'suporte', 'Suporte Matopiba Log', 'desconectado'
WHERE NOT EXISTS (
  SELECT 1 FROM public.conversa_canais WHERE escopo = 'suporte'
);

CREATE TABLE IF NOT EXISTS public.conversa_auth_registros (
  canal_id UUID NOT NULL REFERENCES public.conversa_canais(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (char_length(tipo) BETWEEN 1 AND 64),
  registro_id TEXT NOT NULL CHECK (char_length(registro_id) BETWEEN 1 AND 512),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (canal_id, tipo, registro_id)
);
CREATE INDEX IF NOT EXISTS conversa_auth_registros_canal_idx
  ON public.conversa_auth_registros(canal_id, tipo);

CREATE TABLE IF NOT EXISTS public.conversa_quarentena (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canal_id UUID NOT NULL REFERENCES public.conversa_canais(id) ON DELETE CASCADE,
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  contato_usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  telefone_mascarado TEXT NULL,
  telefone_hash TEXT NULL,
  corpo TEXT NULL,
  tipo TEXT NOT NULL DEFAULT 'texto',
  external_id TEXT NULL,
  status TEXT NOT NULL DEFAULT 'quarentena'
    CHECK (status IN ('quarentena','vinculada','descartada','optout')),
  motivo TEXT NOT NULL DEFAULT 'desconhecido',
  recebido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  retencao_ate TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days')
);
CREATE UNIQUE INDEX IF NOT EXISTS conversa_quarentena_external_idx
  ON public.conversa_quarentena(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversa_quarentena_status_idx
  ON public.conversa_quarentena(status, recebido_em DESC);

ALTER TABLE public.conversa_mensagens
  ADD COLUMN IF NOT EXISTS processando_por TEXT NULL,
  ADD COLUMN IF NOT EXISTS processando_ate TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS tentativas INTEGER NOT NULL DEFAULT 0 CHECK (tentativas >= 0);
CREATE INDEX IF NOT EXISTS conversa_mensagens_fila_idx
  ON public.conversa_mensagens(status, criado_em)
  WHERE direcao = 'saida';

ALTER TABLE public.conversa_controle_qr ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_auth_registros ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_quarentena ENABLE ROW LEVEL SECURITY;

-- Lease de instancia unica: durante deploy duas instancias podem coexistir,
-- mas somente a dona do lease abre o socket Baileys. A outra espera expirar.
CREATE OR REPLACE FUNCTION public.conversa_qr_claim_lease(
  p_canal_id uuid,
  p_owner text,
  p_seconds integer DEFAULT 45
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_generation bigint;
BEGIN
  IF p_canal_id IS NULL OR coalesce(btrim(p_owner), '') = '' THEN
    RETURN -1;
  END IF;
  UPDATE public.conversa_canais
     SET lease_owner = p_owner,
         lease_generation = lease_generation + 1,
         lease_expires_at = now() + make_interval(secs => greatest(15, least(180, coalesce(p_seconds, 45)))),
         heartbeat_em = now(),
         atualizado_em = now()
   WHERE id = p_canal_id
     AND escopo = 'suporte'
     AND (lease_owner IS NULL OR lease_owner = p_owner OR lease_expires_at IS NULL OR lease_expires_at <= now())
  RETURNING lease_generation INTO v_generation;
  RETURN coalesce(v_generation, -1);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.conversa_qr_heartbeat_lease(
  p_canal_id uuid,
  p_owner text,
  p_generation bigint,
  p_seconds integer DEFAULT 45
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_ok boolean;
BEGIN
  UPDATE public.conversa_canais
     SET lease_expires_at = now() + make_interval(secs => greatest(15, least(180, coalesce(p_seconds, 45)))),
         heartbeat_em = now(),
         atualizado_em = now()
   WHERE id = p_canal_id
     AND escopo = 'suporte'
     AND lease_owner = p_owner
     AND lease_generation = p_generation
     AND lease_expires_at > now()
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.conversa_qr_release_lease(
  p_canal_id uuid,
  p_owner text,
  p_generation bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_ok boolean;
BEGIN
  UPDATE public.conversa_canais
     SET lease_owner = NULL,
         lease_expires_at = NULL,
         heartbeat_em = now(),
         atualizado_em = now()
   WHERE id = p_canal_id
     AND escopo = 'suporte'
     AND lease_owner = p_owner
     AND lease_generation = p_generation
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END;
$fn$;

REVOKE ALL ON FUNCTION public.conversa_qr_claim_lease(uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversa_qr_heartbeat_lease(uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversa_qr_release_lease(uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversa_qr_claim_lease(uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversa_qr_heartbeat_lease(uuid, text, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversa_qr_release_lease(uuid, text, bigint) TO service_role;

-- Escrita de sessao condicionada ao fencing token: processo zumbi que
-- perdeu o lease nao sobrescreve auth da instancia atual.
CREATE OR REPLACE FUNCTION public.conversa_qr_upsert_auth(
  p_canal_id uuid, p_owner text, p_generation bigint,
  p_tipo text, p_registro_id text, p_ciphertext text, p_iv text,
  p_auth_tag text, p_key_version integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.conversa_canais
     WHERE id = p_canal_id AND escopo = 'suporte'
       AND lease_owner = p_owner AND lease_generation = p_generation
       AND lease_expires_at > now()
  ) THEN RETURN false; END IF;
  INSERT INTO public.conversa_auth_registros
    (canal_id, tipo, registro_id, ciphertext, iv, auth_tag, key_version, atualizado_em)
  VALUES (p_canal_id, p_tipo, p_registro_id, p_ciphertext, p_iv, p_auth_tag, p_key_version, now())
  ON CONFLICT (canal_id, tipo, registro_id) DO UPDATE
    SET ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv,
        auth_tag = EXCLUDED.auth_tag, key_version = EXCLUDED.key_version,
        atualizado_em = now();
  RETURN true;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.conversa_qr_delete_auth(
  p_canal_id uuid, p_owner text, p_generation bigint,
  p_tipo text, p_registro_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.conversa_canais
     WHERE id = p_canal_id AND escopo = 'suporte'
       AND lease_owner = p_owner AND lease_generation = p_generation
       AND lease_expires_at > now()
  ) THEN RETURN false; END IF;
  DELETE FROM public.conversa_auth_registros
   WHERE canal_id = p_canal_id AND tipo = p_tipo AND registro_id = p_registro_id;
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.conversa_qr_upsert_auth(uuid, text, bigint, text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversa_qr_delete_auth(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversa_qr_upsert_auth(uuid, text, bigint, text, text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversa_qr_delete_auth(uuid, text, bigint, text, text) TO service_role;
