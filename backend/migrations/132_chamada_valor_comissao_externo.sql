-- 132: valor por tonelada, comissão por motorista e autônomo externo.
BEGIN;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS modalidade_valor text NOT NULL DEFAULT 'valor_fixo_caminhao'
    CHECK (modalidade_valor IN ('valor_fixo_caminhao','valor_por_tonelada')),
  ADD COLUMN IF NOT EXISTS valor_unitario numeric,
  ADD COLUMN IF NOT EXISTS escopo_motoristas text NOT NULL DEFAULT 'frota_propria'
    CHECK (escopo_motoristas IN ('frota_propria','externo_autonomo','frota_e_externo')),
  ADD COLUMN IF NOT EXISTS origem_latitude numeric,
  ADD COLUMN IF NOT EXISTS origem_longitude numeric;
UPDATE public.freight_calls SET valor_unitario = valor_por_caminhao WHERE valor_unitario IS NULL;
ALTER TABLE public.freight_call_offers
  ADD COLUMN IF NOT EXISTS motorista_empresa_id uuid,
  ADD COLUMN IF NOT EXISTS vinculo_tipo text,
  ADD COLUMN IF NOT EXISTS distancia_origem_km numeric,
  ADD COLUMN IF NOT EXISTS toneladas_estimadas numeric,
  ADD COLUMN IF NOT EXISTS valor_bruto_estimado numeric,
  ADD COLUMN IF NOT EXISTS mostrar_valor boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS comissao_percentual numeric,
  ADD COLUMN IF NOT EXISTS valor_motorista_estimado numeric;
NOTIFY pgrst, 'reload schema';
COMMIT;
