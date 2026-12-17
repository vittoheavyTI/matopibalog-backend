-- 119: Usuarios — coluna celular do Meu perfil
-- A tela Meu perfil sempre teve Telefone e Celular distintos, mas
-- `usuarios` so tinha `telefone`: o PATCH /auth/me falhava inteiro
-- (PostgREST, coluna inexistente) e nada do perfil salvava.
-- Aditiva/idempotente. Backfill: celular recebe telefone quando este ja
-- e um movel BR valido (11 digitos com 9, com ou sem 55).
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS celular text NULL;
UPDATE public.usuarios
   SET celular = telefone
 WHERE celular IS NULL
   AND telefone IS NOT NULL
   AND regexp_replace(telefone, '\D', '', 'g') ~ '^(55)?[1-9][0-9]9[0-9]{8}$';
-- Validacao somente leitura (pos-checagem no runbook):
-- select column_name from information_schema.columns
--  where table_schema='public' and table_name='usuarios' and column_name='celular';
