-- 099: reparo da divergência da 096 aplicada em produção + baselines completos.
--
-- Diagnóstico (2026-12-12, reproduzido em produção):
--  1) register-empresa retornava 500 "Erro ao criar empresa": a aplicação da
--     096 no banco criou colunas fiscais avulsas em public.empresas
--     (regime_tributario, regime_tributario_reforma, aliquota_ibs/cbs/is,
--     cst_reforma, ncm_padrao, segmento_fiscal...) com DEFAULT/FK que o
--     INSERT de empresa nova não satisfaz. O código nunca lê essas colunas.
--  2) As tabelas reais da 096 (empresa_configuracao_fiscal/_events) NÃO
--     existiam: GET /fiscal/reforma-tributaria devolvia available=false.
--  3) Perfil Comercial ausente em /admin/perfis-acesso: o template comercial
--     tinha finance.tax.view/partner_network.view, mas o template
--     administrador da empresa não (templates antigos não recebem chaves
--     novas do registry), e a regra de contenção barrava a atribuição.
--     Idem Gestor com baseline parcial (098).
--
-- Reparo aditivo/idempotente: não apaga colunas nem dados; remove só a FK e
-- os DEFAULTs das colunas avulsas, cria as tabelas da 096, recria os ensures
-- de Gestor/Comercial com o baseline completo do registry e faz backfill de
-- TODAS as chaves baseline ausentes nos templates existentes
-- (ON CONFLICT DO NOTHING: edição da empresa, inclusive allowed=false, é
-- preservada). Aplicar no SQL Editor do Supabase após o merge.

-- 1) Desarma as colunas avulsas em empresas (FK + DEFAULTs).
DO $fix$
DECLARE
  v_col text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conname = 'fk_empresas_regime_tributario_reforma'
                AND conrelid = 'public.empresas'::regclass) THEN
    ALTER TABLE public.empresas DROP CONSTRAINT fk_empresas_regime_tributario_reforma;
  END IF;
  FOREACH v_col IN ARRAY ARRAY[
    'regime_tributario','regime_tributario_reforma','enquadramento_reforma',
    'optante_simples','aliquota_ibs','aliquota_cbs','aliquota_is',
    'cst_reforma','ncm_padrao','segmento_fiscal'
  ] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'empresas'
                  AND column_name = v_col) THEN
      EXECUTE format('ALTER TABLE public.empresas ALTER COLUMN %I DROP DEFAULT', v_col);
      EXECUTE format('ALTER TABLE public.empresas ALTER COLUMN %I DROP NOT NULL', v_col);
    END IF;
  END LOOP;
END
$fix$;

-- 2) Tabelas reais da 096 (idênticas ao arquivo 096 do repositório).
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

