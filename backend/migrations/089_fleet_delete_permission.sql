-- 089: permissão elevada fleet.delete (cancelar/excluir registros da frota).
-- Concede apenas aos templates Administrador e Gerente de Frota existentes;
-- demais perfis podem receber por override/template editável. Idempotente.
INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, 'fleet.delete', true
FROM public.permission_templates t
WHERE t.stable_key IN ('administrador', 'gerente_frota')
ON CONFLICT (template_id, permission_key) DO UPDATE SET allowed = true;
