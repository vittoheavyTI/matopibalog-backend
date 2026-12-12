-- 096: Preparo para a Reforma Tributária do Consumo (vigência jan/2027).
-- Perfil fiscal da empresa + parâmetros tributários editáveis por vigência
-- (JSONB validado no backend) + trilha de auditoria com antes/depois.
-- Sem linha salva valem os padrões do backend. Aditiva e idempotente: não
-- apaga nem altera dados existentes. NÃO emite documento fiscal nenhum —
-- o gate de homologação/contador continua fechado.
-- Antes desta migration a leitura devolve os padrões (available=false), o
-- simulador funciona e a escrita fica bloqueada com erro claro (503).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.empresa_configuracao_fiscal (
  empresa_id UUID PRIMARY KEY REFERENCES public.empresas(id) ON DELETE CASCADE,
  perfil JSONB NOT NULL DEFAULT '{}'::jsonb,
  parametros JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(perfil) = 'object'),
  CHECK (jsonb_typeof(parametros) = 'object')
);

CREATE TABLE IF NOT EXISTS public.empresa_configuracao_fiscal_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  previous_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS empresa_configuracao_fiscal_events_empresa_idx
  ON public.empresa_configuracao_fiscal_events (empresa_id, created_at DESC);

ALTER TABLE public.empresa_configuracao_fiscal ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_configuracao_fiscal_events ENABLE ROW LEVEL SECURITY;

-- Leitura/escrita direta (fora da API): admin da empresa e super-admin.
-- A API usa service role e valida finance.tax.view/manage antes de gravar.
DROP POLICY IF EXISTS empresa_configuracao_fiscal_tenant_access ON public.empresa_configuracao_fiscal;
CREATE POLICY empresa_configuracao_fiscal_tenant_access ON public.empresa_configuracao_fiscal
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

DROP POLICY IF EXISTS empresa_configuracao_fiscal_events_tenant_access ON public.empresa_configuracao_fiscal_events;
CREATE POLICY empresa_configuracao_fiscal_events_tenant_access ON public.empresa_configuracao_fiscal_events
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

-- Permissões do preparo tributário nos templates existentes (paridade com
-- TEMPLATE_BASELINE_ALLOW do permissionRegistry): Administrador, Gestor e
-- Financeiro veem e gerenciam; Comercial/Mesa de Frete só visualiza
-- (simulador na precificação). Demais perfis por template editável/override.
-- Não sobrescreve edições já feitas pela empresa além de conceder o acesso.
INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, chave, true
FROM public.permission_templates t
CROSS JOIN (VALUES ('finance.tax.view'), ('finance.tax.manage')) AS v(chave)
WHERE t.stable_key IN ('administrador', 'gestor', 'financeiro')
ON CONFLICT (template_id, permission_key) DO UPDATE SET allowed = true;

INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, 'finance.tax.view', true
FROM public.permission_templates t
WHERE t.stable_key IN ('comercial')
ON CONFLICT (template_id, permission_key) DO UPDATE SET allowed = true;
