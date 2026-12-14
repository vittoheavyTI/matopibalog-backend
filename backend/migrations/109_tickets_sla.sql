-- 109_tickets_sla.sql
-- Lote 7 (2026-12-14): Tickets/SLA (prévia aprovada + modo trabalho).
-- Número conferido livre após 105/106/107/108: aplicar nesta ordem.
-- ADITIVA e idempotente. Sem aplicar, /tickets responde 503 honesto e o
-- restante do sistema não é afetado. Bucket privado de anexos incluído.
-- Rollback: DROP das tabelas/sequência/bucket abaixo.

BEGIN;

CREATE SEQUENCE IF NOT EXISTS support_ticket_numero_seq START WITH 1001;

CREATE TABLE IF NOT EXISTS support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero integer NOT NULL DEFAULT nextval('support_ticket_numero_seq') UNIQUE,
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  solicitante_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  responsavel_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  tipo text NOT NULL CHECK (tipo IN ('problema','duvida','acesso','melhoria')),
  categoria text NOT NULL CHECK (categoria IN ('frete','acesso','documento','pagamento','duvida','outro')),
  parte_sistema text NULL,
  assunto text NOT NULL,
  descricao text NOT NULL,
  urgencia text NOT NULL DEFAULT 'normal' CHECK (urgencia IN ('baixa','normal','alta')),
  severidade text NOT NULL DEFAULT 'S3' CHECK (severidade IN ('S1','S2','S3','S4')),
  status text NOT NULL DEFAULT 'novo'
    CHECK (status IN ('novo','em_atendimento','aguardando_cliente','aguardando_gestor','escalado','resolvido','fechado','reaberto')),
  contexto jsonb NULL,
  primeira_resposta_ate timestamptz NULL,
  resolucao_ate timestamptz NULL,
  primeira_resposta_em timestamptz NULL,
  pausado_em timestamptz NULL,
  pausa_acumulada_min integer NOT NULL DEFAULT 0,
  resolvido_em timestamptz NULL,
  resolucao text NULL,
  -- Elevação de permissão: autorização do gestor por e-mail (token hasheado)
  permissao_solicitada text NULL,
  gestor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  justificativa text NULL,
  autorizacao_status text NULL CHECK (autorizacao_status IN ('pendente','autorizada','recusada')),
  autorizacao_token_hash text NULL,
  autorizacao_expira_em timestamptz NULL,
  autorizacao_decidida_em timestamptz NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_tickets_empresa_idx ON support_tickets (empresa_id, status, severidade);
CREATE INDEX IF NOT EXISTS support_tickets_responsavel_idx ON support_tickets (responsavel_id, status);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  autor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  visibilidade text NOT NULL DEFAULT 'cliente' CHECK (visibilidade IN ('cliente','interna','sistema')),
  corpo text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_ticket_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  empresa_id uuid NOT NULL,
  autor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  nome text NOT NULL,
  mimetype text NOT NULL,
  tamanho integer NOT NULL CHECK (tamanho > 0 AND tamanho <= 10485760),
  storage_path text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  empresa_id uuid NOT NULL,
  tipo text NOT NULL,
  autor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  detalhe jsonb NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_sla_definitions (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  definicoes jsonb NOT NULL,
  atualizado_por uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_ticket_email_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  para text NOT NULL,
  assunto text NOT NULL,
  evento text NOT NULL,
  enviado boolean NOT NULL DEFAULT false,
  motivo text NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

INSERT INTO support_sla_definitions (id, definicoes) VALUES (1, '{
  "S1": {"primeira_resposta_min": 15, "resolucao_min": 240},
  "S2": {"primeira_resposta_min": 120, "resolucao_min": 1440},
  "S3": {"primeira_resposta_min": 480, "resolucao_min": 4320},
  "S4": {"primeira_resposta_min": 1440, "resolucao_min": 10080},
  "pausar_aguardando_cliente": true,
  "escalar_sem_responsavel_pct": 50,
  "horario_silencioso": {"inicio": 22, "fim": 6}
}'::jsonb) ON CONFLICT (id) DO NOTHING;

-- Bucket privado de anexos (10 MB; mimes da prévia aprovada).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('support-tickets', 'support-tickets', false, 10485760, ARRAY[
  'image/png','image/jpeg','image/webp','application/pdf',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain'
])
ON CONFLICT (id) DO NOTHING;

-- Perfil analista (template por empresa, padrão 072/106): sem poderes de
-- dono. Empresas novas criadas depois precisam do mesmo seed (a RPC de
-- baseline da 106 não foi recriada aqui para não conflitar com 105/106).
INSERT INTO public.permission_templates (empresa_id, stable_key, display_name, descricao)
SELECT e.id, 'analista_suporte', 'Analista de Suporte e Operação',
       'Fila de tickets de todas as empresas e modo suporte auditado. Sem exclusão, cobrança, segredos ou regra de SLA.'
FROM public.empresas e
ON CONFLICT (empresa_id, stable_key) DO NOTHING;

INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, v.permission_key, true
FROM public.permission_templates t
JOIN (VALUES
  ('analista_suporte', 'tickets.view_all'),
  ('analista_suporte', 'tickets.assign'),
  ('analista_suporte', 'tickets.pause_sla'),
  ('analista_suporte', 'support.impersonate_audited'),
  ('analista_suporte', 'company.settings.view'),
  ('analista_suporte', 'users.view'),
  ('analista_suporte', 'freight.view'),
  ('analista_suporte', 'documents.view'),
  ('analista_suporte', 'drivers.view'),
  ('analista_suporte', 'reports.operational.view'),
  ('analista_suporte', 'audit.view')
) AS v(stable_key, permission_key) ON v.stable_key = t.stable_key
ON CONFLICT (template_id, permission_key) DO NOTHING;

ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_sla_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_email_log ENABLE ROW LEVEL SECURITY;

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT count(*) FROM support_sla_definitions; -- esperado: 1
--   SELECT id, public FROM storage.buckets WHERE id='support-tickets'; -- privado
