-- 114: Layout pessoal do Dashboard para super-admin/analista SEM empresa.
-- A 095 exigia empresa_id NOT NULL: quem não tem empresa vinculada (o
-- super-admin da plataforma) recebia available=false/422 da API e o
-- "Meu painel" vivia só no localStorage do navegador/aparelho — trocava
-- de aparelho e o layout sumia. Agora o escopo pessoal aceita
-- empresa_id NULL (segue a conta); o modelo da empresa continua exigindo
-- empresa. Aditiva e idempotente: não apaga nem altera layouts existentes.

ALTER TABLE public.dashboard_layouts
  ALTER COLUMN empresa_id DROP NOT NULL;
ALTER TABLE public.dashboard_layout_events
  ALTER COLUMN empresa_id DROP NOT NULL;

-- Coerência de escopo: pessoal sempre tem dono; modelo sempre tem empresa.
ALTER TABLE public.dashboard_layouts
  DROP CONSTRAINT IF EXISTS dashboard_layouts_escopo_coerente;
ALTER TABLE public.dashboard_layouts
  ADD CONSTRAINT dashboard_layouts_escopo_coerente CHECK (
    (escopo = 'pessoal' AND usuario_id IS NOT NULL)
    OR (escopo = 'empresa' AND usuario_id IS NULL AND empresa_id IS NOT NULL)
  );

-- Um layout pessoal sem empresa por usuário (os índices da 095 cobrem
-- pessoal com empresa e o modelo por empresa).
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_layouts_pessoal_sem_empresa_unico
  ON public.dashboard_layouts (usuario_id)
  WHERE escopo = 'pessoal' AND empresa_id IS NULL;

-- RLS: pessoal sem empresa é do dono (e do super-admin); o restante segue
-- a política da 095. A API usa service role e valida tickets.view_all.
DROP POLICY IF EXISTS dashboard_layouts_tenant_access ON public.dashboard_layouts;
CREATE POLICY dashboard_layouts_tenant_access ON public.dashboard_layouts
  FOR ALL TO authenticated
  USING (
    rls_is_super_admin()
    OR (empresa_id IS NULL AND usuario_id = auth.uid())
    OR (empresa_id = rls_empresa_id() AND (usuario_id = auth.uid() OR escopo = 'empresa'))
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  )
  WITH CHECK (
    rls_is_super_admin()
    OR (empresa_id IS NULL AND usuario_id = auth.uid() AND escopo = 'pessoal')
    OR (empresa_id = rls_empresa_id() AND usuario_id = auth.uid() AND escopo = 'pessoal')
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  );

DROP POLICY IF EXISTS dashboard_layout_events_tenant_access ON public.dashboard_layout_events;
CREATE POLICY dashboard_layout_events_tenant_access ON public.dashboard_layout_events
  FOR ALL TO authenticated
  USING (
    rls_is_super_admin()
    OR (empresa_id IS NULL AND (usuario_id = auth.uid() OR actor_id = auth.uid()))
    OR (empresa_id = rls_empresa_id() AND (usuario_id = auth.uid() OR actor_id = auth.uid()))
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  )
  WITH CHECK (
    rls_is_super_admin()
    OR (empresa_id IS NULL AND actor_id = auth.uid())
    OR (empresa_id = rls_empresa_id() AND actor_id = auth.uid())
    OR (rls_is_company_admin() AND empresa_id = rls_empresa_id())
  );
