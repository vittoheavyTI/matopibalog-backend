-- 098: Gestor da Empresa com baseline completo em todas as empresas.
-- Em produção o template gestor tinha só 15 chaves/empresa (645 linhas/43),
-- embora o baseline do registry (e o arquivo da 093) tenha todas as chaves do
-- tenant: a função aplicada divergia. Recria a função com o array completo
-- (inclui finance.tax.* da 096 e shipper_portal.* da 097) e backfilla sem
-- sobrescrever edições (ON CONFLICT DO NOTHING). Aditiva/idempotente.

CREATE OR REPLACE FUNCTION public.ensure_gestor_template_for_empresa(p_empresa_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $gestor$
DECLARE v_tpl uuid;
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;
  INSERT INTO public.permission_templates
    (empresa_id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode)
  VALUES (p_empresa_id, 'gestor', 'Gestor da Empresa',
    'Todas as permissões da empresa (operação, frota, financeiro, usuários e configurações), sem acesso de super-administrador da plataforma nem a outras empresas.',
    true, true, NULL)
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;
  SELECT id INTO v_tpl FROM public.permission_templates
   WHERE empresa_id = p_empresa_id AND stable_key = 'gestor';
  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT v_tpl, k, true FROM unnest(ARRAY[
    'company.settings.view','company.settings.manage','users.view','users.manage',
    'permissions.manage','freight.view','freight.create','freight.manage','freight.finish',
    'launch.view','launch.create','launch.approve','launch.reject','launch.cancel',
    'documents.view','documents.manage','drivers.view','drivers.manage',
    'fleet.view','fleet.manage','fleet.delete','pendencias.sla.manage',
    'campaign.view','campaign.create','campaign.plan','campaign.approve','campaign.manage','campaign.dispatch',
    'finance.operational.view','finance.operational.manage','finance.saas.view',
    'finance.tax.view','finance.tax.manage',
    'reports.operational.view','reports.financial.view',
    'estrutura_operacional.gerenciar','integracoes_erp.gerenciar','acesso_corporativo_sso.gerenciar',
    'partner_network.view','partner_network.manage','partner_network.share','partner_network.respond',
    'shipper_portal.manage','shipper_portal.requests.review','shipper_portal.documents.share'
  ]) AS k
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$gestor$;

DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT id FROM public.empresas LOOP
    PERFORM public.ensure_gestor_template_for_empresa(v_emp);
  END LOOP;
END
$seed$;