-- 3) Backfill de baseline (espelho de TEMPLATE_BASELINE_ALLOW do registry).
--    Função reutilizável pelo provisionamento de empresa nova; só insere o
--    que falta, nunca sobrescreve edição da empresa.
CREATE OR REPLACE FUNCTION public.ensure_baseline_template_permissions_for_empresa(p_empresa_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $baseline$
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;
  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT t.id, v.permission_key, true
  FROM public.permission_templates t
  JOIN (VALUES
    ('administrador', 'company.settings.view'),
    ('administrador', 'company.settings.manage'),
    ('administrador', 'users.view'),
    ('administrador', 'users.manage'),
    ('administrador', 'permissions.manage'),
    ('administrador', 'freight.view'),
    ('administrador', 'freight.create'),
    ('administrador', 'freight.manage'),
    ('administrador', 'freight.finish'),
    ('administrador', 'launch.view'),
    ('administrador', 'launch.create'),
    ('administrador', 'launch.approve'),
    ('administrador', 'launch.reject'),
    ('administrador', 'launch.cancel'),
    ('administrador', 'documents.view'),
    ('administrador', 'documents.manage'),
    ('administrador', 'drivers.view'),
    ('administrador', 'drivers.manage'),
    ('administrador', 'fleet.view'),
    ('administrador', 'fleet.manage'),
    ('administrador', 'fleet.delete'),
    ('administrador', 'pendencias.sla.manage'),
    ('administrador', 'campaign.view'),
    ('administrador', 'campaign.create'),
    ('administrador', 'campaign.plan'),
    ('administrador', 'campaign.approve'),
    ('administrador', 'campaign.manage'),
    ('administrador', 'campaign.dispatch'),
    ('administrador', 'finance.operational.view'),
    ('administrador', 'finance.operational.manage'),
    ('administrador', 'finance.tax.view'),
    ('administrador', 'finance.tax.manage'),
    ('administrador', 'finance.saas.view'),
    ('administrador', 'reports.operational.view'),
    ('administrador', 'reports.financial.view'),
    ('administrador', 'estrutura_operacional.gerenciar'),
    ('administrador', 'integracoes_erp.gerenciar'),
    ('administrador', 'acesso_corporativo_sso.gerenciar'),
    ('administrador', 'partner_network.view'),
    ('administrador', 'partner_network.manage'),
    ('administrador', 'partner_network.share'),
    ('administrador', 'partner_network.respond'),
    ('administrador', 'shipper_portal.manage'),
    ('administrador', 'shipper_portal.requests.review'),
    ('administrador', 'shipper_portal.documents.share'),
    ('gestor', 'company.settings.view'),
    ('gestor', 'company.settings.manage'),
    ('gestor', 'users.view'),
    ('gestor', 'users.manage'),
    ('gestor', 'permissions.manage'),
    ('gestor', 'freight.view'),
    ('gestor', 'freight.create'),
    ('gestor', 'freight.manage'),
    ('gestor', 'freight.finish'),
    ('gestor', 'launch.view'),
    ('gestor', 'launch.create'),
    ('gestor', 'launch.approve'),
    ('gestor', 'launch.reject'),
    ('gestor', 'launch.cancel'),
    ('gestor', 'documents.view'),
    ('gestor', 'documents.manage'),
    ('gestor', 'drivers.view'),
    ('gestor', 'drivers.manage'),
    ('gestor', 'fleet.view'),
    ('gestor', 'fleet.manage'),
    ('gestor', 'fleet.delete'),
    ('gestor', 'pendencias.sla.manage'),
    ('gestor', 'campaign.view'),
    ('gestor', 'campaign.create'),
    ('gestor', 'campaign.plan'),
    ('gestor', 'campaign.approve'),
    ('gestor', 'campaign.manage'),
    ('gestor', 'campaign.dispatch'),
    ('gestor', 'finance.operational.view'),
    ('gestor', 'finance.operational.manage'),
    ('gestor', 'finance.tax.view'),
    ('gestor', 'finance.tax.manage'),
    ('gestor', 'finance.saas.view'),
    ('gestor', 'reports.operational.view'),
    ('gestor', 'reports.financial.view'),
    ('gestor', 'estrutura_operacional.gerenciar'),
    ('gestor', 'integracoes_erp.gerenciar'),
    ('gestor', 'acesso_corporativo_sso.gerenciar'),
    ('gestor', 'partner_network.view'),
    ('gestor', 'partner_network.manage'),
    ('gestor', 'partner_network.share'),
    ('gestor', 'partner_network.respond'),
    ('gestor', 'shipper_portal.manage'),
    ('gestor', 'shipper_portal.requests.review'),
    ('gestor', 'shipper_portal.documents.share'),
    ('operador', 'company.settings.view'),
    ('operador', 'freight.view'),
    ('operador', 'freight.create'),
    ('operador', 'freight.manage'),
    ('operador', 'launch.view'),
    ('operador', 'launch.create'),
    ('operador', 'documents.view'),
    ('operador', 'documents.manage'),
    ('operador', 'drivers.view'),
    ('operador', 'campaign.view'),
    ('operador', 'campaign.create'),
    ('operador', 'campaign.plan'),
    ('operador', 'reports.operational.view'),
    ('gerente_frota', 'company.settings.view'),
    ('gerente_frota', 'freight.view'),
    ('gerente_frota', 'freight.create'),
    ('gerente_frota', 'freight.manage'),
    ('gerente_frota', 'freight.finish'),
    ('gerente_frota', 'launch.view'),
    ('gerente_frota', 'launch.create'),
    ('gerente_frota', 'launch.approve'),
    ('gerente_frota', 'launch.reject'),
    ('gerente_frota', 'launch.cancel'),
    ('gerente_frota', 'documents.view'),
    ('gerente_frota', 'documents.manage'),
    ('gerente_frota', 'drivers.view'),
    ('gerente_frota', 'drivers.manage'),
    ('gerente_frota', 'fleet.view'),
    ('gerente_frota', 'fleet.manage'),
    ('gerente_frota', 'fleet.delete'),
    ('gerente_frota', 'pendencias.sla.manage'),
    ('gerente_frota', 'campaign.view'),
    ('gerente_frota', 'campaign.create'),
    ('gerente_frota', 'campaign.plan'),
    ('gerente_frota', 'campaign.approve'),
    ('gerente_frota', 'campaign.manage'),
    ('gerente_frota', 'campaign.dispatch'),
    ('gerente_frota', 'reports.operational.view'),
    ('gerente_frota', 'partner_network.view'),
    ('gerente_frota', 'partner_network.manage'),
    ('gerente_frota', 'partner_network.share'),
    ('gerente_frota', 'partner_network.respond'),
    ('gerente_frota', 'shipper_portal.requests.review'),
    ('gerente_frota', 'shipper_portal.documents.share'),
    ('gerente_filial', 'company.settings.view'),
    ('gerente_filial', 'freight.view'),
    ('gerente_filial', 'freight.create'),
    ('gerente_filial', 'freight.manage'),
    ('gerente_filial', 'freight.finish'),
    ('gerente_filial', 'launch.view'),
    ('gerente_filial', 'launch.create'),
    ('gerente_filial', 'launch.approve'),
    ('gerente_filial', 'launch.reject'),
    ('gerente_filial', 'launch.cancel'),
    ('gerente_filial', 'documents.view'),
    ('gerente_filial', 'documents.manage'),
    ('gerente_filial', 'drivers.view'),
    ('gerente_filial', 'drivers.manage'),
    ('gerente_filial', 'campaign.view'),
    ('gerente_filial', 'campaign.create'),
    ('gerente_filial', 'campaign.plan'),
    ('gerente_filial', 'campaign.approve'),
    ('gerente_filial', 'reports.operational.view'),
    ('gerente_regional', 'company.settings.view'),
    ('gerente_regional', 'freight.view'),
    ('gerente_regional', 'freight.create'),
    ('gerente_regional', 'freight.manage'),
    ('gerente_regional', 'freight.finish'),
    ('gerente_regional', 'launch.view'),
    ('gerente_regional', 'launch.create'),
    ('gerente_regional', 'launch.approve'),
    ('gerente_regional', 'launch.reject'),
    ('gerente_regional', 'launch.cancel'),
    ('gerente_regional', 'documents.view'),
    ('gerente_regional', 'documents.manage'),
    ('gerente_regional', 'drivers.view'),
    ('gerente_regional', 'drivers.manage'),
    ('gerente_regional', 'campaign.view'),
    ('gerente_regional', 'campaign.create'),
    ('gerente_regional', 'campaign.plan'),
    ('gerente_regional', 'campaign.approve'),
    ('gerente_regional', 'reports.operational.view'),
    ('gerente_nacional', 'company.settings.view'),
    ('gerente_nacional', 'freight.view'),
    ('gerente_nacional', 'freight.create'),
    ('gerente_nacional', 'freight.manage'),
    ('gerente_nacional', 'freight.finish'),
    ('gerente_nacional', 'launch.view'),
    ('gerente_nacional', 'launch.create'),
    ('gerente_nacional', 'launch.approve'),
    ('gerente_nacional', 'launch.reject'),
    ('gerente_nacional', 'launch.cancel'),
    ('gerente_nacional', 'documents.view'),
    ('gerente_nacional', 'documents.manage'),
    ('gerente_nacional', 'drivers.view'),
    ('gerente_nacional', 'drivers.manage'),
    ('gerente_nacional', 'campaign.view'),
    ('gerente_nacional', 'campaign.create'),
    ('gerente_nacional', 'campaign.plan'),
    ('gerente_nacional', 'campaign.approve'),
    ('gerente_nacional', 'reports.operational.view'),
    ('financeiro', 'company.settings.view'),
    ('financeiro', 'freight.view'),
    ('financeiro', 'launch.view'),
    ('financeiro', 'documents.view'),
    ('financeiro', 'finance.operational.view'),
    ('financeiro', 'finance.operational.manage'),
    ('financeiro', 'finance.tax.view'),
    ('financeiro', 'finance.tax.manage'),
    ('financeiro', 'finance.saas.view'),
    ('financeiro', 'reports.operational.view'),
    ('financeiro', 'reports.financial.view'),
    ('embarcador', 'freight.view'),
    ('embarcador', 'documents.view'),
    ('embarcador', 'reports.operational.view'),
    ('comercial', 'company.settings.view'),
    ('comercial', 'freight.view'),
    ('comercial', 'freight.create'),
    ('comercial', 'freight.manage'),
    ('comercial', 'documents.view'),
    ('comercial', 'documents.manage'),
    ('comercial', 'drivers.view'),
    ('comercial', 'fleet.view'),
    ('comercial', 'campaign.view'),
    ('comercial', 'campaign.create'),
    ('comercial', 'campaign.plan'),
    ('comercial', 'finance.operational.view'),
    ('comercial', 'finance.tax.view'),
    ('comercial', 'reports.operational.view'),
    ('comercial', 'partner_network.view'),
    ('comercial', 'shipper_portal.requests.review'),
    ('comercial', 'shipper_portal.documents.share'),
    ('motorista', 'freight.view'),
    ('motorista', 'launch.view'),
    ('motorista', 'launch.create'),
    ('motorista', 'documents.view'),
    ('motorista', 'campaign.dispatch_respond')
  ) AS v(stable_key, permission_key) ON v.stable_key = t.stable_key
  WHERE t.empresa_id = p_empresa_id AND t.is_system_baseline = true
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$baseline$;

REVOKE ALL ON FUNCTION public.ensure_baseline_template_permissions_for_empresa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_baseline_template_permissions_for_empresa(uuid) TO service_role;

-- 4) Ensures de Gestor/Comercial com baseline completo (absorve a 098).
CREATE OR REPLACE FUNCTION public.ensure_gestor_template_for_empresa(p_empresa_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $gestor$
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;
  INSERT INTO public.permission_templates
    (empresa_id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode)
  VALUES (p_empresa_id, 'gestor', 'Gestor da Empresa',
    'Todas as permissões da empresa (operação, frota, financeiro, usuários e configurações), sem acesso de super-administrador da plataforma nem a outras empresas.',
    true, true, NULL)
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;
  PERFORM public.ensure_baseline_template_permissions_for_empresa(p_empresa_id);
END;
$gestor$;

CREATE OR REPLACE FUNCTION public.ensure_comercial_template_for_empresa(p_empresa_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $comercial$
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;
  INSERT INTO public.permission_templates
    (empresa_id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode)
  VALUES (p_empresa_id, 'comercial', 'Comercial / Mesa de Frete',
    'Fecha frete com o embarcador: estima rota/custos na Mesa de Frete e lança o frete para aprovação. Sem administração, usuários ou financeiro por padrão.',
    true, true, NULL)
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;
  PERFORM public.ensure_baseline_template_permissions_for_empresa(p_empresa_id);
END;
$comercial$;

-- 5) Backfill em todas as empresas existentes.
DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT id FROM public.empresas LOOP
    PERFORM public.ensure_gestor_template_for_empresa(v_emp);
    PERFORM public.ensure_comercial_template_for_empresa(v_emp);
    PERFORM public.ensure_baseline_template_permissions_for_empresa(v_emp);
  END LOOP;
END
$seed$;
