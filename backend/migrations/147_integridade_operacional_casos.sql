-- 147 Integridade Operacional Entrega 1: decisões humanas dos casos.
-- Aditiva/idempotente. NÃO aplicar sem autorização específica.
CREATE TABLE IF NOT EXISTS public.integridade_casos_decisoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL,
  caso_id text NOT NULL,
  estado text NOT NULL CHECK (estado IN ('esclarecido','arquivado','reaberto')),
  resultado text,
  justificativa text NOT NULL,
  decidido_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integridade_decisoes_empresa_caso
  ON public.integridade_casos_decisoes (empresa_id, caso_id, criado_em DESC);
ALTER TABLE public.integridade_casos_decisoes ENABLE ROW LEVEL SECURITY;
