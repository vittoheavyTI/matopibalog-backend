-- ============================================================================
-- 135_mapa_vivo_estradas_agro.sql
-- Mapa vivo das estradas agro: relatos de condição da via feitos pelo
-- motorista durante a viagem + trechos derivados da trilha de localização
-- já existente (frete_localizacoes), com distância/tempo/velocidade média
-- reais por trecho.
--
-- PRIVACIDADE / ESCOPO COMERCIAL: nenhuma coluna de empresa, cliente,
-- frete ou valor. O mapa é coletivo entre empresas (a estrada é a mesma
-- para todos) e não carrega dado comercial. motorista_id existe só para
-- auditoria/anti-spam e NUNCA é exposto nas consultas da API.
--
-- ADITIVA E IDEMPOTENTE. NÃO APLICADA automaticamente: aplicar manualmente
-- no SQL Editor com autorização específica, como as 129/131/132/133/134.
-- Enquanto não aplicada, o backend responde 503 mapa_vivo_schema_missing
-- nas rotas /mapa-vivo (nada quebra no resto do sistema).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. estrada_relatos: relato pontual do motorista (toque no app durante a
--    viagem). celula = grade de ~1,1 km (lat/lng arredondados a 2 casas)
--    para agregação e dedupe sem expor precisão além do necessário.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.estrada_relatos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo TEXT NOT NULL CHECK (tipo IN (
    'asfalto_bom', 'asfalto_ruim', 'terra_boa', 'terra_ruim',
    'buraco', 'ponte', 'atoleiro', 'fiscalizacao', 'parada', 'dormida'
  )),
  latitude NUMERIC(10,7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude NUMERIC(10,7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  celula TEXT NOT NULL,
  observacao TEXT NULL CHECK (observacao IS NULL OR char_length(observacao) <= 160),
  motorista_id UUID NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_estrada_relatos_lat_lng
  ON public.estrada_relatos (latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_estrada_relatos_celula_tipo_criado
  ON public.estrada_relatos (celula, tipo, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_estrada_relatos_criado
  ON public.estrada_relatos (criado_em DESC);

-- ----------------------------------------------------------------------------
-- 2. estrada_trechos: trecho entre duas células vizinhas derivado da trilha
--    real (distância/tempo/velocidade medidos, média ponderada por amostra).
--    chave = 'celula_origem>celula_destino' (direcionado: ida e volta podem
--    ter tempos diferentes, ex.: subida carregado x descida vazio).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.estrada_trechos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chave TEXT NOT NULL UNIQUE,
  celula_origem TEXT NOT NULL,
  celula_destino TEXT NOT NULL,
  centro_latitude NUMERIC(10,7) NOT NULL CHECK (centro_latitude BETWEEN -90 AND 90),
  centro_longitude NUMERIC(10,7) NOT NULL CHECK (centro_longitude BETWEEN -180 AND 180),
  distancia_m NUMERIC(10,1) NOT NULL CHECK (distancia_m > 0),
  tempo_s NUMERIC(10,1) NOT NULL CHECK (tempo_s > 0),
  velocidade_media_kmh NUMERIC(6,2) NOT NULL
    CHECK (velocidade_media_kmh BETWEEN 0 AND 160),
  amostras INTEGER NOT NULL DEFAULT 1 CHECK (amostras >= 1),
  ultima_amostra_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_estrada_trechos_centro
  ON public.estrada_trechos (centro_latitude, centro_longitude);

-- ----------------------------------------------------------------------------
-- 3. RLS: acesso somente pelo backend (service_role). Nenhuma policy para
--    anon/authenticated — relato e trecho nunca são lidos direto do cliente.
-- ----------------------------------------------------------------------------
ALTER TABLE public.estrada_relatos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.estrada_trechos ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.estrada_relatos FROM PUBLIC;
REVOKE ALL ON TABLE public.estrada_relatos FROM anon;
REVOKE ALL ON TABLE public.estrada_relatos FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.estrada_relatos TO service_role;

REVOKE ALL ON TABLE public.estrada_trechos FROM PUBLIC;
REVOKE ALL ON TABLE public.estrada_trechos FROM anon;
REVOKE ALL ON TABLE public.estrada_trechos FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.estrada_trechos TO service_role;

-- ROLLBACK manual (lógico): DROP TABLE public.estrada_trechos;
-- DROP TABLE public.estrada_relatos; (perde relatos/trechos coletados;
-- por isso não é automático).
