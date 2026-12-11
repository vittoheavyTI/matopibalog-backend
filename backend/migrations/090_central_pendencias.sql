-- 090: Central de Pendências (estado operacional + auditoria).
-- As pendências em si são derivadas dos domínios (começando pela Frota);
-- esta migration guarda apenas o estado de gestão: responsável, SLA,
-- agendamento e adiamento com motivo, mais a trilha de eventos.
-- Genérica por (source, code, entity_id) para outros módulos entrarem depois.
-- Aditiva e idempotente. Não apaga nem altera dados existentes.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.pending_task_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  source TEXT NOT NULL,
  code TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  responsible_user_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  sla_due_at TIMESTAMPTZ NULL,
  scheduled_for TIMESTAMPTZ NULL,
  snoozed_until TIMESTAMPTZ NULL,
  snooze_reason TEXT NULL,
  created_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (snoozed_until IS NULL OR snooze_reason IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS pending_task_states_empresa_key
  ON public.pending_task_states (empresa_id, task_key);
CREATE INDEX IF NOT EXISTS pending_task_states_empresa_responsavel_idx
  ON public.pending_task_states (empresa_id, responsible_user_id);
CREATE INDEX IF NOT EXISTS pending_task_states_empresa_sla_idx
  ON public.pending_task_states (empresa_id, sla_due_at);

CREATE TABLE IF NOT EXISTS public.pending_task_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('assumed', 'unassigned', 'scheduled', 'snoozed', 'resumed', 'sla_changed')),
  reason TEXT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pending_task_events_empresa_key_idx
  ON public.pending_task_events (empresa_id, task_key, created_at DESC);

ALTER TABLE public.pending_task_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_task_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pending_task_states_tenant_access ON public.pending_task_states;
CREATE POLICY pending_task_states_tenant_access ON public.pending_task_states
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

DROP POLICY IF EXISTS pending_task_events_tenant_access ON public.pending_task_events;
CREATE POLICY pending_task_events_tenant_access ON public.pending_task_events
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));
