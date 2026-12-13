-- 102: Observabilidade Fase 1 (Ver) — incidentes de sistema.
-- Erro 5xx, exceção não tratada e lentidão viram evento visível no painel
-- Saúde da Operação, com alerta por e-mail (fail-closed, ver
-- backend/services/observabilidadeService.js). Aditiva e idempotente.
-- Aplicar no SQL Editor do Supabase (projeto Matopiba), como as anteriores.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.system_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critica', 'alta', 'media')),
  source TEXT NOT NULL DEFAULT 'api',
  kind TEXT NOT NULL CHECK (kind IN ('erro_5xx', 'excecao', 'lentidao', 'teste', 'job')),
  method TEXT NULL,
  path TEXT NULL,
  status_code INT NULL,
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  actor_user_id UUID NULL,
  correlation_id TEXT NULL,
  message TEXT NOT NULL,
  duration_ms INT NULL,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'resolvido')),
  alert_status TEXT NOT NULL DEFAULT 'nao_enviado'
    CHECK (alert_status IN ('nao_enviado', 'enviado', 'suprimido', 'sem_configuracao', 'erro')),
  alert_detail TEXT NULL,
  alerted_at TIMESTAMPTZ NULL,
  resolved_at TIMESTAMPTZ NULL,
  resolved_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_incidents_created
  ON public.system_incidents (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_incidents_status
  ON public.system_incidents (status, severity, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_incidents_fingerprint
  ON public.system_incidents (fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_incidents_empresa
  ON public.system_incidents (empresa_id, created_at DESC);

ALTER TABLE public.system_incidents ENABLE ROW LEVEL SECURITY;

-- Leitura direta fora da API: super-admin vê tudo; admin da empresa vê só os
-- incidentes da própria empresa. Escrita é da API (service role), que valida
-- permissão antes. Incidente sem empresa (falha global) é só do super-admin.
DROP POLICY IF EXISTS system_incidents_tenant_access ON public.system_incidents;
CREATE POLICY system_incidents_tenant_access ON public.system_incidents
  FOR SELECT TO authenticated
  USING (
    rls_is_super_admin()
    OR (empresa_id IS NOT NULL AND empresa_id = rls_empresa_id() AND rls_is_company_admin())
  );
