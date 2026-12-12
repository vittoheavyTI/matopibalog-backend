-- 097: Portal do Embarcador em empresas novas + Gestor/Comercial.
-- As migrations 080/081 semearam shipper_portal.* só nas empresas existentes e
-- o provisionamento de empresa nova não chamava os ensures: empresa nova nascia
-- sem ninguém podendo convidar embarcador (403 shipper_portal.manage).
-- Política: administrador/gestor = manage+review+share; gerente_frota e
-- comercial = review+share; demais = default deny. Idempotente/aditiva.

CREATE OR REPLACE FUNCTION public.ensure_shipper_portal_template_permissions_for_empresa(p_empresa_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tpl record; v_keys text[];
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id obrigatorio' USING ERRCODE = '23514'; END IF;
  FOR v_tpl IN SELECT id, stable_key FROM public.permission_templates WHERE empresa_id = p_empresa_id LOOP
    v_keys := CASE v_tpl.stable_key
      WHEN 'administrador' THEN ARRAY['shipper_portal.manage','shipper_portal.requests.review']
      WHEN 'gestor' THEN ARRAY['shipper_portal.manage','shipper_portal.requests.review']
      WHEN 'gerente_frota' THEN ARRAY['shipper_portal.requests.review']
      WHEN 'comercial' THEN ARRAY['shipper_portal.requests.review']
      ELSE ARRAY[]::text[] END;
    INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
    SELECT v_tpl.id, key, true FROM unnest(v_keys) AS key
    ON CONFLICT (template_id, permission_key) DO NOTHING;
  END LOOP;
END; $$;

CREATE OR REPLACE FUNCTION public.ensure_shipper_portal_b_permissions_for_empresa(p_empresa_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tpl record; v_keys text[];
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id obrigatorio' USING ERRCODE = '23514'; END IF;
  FOR v_tpl IN SELECT id, stable_key FROM public.permission_templates WHERE empresa_id = p_empresa_id LOOP
    v_keys := CASE v_tpl.stable_key
      WHEN 'administrador' THEN ARRAY['shipper_portal.documents.share']
      WHEN 'gestor' THEN ARRAY['shipper_portal.documents.share']
      WHEN 'gerente_frota' THEN ARRAY['shipper_portal.documents.share']
      WHEN 'comercial' THEN ARRAY['shipper_portal.documents.share']
      ELSE ARRAY[]::text[] END;
    INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
    SELECT v_tpl.id, key, true FROM unnest(v_keys) AS key
    ON CONFLICT (template_id, permission_key) DO NOTHING;
  END LOOP;
END; $$;

REVOKE ALL ON FUNCTION public.ensure_shipper_portal_template_permissions_for_empresa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_shipper_portal_template_permissions_for_empresa(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ensure_shipper_portal_b_permissions_for_empresa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_shipper_portal_b_permissions_for_empresa(uuid) TO service_role;

DO $$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT id FROM public.empresas LOOP
    PERFORM public.ensure_shipper_portal_template_permissions_for_empresa(v_emp);
    PERFORM public.ensure_shipper_portal_b_permissions_for_empresa(v_emp);
  END LOOP;
END $$;
