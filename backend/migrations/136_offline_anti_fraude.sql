-- 136_offline_anti_fraude.sql
-- Auditoria de registros offline do app (finalização, documentos, ePOD,
-- lançamentos): idempotência, sequência por aparelho, cadeia de hashes,
-- horário/localização do registro e divergências detectadas no servidor.
-- ADITIVA E IDEMPOTENTE. NÃO APLICADA automaticamente: aplicar manualmente
-- com autorização específica. Enquanto não aplicada, o backend valida em
-- memória e alerta o gestor, sem quebrar o fluxo principal.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.offline_sync_registros (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_request_id TEXT NOT NULL UNIQUE,
  empresa_id UUID NULL,
  frete_id UUID NULL,
  motorista_id UUID NULL,
  device_id TEXT NULL,
  tipo TEXT NOT NULL,
  sequencia BIGINT NULL,
  registrado_em TIMESTAMPTZ NULL,
  latitude NUMERIC(10,7) NULL,
  longitude NUMERIC(10,7) NULL,
  hash TEXT NULL,
  hash_anterior TEXT NULL,
  arquivo_hash TEXT NULL,
  divergencias JSONB NOT NULL DEFAULT '[]'::jsonb,
  pendente_validacao BOOLEAN NOT NULL DEFAULT false,
  validado_por UUID NULL,
  validado_em TIMESTAMPTZ NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_offline_sync_device_seq
  ON public.offline_sync_registros (device_id, sequencia DESC);
CREATE INDEX IF NOT EXISTS idx_offline_sync_pendente
  ON public.offline_sync_registros (empresa_id, pendente_validacao)
  WHERE pendente_validacao = true;
CREATE INDEX IF NOT EXISTS idx_offline_sync_frete
  ON public.offline_sync_registros (frete_id);

ALTER TABLE public.offline_sync_registros ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offline_sync_registros FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.offline_sync_registros TO service_role;
