-- 144: Message-ID raiz do fio de e-mail por frete/chamada.
-- Aditiva/idempotente. Código tolerante: sem ela, a raiz é determinística
-- (<frete-<id>@matopibalog.com.br>) e o fio funciona igual.
ALTER TABLE public.fretes ADD COLUMN IF NOT EXISTS email_thread_message_id TEXT NULL;
ALTER TABLE public.freight_calls ADD COLUMN IF NOT EXISTS email_thread_message_id TEXT NULL;
