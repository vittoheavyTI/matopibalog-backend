-- Migration 143: cliente/embarcador contratante no lançamento do frete.
-- Quem está comprando o serviço (cliente, embarcador, fazenda ou empresa
-- contratante), informado opcionalmente pelo Comercial na Mesa/Novo Frete
-- e exibido com destaque no card de aprovação do Gestor e no detalhe.
-- Aditiva/idempotente. NÃO aplicada automaticamente: aplicação é gate do
-- dono (junto da 142). Código tolera a ausência (coluna só entra quando
-- há texto e a escrita cai para sem a coluna se a 143 ainda não foi
-- aplicada). Lançamentos antigos ficam NULL — cliente não é inventado.
ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS cliente_contratante TEXT NULL;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS cliente_contratante TEXT NULL;
