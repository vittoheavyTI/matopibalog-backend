-- Migration 142: observações de ambas as partes no fluxo de aprovação.
-- Comercial registra observacao_lancamento ao lançar; Gestor registra
-- aprovacao_observacao ao aprovar (recusa já tem aprovacao_motivo_recusa,
-- migration 140, com autor/data em aprovacao_decidida_por/em).
-- Aditiva/idempotente. NÃO aplicada automaticamente: aplicação é gate do
-- dono. Código tolera a ausência (coluna só entra quando há texto e a
-- escrita cai para sem a coluna se a 142 ainda não foi aplicada).
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS observacao_lancamento TEXT NULL;
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS aprovacao_observacao TEXT NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS observacao_lancamento TEXT NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS aprovacao_observacao TEXT NULL;
