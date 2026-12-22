-- 146: perfil Embarcador/Cliente solicitante atribuível na criação de usuários.
-- Identidade EXTERNA do Portal: template baseline SEM permissões internas
-- (sem Mesa/Frota/Torre/Financeiro/Configurações/usuários). Criar usuário com
-- este perfil provisiona organização+convite do Portal, nunca conta interna.
-- Aditiva/idempotente; não aplicar sem janela/autorização.
INSERT INTO public.permission_templates (empresa_id, stable_key, display_name, descricao, is_system_baseline)
SELECT e.id, 'embarcador', 'Embarcador',
  'Cliente solicitante externo: cria e acompanha as próprias solicitações no Portal do Embarcador, sem acesso ao sistema interno.',
  true
FROM public.empresas e
ON CONFLICT (empresa_id, stable_key) DO NOTHING;

-- Baseline interno vazio: remove qualquer concessão interna antiga do template.
DELETE FROM public.permission_template_permissions p
USING public.permission_templates t
WHERE p.template_id = t.id AND t.stable_key = 'embarcador' AND p.allowed = true;
