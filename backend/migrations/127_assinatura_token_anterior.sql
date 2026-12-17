-- Migration 127: link anterior da central de assinaturas.
-- Ao chamar a próxima parte (ex.: testemunha) o token rotaciona para o
-- convite por e-mail; sem preservar o anterior, o link já compartilhado
-- na central virava "link inválido". Idempotente; aplicar uma única vez.
ALTER TABLE public.assinatura_signatarios
  ADD COLUMN IF NOT EXISTS token_hash_anterior text;
CREATE UNIQUE INDEX IF NOT EXISTS idx_assinatura_signatarios_token_anterior
  ON public.assinatura_signatarios (token_hash_anterior)
  WHERE token_hash_anterior IS NOT NULL;
