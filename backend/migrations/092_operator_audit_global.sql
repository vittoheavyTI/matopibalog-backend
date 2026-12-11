-- 092: Auditoria global de ações de operador.
-- Toda criação/atribuição/edição/cancelamento/exclusão feita por operador
-- fica registrada de forma append-only para conferência em relatório:
-- quem, quando, empresa, ação, entidade, motivo, antes/depois (quando o
-- handler informa), payload/resposta sanitizados, IP e contexto.
-- Aditiva e idempotente. Não apaga nem altera dados existentes.
-- (091 fica reservada para a configuração de SLA da Central de Pendências.)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.operator_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  actor_user_id UUID NULL,
  actor_name TEXT NULL,
  actor_role TEXT NULL,
  is_super_admin BOOLEAN NOT NULL DEFAULT false,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  entity_type TEXT NULL,
  entity_id TEXT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  success BOOLEAN NOT NULL DEFAULT false,
  reason TEXT NULL,
  before_snapshot JSONB NULL,
  after_snapshot JSONB NULL,
  request_payload JSONB NULL,
  ip TEXT NULL,
  user_agent TEXT NULL,
  request_id TEXT NULL,
  correlation_id TEXT NULL,
  duration_ms INTEGER NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS operator_audit_empresa_created_idx
  ON public.operator_audit_events (empresa_id, created_at DESC);
CREATE INDEX IF NOT EXISTS operator_audit_actor_created_idx
  ON public.operator_audit_events (actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS operator_audit_entity_idx
  ON public.operator_audit_events (empresa_id, entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS operator_audit_module_created_idx
  ON public.operator_audit_events (empresa_id, module, created_at DESC);

ALTER TABLE public.operator_audit_events ENABLE ROW LEVEL SECURITY;

-- Leitura restrita a admin da própria empresa / super-admin.
-- Escrita só pelo backend (service_role ignora RLS); nenhuma policy de
-- INSERT/UPDATE/DELETE para authenticated: trilha append-only.
DROP POLICY IF EXISTS operator_audit_tenant_read ON public.operator_audit_events;
CREATE POLICY operator_audit_tenant_read ON public.operator_audit_events
  FOR SELECT TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));
