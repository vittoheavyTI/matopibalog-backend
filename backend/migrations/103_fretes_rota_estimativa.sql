-- 103: estimativa de rota da Mesa de Frete salva junto ao frete.
-- Aditiva e idempotente. O backend tolera a coluna ausente (retry sem o
-- campo), então o deploy pode preceder a aplicação desta migration.
ALTER TABLE public.fretes ADD COLUMN IF NOT EXISTS rota_estimativa jsonb;
COMMENT ON COLUMN public.fretes.rota_estimativa IS 'Estimativa de rota/custos da Mesa de Frete (fonte, distância, duração, pedágio, combustível, custo) no fechamento.';
