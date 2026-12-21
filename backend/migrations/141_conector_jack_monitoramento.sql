-- 141: Conector de monitoramento do Jack (2026-12-21, pedido do Jordão).
-- Tabela de auditoria das atuações do Jack em chamados/incidentes
-- (monitorar, assumir, nota interna, relatório de correção de algo
-- quebrado). Aditiva/idempotente. Sem aplicar, POST /monitoramento-jack/acoes
-- responde 503 nomeando esta migration; leitura segue nas tabelas atuais.
-- Aplicar uma única vez via SQL Editor, com pré/pós-checagem; registrar
-- em docs/MIGRATIONS_APLICADAS.md. Nunca reaplicar às cegas.

BEGIN;

CREATE TABLE IF NOT EXISTS public.jack_monitor_acoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL CHECK (tipo IN ('observacao','assumir_chamado','nota_interna','relatorio_correcao')),
  descricao text NOT NULL CHECK (char_length(descricao) BETWEEN 10 AND 4000),
  referencia text NULL,
  ticket_id uuid NULL REFERENCES public.support_tickets(id) ON DELETE SET NULL,
  empresa_id uuid NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  autor_id uuid NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  via text NOT NULL CHECK (via IN ('token','analista','super_admin')),
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS jack_monitor_acoes_criado_idx
  ON public.jack_monitor_acoes (criado_em DESC);
CREATE INDEX IF NOT EXISTS jack_monitor_acoes_ticket_idx
  ON public.jack_monitor_acoes (ticket_id, criado_em DESC);

-- Só o backend (service_role) lê/escreve. Cliente/analista nunca acessa
-- direto: a leitura é pela API do conector, com autenticação própria.
ALTER TABLE public.jack_monitor_acoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.jack_monitor_acoes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.jack_monitor_acoes TO service_role;

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT count(*) FROM public.jack_monitor_acoes;
--   SELECT relrowsecurity FROM pg_class WHERE relname = 'jack_monitor_acoes'; -- esperado: true
