-- 120: Hierarquia de Suporte TI (2026-12-17)
-- Analista Júnior (só própria fila), Analista Pleno (própria + novos,
-- transfere com motivo, ranking sem comentários) e Analista Sênior —
-- Gerente de Suporte TI (todos os responsáveis, atribui/transfere,
-- valida feedbacks, ranking/SLA, cria/desativa Júnior e Pleno).
-- Sem billing, segredos, exclusão ou regra de SLA para nenhum nível.
-- Super-admin cria Sênior; Sênior cria Júnior/Pleno; cliente nunca vê.
-- Usuários do template legado analista_suporte migram para Pleno
-- (mesmo alcance prático de hoje: própria fila + novos + transferir).
-- Aditiva/idempotente. Aplicar uma única vez via SQL Editor, com
-- pré/pós-checagem; registrar em docs/MIGRATIONS_APLICADAS.md.

BEGIN;

CREATE OR REPLACE FUNCTION public.ensure_support_hierarchy_templates_for_empresa(p_empresa_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $hierarquia$
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;

  INSERT INTO public.permission_templates (empresa_id, stable_key, display_name, descricao, is_system_baseline)
  VALUES
    (p_empresa_id, 'analista_junior_suporte_ti', 'Analista Júnior — Suporte TI',
     'Somente a própria fila: responde e resolve tickets atribuídos a ele. Sem transferir, ranking ou tickets de outros.', true),
    (p_empresa_id, 'analista_pleno_suporte_ti', 'Analista Pleno — Suporte TI',
     'Própria fila e tickets novos sem responsável; transfere com motivo e vê ranking sem comentários.', true),
    (p_empresa_id, 'analista_senior_gerente_suporte_ti', 'Analista Sênior — Gerente de Suporte TI',
     'Vê todos os responsáveis, atribui/transfere, valida feedbacks, acompanha ranking e cria/desativa Júnior e Pleno. Sem billing, segredos, exclusão ou regra de SLA.', true)
  ON CONFLICT (empresa_id, stable_key) DO NOTHING;

  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT t.id, v.permission_key, true
  FROM public.permission_templates t
  JOIN (VALUES
    ('analista_junior_suporte_ti', 'tickets.view_all'),
    ('analista_junior_suporte_ti', 'tickets.pause_sla'),
    ('analista_junior_suporte_ti', 'conversations.support'),
    ('analista_junior_suporte_ti', 'company.settings.view'),
    ('analista_junior_suporte_ti', 'freight.view'),
    ('analista_junior_suporte_ti', 'documents.view'),
    ('analista_junior_suporte_ti', 'drivers.view'),
    ('analista_junior_suporte_ti', 'reports.operational.view'),
    ('analista_pleno_suporte_ti', 'tickets.view_all'),
    ('analista_pleno_suporte_ti', 'tickets.view_new'),
    ('analista_pleno_suporte_ti', 'tickets.assign'),
    ('analista_pleno_suporte_ti', 'tickets.pause_sla'),
    ('analista_pleno_suporte_ti', 'support.ranking.view'),
    ('analista_pleno_suporte_ti', 'support.impersonate_audited'),
    ('analista_pleno_suporte_ti', 'conversations.support'),
    ('analista_pleno_suporte_ti', 'company.settings.view'),
    ('analista_pleno_suporte_ti', 'freight.view'),
    ('analista_pleno_suporte_ti', 'documents.view'),
    ('analista_pleno_suporte_ti', 'drivers.view'),
    ('analista_pleno_suporte_ti', 'reports.operational.view'),
    ('analista_pleno_suporte_ti', 'audit.view'),
    ('analista_senior_gerente_suporte_ti', 'tickets.view_all'),
    ('analista_senior_gerente_suporte_ti', 'tickets.view_new'),
    ('analista_senior_gerente_suporte_ti', 'tickets.view_team'),
    ('analista_senior_gerente_suporte_ti', 'tickets.assign'),
    ('analista_senior_gerente_suporte_ti', 'tickets.pause_sla'),
    ('analista_senior_gerente_suporte_ti', 'support.ranking.view'),
    ('analista_senior_gerente_suporte_ti', 'support.feedback.validate'),
    ('analista_senior_gerente_suporte_ti', 'support.team.manage'),
    ('analista_senior_gerente_suporte_ti', 'support.impersonate_audited'),
    ('analista_senior_gerente_suporte_ti', 'conversations.support'),
    ('analista_senior_gerente_suporte_ti', 'company.settings.view'),
    ('analista_senior_gerente_suporte_ti', 'users.view'),
    ('analista_senior_gerente_suporte_ti', 'freight.view'),
    ('analista_senior_gerente_suporte_ti', 'documents.view'),
    ('analista_senior_gerente_suporte_ti', 'drivers.view'),
    ('analista_senior_gerente_suporte_ti', 'reports.operational.view'),
    ('analista_senior_gerente_suporte_ti', 'audit.view')
  ) AS v(stable_key, permission_key) ON v.stable_key = t.stable_key
  WHERE t.empresa_id = p_empresa_id
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$hierarquia$;

REVOKE ALL ON FUNCTION public.ensure_support_hierarchy_templates_for_empresa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_support_hierarchy_templates_for_empresa(uuid) TO service_role;

DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT id FROM public.empresas LOOP
    PERFORM public.ensure_support_hierarchy_templates_for_empresa(v_emp);
  END LOOP;
END
$seed$;

-- Migração segura do legado: quem era analista_suporte vira Pleno na
-- mesma empresa-âncora. Nenhum usuário é apagado; overrides individuais
-- são preservados.
UPDATE public.usuarios u
SET permission_template_id = pleno.id
FROM public.permission_templates legado
JOIN public.permission_templates pleno
  ON pleno.empresa_id = legado.empresa_id
 AND pleno.stable_key = 'analista_pleno_suporte_ti'
WHERE legado.stable_key = 'analista_suporte'
  AND u.permission_template_id = legado.id
  AND u.empresa_id = legado.empresa_id;

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT stable_key, count(*) FROM public.permission_templates
--    WHERE stable_key LIKE 'analista_%suporte%' GROUP BY stable_key;
--   SELECT count(*) FROM public.usuarios u
--     JOIN public.permission_templates t ON t.id = u.permission_template_id
--    WHERE t.stable_key = 'analista_suporte'; -- esperado: 0
