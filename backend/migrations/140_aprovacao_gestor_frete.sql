-- Migration 140: aprovação do gestor configurável por empresa.
-- Opção em empresas.config_empresa.exige_aprovacao_gestor_frete (JSON
-- existente). Ligada: Comercial (sem launch.approve) lança aguardando;
-- gestor aprova/recusa; só então motorista é notificado/chamado.
-- Aditiva/idempotente. Nunca reaplicar às cegas: aplicação é ato único
-- auditado. Enquanto não aplicada, opção desligada = fluxo atual intacto;
-- opção ligada responde 503 nomeando esta migration (nunca fura a trava).

ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_status TEXT NOT NULL DEFAULT 'nao_exigida';
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_solicitada_por UUID NULL;
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_decidida_por UUID NULL;
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_decidida_em TIMESTAMPTZ NULL;
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_motivo_recusa TEXT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fretes_aprovacao_status_check') THEN
    ALTER TABLE public.fretes ADD CONSTRAINT fretes_aprovacao_status_check
      CHECK (aprovacao_status IN ('nao_exigida','aguardando','aprovada','recusada'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS fretes_aprovacao_aguardando_idx
  ON public.fretes (empresa_id, created_at DESC)
  WHERE aprovacao_status = 'aguardando';

ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_status TEXT NOT NULL DEFAULT 'nao_exigida';
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_solicitada_por UUID NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_decidida_por UUID NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_decidida_em TIMESTAMPTZ NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_motivo_recusa TEXT NULL;
-- Parâmetros para despachar a chamada só na aprovação (ofertas nascem lá).
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_exigir_equipamento BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_incluir_em_viagem BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_validade_minutos INT NOT NULL DEFAULT 30;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_capacidade_minima_kg NUMERIC(12,2) NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_distancia_maxima_km NUMERIC(12,2) NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_motoristas_excluidos_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='freight_calls_aprovacao_status_check') THEN
    ALTER TABLE public.freight_calls ADD CONSTRAINT freight_calls_aprovacao_status_check
      CHECK (aprovacao_status IN ('nao_exigida','aguardando','aprovada','recusada'));
  END IF;
END $$;
-- Chamada aguardando/recusada são estados próprios (sem ofertas).
DO $$
DECLARE nome TEXT;
BEGIN
  SELECT conname INTO nome FROM pg_constraint
   WHERE conrelid = 'public.freight_calls'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%status%preenchida%';
  IF nome IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.freight_calls DROP CONSTRAINT %I', nome);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='freight_calls_status_check') THEN
    ALTER TABLE public.freight_calls ADD CONSTRAINT freight_calls_status_check
      CHECK (status IN ('aberta','preenchida','cancelada','expirada','aguardando_aprovacao','recusada'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS freight_calls_aprovacao_aguardando_idx
  ON public.freight_calls (empresa_id, created_at DESC)
  WHERE aprovacao_status = 'aguardando';
