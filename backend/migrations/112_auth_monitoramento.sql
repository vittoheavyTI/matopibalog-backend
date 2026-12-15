-- 112: Monitoramento de autenticação (Saúde da Operação, super-admin).
-- Cadastro aguardando confirmação de e-mail, login barrado/falho e pedidos
-- de reenvio/recuperação viram evento para contato imediato e liberação.
-- Privacidade: sem senha/token/código; e-mail só mascarado + hash (contato
-- vem de public.usuarios na leitura, exclusiva do super-admin).
-- Aditiva e idempotente. Aplicar no SQL Editor do Supabase (projeto Matopiba).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.auth_monitor_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo TEXT NOT NULL CHECK (tipo IN (
    'cadastro_pendente_confirmacao',
    'login_email_nao_confirmado',
    'login_falha',
    'login_conta_inativa',
    'login_perfil_incompleto',
    'login_motorista_painel',
    'reenvio_confirmacao',
    'esqueceu_senha',
    'codigo_empresa_falha',
    'confirmacao_liberada_manual'
  )),
  severidade TEXT NOT NULL DEFAULT 'baixa' CHECK (severidade IN ('alta', 'media', 'baixa')),
  email_hash TEXT NULL,
  email_mascarado TEXT NULL,
  usuario_id UUID NULL,
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  client_type TEXT NULL,
  detalhe TEXT NULL,
  ip_hash TEXT NULL,
  user_agent TEXT NULL,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'contatado', 'resolvido')),
  resolved_at TIMESTAMPTZ NULL,
  resolved_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_monitor_created
  ON public.auth_monitor_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_monitor_status_tipo
  ON public.auth_monitor_events (status, tipo, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_monitor_email_hash
  ON public.auth_monitor_events (email_hash, tipo, created_at DESC);

ALTER TABLE public.auth_monitor_events ENABLE ROW LEVEL SECURITY;

-- Leitura direta fora da API: SOMENTE super-admin. Cliente/gestor nunca vê
-- evento de autenticação de outra conta. Escrita é da API (service role).
DROP POLICY IF EXISTS auth_monitor_super_admin ON public.auth_monitor_events;
CREATE POLICY auth_monitor_super_admin ON public.auth_monitor_events
  FOR SELECT TO authenticated
  USING (rls_is_super_admin());

-- Retenção sugerida: apagar eventos resolvidos com mais de 90 dias
-- (rotina manual/cron futuro; não automatizado nesta migration para não
-- apagar histórico sem decisão registrada).
