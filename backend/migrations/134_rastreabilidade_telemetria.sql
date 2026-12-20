-- 134_rastreabilidade_telemetria.sql
-- Rastreabilidade em camadas: bateria/carregando/velocidade do aparelho
-- junto de cada ponto e da ultima posicao (Torre). Aditiva e idempotente.
-- O backend tolera a ausencia destas colunas (fallback sem telemetria),
-- entao codigo e migration podem subir em qualquer ordem.

ALTER TABLE public.frete_localizacoes
  ADD COLUMN IF NOT EXISTS bateria_pct SMALLINT NULL
    CHECK (bateria_pct IS NULL OR bateria_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS carregando BOOLEAN NULL,
  ADD COLUMN IF NOT EXISTS velocidade_kmh NUMERIC(6,2) NULL
    CHECK (velocidade_kmh IS NULL OR velocidade_kmh BETWEEN 0 AND 400);

ALTER TABLE public.frete_ultima_localizacao
  ADD COLUMN IF NOT EXISTS bateria_pct SMALLINT NULL
    CHECK (bateria_pct IS NULL OR bateria_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS carregando BOOLEAN NULL,
  ADD COLUMN IF NOT EXISTS velocidade_kmh NUMERIC(6,2) NULL
    CHECK (velocidade_kmh IS NULL OR velocidade_kmh BETWEEN 0 AND 400);

-- Leitura cronologica da trilha/flush offline por frete. Nao e UNIQUE:
-- duplicatas historicas eventuais nao podem travar a migration; o
-- dedupe exato por captured_at e feito no backend.
CREATE INDEX IF NOT EXISTS idx_frete_localizacoes_frete_captured
  ON public.frete_localizacoes (frete_id, captured_at);
