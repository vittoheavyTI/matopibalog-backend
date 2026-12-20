-- 137: poda Gestor/Comercial (validação Mesa por profissional, 2026-12-20).
-- Gestor aprova/comanda; Comercial fecha frete. Administração de usuários,
-- perfis, configurações, financeiro SaaS e governança são do Administrador.
-- Grava allowed=false (não DELETE, para o backfill não re-conceder).
-- Idempotente. NÃO aplicada automaticamente: gate de migration em produção.
-- O resolver já aplica o teto na leitura (role_ceiling); esta migration
-- alinha o banco para a tela de perfis mostrar o padrão real.

UPDATE public.permission_template_permissions p
SET allowed = false
FROM public.permission_templates t
WHERE p.template_id = t.id
  AND t.stable_key = 'gestor'
  AND p.permission_key IN (
    'company.settings.manage', 'users.manage', 'permissions.manage',
    'fleet.delete', 'finance.operational.manage', 'finance.tax.view',
    'finance.tax.manage', 'finance.saas.view', 'shipper_portal.manage',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar',
    'acesso_corporativo_sso.gerenciar'
  );

UPDATE public.permission_template_permissions p
SET allowed = false
FROM public.permission_templates t
WHERE p.template_id = t.id
  AND t.stable_key = 'comercial'
  AND p.permission_key IN (
    'company.settings.manage', 'users.view', 'users.manage',
    'permissions.manage', 'launch.approve', 'launch.reject', 'launch.cancel',
    'drivers.manage', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'finance.operational.view', 'finance.operational.manage',
    'finance.tax.view', 'finance.tax.manage', 'finance.saas.view',
    'reports.financial.view', 'audit.view', 'shipper_portal.manage',
    'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'conversations.view', 'conversations.manage',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar',
    'acesso_corporativo_sso.gerenciar'
  );

UPDATE public.permission_templates
SET descricao = 'Aprova e comanda a operação: fretes, frota, motoristas, campanhas e relatórios. Sem administração de usuários, perfis, configurações, financeiro SaaS ou governança — isso é do Administrador.'
WHERE stable_key = 'gestor';
