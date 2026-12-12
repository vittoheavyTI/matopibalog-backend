-- 093: perfil "Gestor da Empresa" (stable_key 'gestor').
--
-- Decisão de Jordão (2026-12-11): o gestor da empresa tem TODAS as permissões
-- da empresa, menos a parte de super-administrador. Super-admin NÃO é uma
-- permissão do catálogo: é a flag de plataforma `is_super_admin`, fora dos
-- templates — nenhum template a concede, e esta migration não a toca.
-- Portanto o Gestor recebe o mesmo conjunto do Administrador (todas as
-- chaves do tenant), com duas fronteiras explícitas:
--   * não acessa áreas de plataforma (Sistema, Aparência global, billing
--     da plataforma, outras empresas) — gates `is_super_admin`, inalterados;
--   * não recebe `campaign.dispatch_respond`, que é a resposta do MOTORISTA
--     a uma oferta, não uma autoridade de gestão.
-- A contenção de atribuição continua valendo: só quem já tem tudo (admin/
-- gestor/super-admin) consegue atribuir o perfil Gestor a outra pessoa.
-- Idempotente; não sobrescreve edições que a empresa fizer no template.

CREATE OR REPLACE FUNCTION public.ensure_gestor_template_for_empresa(p_empresa_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $gestor$
DECLARE
  v_tpl uuid;
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;

  INSERT INTO public.permission_templates
    (empresa_id, stable_key, display_name, descricao, is_system_baseline, editable, driver_financial_visibility_mode)
  VALUES (
    p_empresa_id, 'gestor', 'Gestor da Empresa',
    'Todas as permissões da empresa (operação, frota, financeiro, usuários e configurações), sem acesso de super-administrador da plataforma nem a outras empresas.',
    true, true, NULL
  )
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;

  SELECT id INTO v_tpl FROM public.permission_templates
   WHERE empresa_id = p_empresa_id AND stable_key = 'gestor';

  -- Baseline = todas as chaves do tenant (espelha TEMPLATE_BASELINE_ALLOW.gestor
  -- em backend/services/permissions/permissionRegistry.js). Só insere o que
  -- faltar: edições futuras da empresa não são sobrescritas.
  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT v_tpl, k, true FROM unnest(ARRAY[
    'company.settings.view','company.settings.manage','users.view','users.manage',
    'permissions.manage','freight.view','freight.create','freight.manage','freight.finish',
    'launch.view','launch.create','launch.approve','launch.reject','launch.cancel',
    'documents.view','documents.manage','drivers.view','drivers.manage',
    'fleet.view','fleet.manage','fleet.delete','pendencias.sla.manage',
    'campaign.view','campaign.create','campaign.plan','campaign.approve','campaign.manage','campaign.dispatch',
    'finance.operational.view','finance.operational.manage','finance.saas.view',
    'reports.operational.view','reports.financial.view',
    'estrutura_operacional.gerenciar','integracoes_erp.gerenciar','acesso_corporativo_sso.gerenciar',
    'partner_network.view','partner_network.manage','partner_network.share','partner_network.respond'
  ]) AS k
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$gestor$;

-- Backfill das empresas existentes (usuários e, se existir, tabela empresas).
DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT DISTINCT empresa_id FROM public.usuarios WHERE empresa_id IS NOT NULL
  LOOP
    PERFORM public.ensure_gestor_template_for_empresa(v_emp);
  END LOOP;
  IF to_regclass('public.empresas') IS NOT NULL THEN
    FOR v_emp IN EXECUTE 'SELECT id FROM public.empresas'
    LOOP
      PERFORM public.ensure_gestor_template_for_empresa(v_emp);
    END LOOP;
  END IF;
END
$seed$;
