-- 101: Etapa 4 da macrofrente Páginas por perfil — Estrutura Operacional
-- completa: filial com CNPJ/endereço/responsável/país/moeda e centro de custo.
-- Aditiva e idempotente: não apaga nem altera dados existentes; empresa sem
-- estrutura continua como hoje (unidade sem CNPJ próprio é unidade, não erro).
-- Aplicar no SQL Editor do Supabase do Matopiba (projeto vittoheavyTI's
-- Project), como as migrations 093–100. Backup externo com checksum já
-- confirmado no Drive em 2026-12-12.

ALTER TABLE public.unidades_operacionais
  ADD COLUMN IF NOT EXISTS endereco text NULL,
  ADD COLUMN IF NOT EXISTS cep text NULL,
  ADD COLUMN IF NOT EXISTS pais text NOT NULL DEFAULT 'BR',
  ADD COLUMN IF NOT EXISTS moeda text NOT NULL DEFAULT 'BRL',
  ADD COLUMN IF NOT EXISTS responsavel_nome text NULL,
  ADD COLUMN IF NOT EXISTS responsavel_usuario_id uuid NULL
    REFERENCES public.usuarios(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.centros_custo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  unidade_operacional_id uuid NULL,
  codigo text NOT NULL,
  nome text NOT NULL,
  codigo_erp text NULL,
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','arquivado')),
  created_by uuid NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT centros_custo_id_empresa_unique UNIQUE (id, empresa_id),
  CONSTRAINT centros_custo_unidade_empresa_fk
    FOREIGN KEY (unidade_operacional_id, empresa_id)
    REFERENCES public.unidades_operacionais (id, empresa_id)
    ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_centros_custo_codigo_ativo
  ON public.centros_custo (empresa_id, lower(codigo))
  WHERE status = 'ativo';

CREATE INDEX IF NOT EXISTS idx_centros_custo_empresa
  ON public.centros_custo (empresa_id, status, nome);

CREATE INDEX IF NOT EXISTS idx_centros_custo_unidade
  ON public.centros_custo (unidade_operacional_id, status);

ALTER TABLE public.centros_custo ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS centros_custo_tenant_access ON public.centros_custo;
CREATE POLICY centros_custo_tenant_access ON public.centros_custo
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR empresa_id = rls_empresa_id())
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));
