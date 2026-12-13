-- 100: motoristas.cpf opcional (DROP NOT NULL).
--
-- Diagnóstico (2026-12-12, produção): POST /auth/register por convite sem CPF
-- retornava 500. O painel cadastra motorista com CPF em branco (campo
-- opcional) e o backend grava NULL de propósito ("cpf vazio → null para não
-- colidir no UNIQUE"), mas a coluna nasceu NOT NULL no schema inicial e nunca
-- foi relaxada. O UNIQUE permanece: CPF informado continua único; vários
-- motoristas sem CPF coexistem (NULL não colide no Postgres).
-- Idempotente: DROP NOT NULL em coluna já nullable é no-op.

ALTER TABLE public.motoristas
  ALTER COLUMN cpf DROP NOT NULL;
