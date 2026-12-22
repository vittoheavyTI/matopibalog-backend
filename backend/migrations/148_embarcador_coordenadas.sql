-- Coordenadas escolhidas no Portal do Embarcador (busca Photon/OSM).
-- Aditiva/idempotente; código tolera ausência até aplicar.
ALTER TABLE public.shipper_transport_requests
  ADD COLUMN IF NOT EXISTS destination_latitude double precision,
  ADD COLUMN IF NOT EXISTS destination_longitude double precision;
ALTER TABLE public.shipper_transport_request_origins
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision;
