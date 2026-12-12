-- 095: Layout do Dashboard editável persistido no backend.
-- Decisão de Jordão (2026-12-12): layout pessoal (segue a conta em qualquer
-- navegador/aparelho) + modelo da empresa (gestor define o padrão da equipe).
-- Precedência na leitura: pessoal > modelo da empresa > padrão do sistema.
-- Antes desta migration o layout vivia só no localStorage do navegador; o
-- painel migra o layout local para o pessoal na primeira leitura sem layout
-- salvo. Aditiva e idempotente: não apaga nem altera dados existentes.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.dashboard_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  escopo TEXT NOT NULL CHECK (escopo IN ('pessoal', 'empresa')),
  widgets JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (escopo = 'pessoal' AND usuario_id IS NOT NULL)
    OR (escopo = 'empresa' AND usuario_id IS NULL)
  ),
  CHECK (jsonb_typeof(widgets) = 'array')
);

-- Um layout pessoal por usuário+empresa; um modelo por empresa.
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_layouts_pessoal_unico
  ON public.dashboard_layouts (empresa_id, usuario_id)
  WHERE escopo = 'pessoal';
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_layouts_empresa_unico
  ON public.dashboard_layouts (empresa_id)
  WHERE escopo = 'empresa';

-- Auditoria com antes/depois (quem mudou o layout, de qual escopo).
CREATE TABLE IF NOT EXISTS public.dashboard_layout_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  escopo TEXT NOT NULL CHECK (escopo IN ('pessoal', 'empresa')),
  action TEXT NOT NULL CHECK (action IN ('saved', 'removed')),
  previous_widgets JSONB NULL,
  new_widgets JSONB NULL,
  actor_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dashboard_layout_events_empresa_idx
  ON public.dashboard_layout_events (empresa_id, created_at DESC);

ALTER TABLE public.dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_layout_events ENABLE ROW LEVEL SECURITY;

-- Leitura/escrita direta (fora da API): o dono do layout pessoal, admin da
-- empresa (modelo) e super-admin. A API usa service role e valida permissão
-- (company.settings.manage para o modelo) antes de gravar.
DROP POLICY IF EXISTS dashboard_layouts_tenant_access ON public.dashboard_layouts;
CREATE POLICY dashboard_layouts_tenant_access ON public.dashboard_layouts
  FOR ALL TO authenticated
  USING (
    rls_is_super_admin()
    OR (empresa_id = rls_empresa_id() AND (usuario_id = auth.uid() OR escopo = 'empresa'))
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  )
  WITH CHECK (
    rls_is_super_admin()
    OR (empresa_id = rls_empresa_id() AND usuario_id = auth.uid() AND escopo = 'pessoal')
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  );

DROP POLICY IF EXISTS dashboard_layout_events_tenant_access ON public.dashboard_layout_events;
CREATE POLICY dashboard_layout_events_tenant_access ON public.dashboard_layout_events
  FOR ALL TO authenticated
  USING (
    rls_is_super_admin()
    OR (empresa_id = rls_empresa_id() AND (usuario_id = auth.uid() OR actor_id = auth.uid()))
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  )
  WITH CHECK (
    rls_is_super_admin()
    OR (empresa_id = rls_empresa_id() AND actor_id = auth.uid())
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  );
