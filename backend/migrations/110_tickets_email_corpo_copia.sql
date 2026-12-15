-- 110 — Corpo e cópias dos e-mails registrados no chamado (auditoria).
-- ADITIVA e idempotente. Sem aplicar, o registro de e-mail falha em
-- silêncio (best-effort) e o restante dos tickets não é afetado.
BEGIN;
ALTER TABLE support_ticket_email_log ADD COLUMN IF NOT EXISTS corpo text NULL;
ALTER TABLE support_ticket_email_log ADD COLUMN IF NOT EXISTS copia text NULL;
COMMIT;
