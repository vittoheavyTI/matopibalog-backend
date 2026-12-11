-- 091: SLA configurável da Central de Pendências por empresa.
-- Uma linha por empresa com as regras por tipo de pendência (JSONB validado
-- no backend) + trilha de auditoria com antes/depois. Sem linha salva valem
-- os padrões do backend (iguais ao comportamento anterior). Aditiva e
-- idempotente: não apaga nem altera dados existentes.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.pending_task_sla_settings (
  empresa_id UUID PRIMARY KEY REFERENCES public.empresas(id) ON DELETE CASCADE,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pending_task_sla_setting_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  previous_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pending_task_sla_setting_events_empresa_idx
  ON public.pending_task_sla_setting_events (empresa_id, created_at DESC);

ALTER TABLE public.pending_task_sla_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_task_sla_setting_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pending_task_sla_settings_tenant_access ON public.pending_task_sla_settings;
CREATE POLICY pending_task_sla_settings_tenant_access ON public.pending_task_sla_settings
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

DROP POLICY IF EXISTS pending_task_sla_setting_events_tenant_access ON public.pending_task_sla_setting_events;
CREATE POLICY pending_task_sla_setting_events_tenant_access ON public.pending_task_sla_setting_events
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

-- Permissão de configurar o SLA: Administrador e Gerente de Frota nos
-- templates existentes; demais perfis recebem por template editável/override.
INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, 'pendencias.sla.manage', true
FROM public.permission_templates t
WHERE t.stable_key IN ('administrador', 'gerente_frota')
ON CONFLICT (template_id, permission_key) DO UPDATE SET allowed = true;
