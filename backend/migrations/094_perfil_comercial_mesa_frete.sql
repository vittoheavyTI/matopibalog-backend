-- 094: perfil "Comercial / Mesa de Frete" (stable_key 'comercial').
-- Macrofrente páginas por perfil, etapa 2. Idempotente; não sobrescreve
-- edições da empresa. NÃO aplicada automaticamente: gate de migration em
-- produção (SQL Editor do Supabase), como a 093 do Gestor.

CREATE OR REPLACE FUNCTION public.ensure_comercial_template_for_empresa(p_empresa_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $comercial$
DECLARE
  v_tpl uuid;
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;

  INSERT INTO public.permission_templates
    (empresa_id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode)
  VALUES (
    p_empresa_id, 'comercial', 'Comercial / Mesa de Frete',
    'Fecha frete com o embarcador: estima rota/custos na Mesa de Frete e lança o frete para aprovação. Sem administração, usuários ou financeiro por padrão.',
    true, true, NULL
  )
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;

  SELECT id INTO v_tpl FROM public.permission_templates
   WHERE empresa_id = p_empresa_id AND stable_key = 'comercial';

  -- Espelha TEMPLATE_BASELINE_ALLOW.comercial em permissionRegistry.js.
  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT v_tpl, k, true FROM unnest(ARRAY[
    'company.settings.view',
    'freight.view','freight.create','freight.manage',
    'documents.view','documents.manage',
    'drivers.view',
    'fleet.view',
    'campaign.view','campaign.create','campaign.plan',
    'finance.operational.view',
    'reports.operational.view',
    'partner_network.view'
  ]) AS k
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$comercial$;

DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT DISTINCT empresa_id FROM public.usuarios WHERE empresa_id IS NOT NULL
  LOOP
    PERFORM public.ensure_comercial_template_for_empresa(v_emp);
  END LOOP;
  IF to_regclass('public.empresas') IS NOT NULL THEN
    FOR v_emp IN EXECUTE 'SELECT id FROM public.empresas'
    LOOP
      PERFORM public.ensure_comercial_template_for_empresa(v_emp);
    END LOOP;
  END IF;
END
$seed$;
