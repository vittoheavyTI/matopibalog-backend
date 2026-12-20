-- 138 — Flexibilidade de permissões por empresa/profissional (2026-12-20).
-- Padrão seguro por profissão (Gestor/Comercial podados) continua sendo o
-- ponto de partida, mas cada empresa pode liberar além do padrão conforme
-- sua particularidade. Para distinguir liberação deliberada de herança do
-- seed antigo amplo, a linha do perfil ganha origem/autor/quando:
--   origem 'baseline'    = padrão do sistema (não fura o padrão seguro)
--   origem 'empresa'     = liberado pela própria empresa (auditado)
--   origem 'super_admin' = liberado pelo super-admin ajudando ESTA empresa
--                          (sempre escopado por empresa_id; sem vazamento
--                          entre empresas)
-- Exceção individual (user_permission_overrides) já é explícita por
-- profissional+empresa e também libera além do padrão, com auditoria em
-- permission_change_events. Idempotente; não concede nada por si só.
ALTER TABLE public.permission_template_permissions
  ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'baseline',
  ADD COLUMN IF NOT EXISTS liberado_por uuid NULL,
  ADD COLUMN IF NOT EXISTS liberado_em timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_template_permissions_origem_check'
  ) THEN
    ALTER TABLE public.permission_template_permissions
      ADD CONSTRAINT permission_template_permissions_origem_check
      CHECK (origem = ANY (ARRAY['baseline','empresa','super_admin']::text[]));
  END IF;
END $$;

COMMENT ON COLUMN public.permission_template_permissions.origem IS
  'baseline = padrão seguro do sistema; empresa/super_admin = liberação explícita registrada (autor em liberado_por, auditoria em permission_change_events).';
