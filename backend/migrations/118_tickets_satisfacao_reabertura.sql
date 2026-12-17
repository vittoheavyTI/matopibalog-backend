-- 118: Tickets — histórico de encerramento, reabertura com prazo,
-- satisfação do usuário, validação do super-admin e ranking de analistas.
-- ADITIVA e idempotente. Sem aplicar, feedback/ranking respondem 503
-- honesto e o restante dos tickets segue funcionando.
-- Config de prazos/destino vive em support_sla_definitions.definicoes
-- (jsonb): reabertura_prazo_dias, avaliacao_prazo_dias, reabertura_destino.
-- Rollback: DROP da tabela de feedback e das colunas novas (histórico de
-- mensagens/eventos/anexos nunca é tocado).

BEGIN;

ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS ultima_resolucao_em timestamptz NULL,
  ADD COLUMN IF NOT EXISTS fechado_em timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reaberto_em timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reaberturas_qtd integer NOT NULL DEFAULT 0;

-- Backfill honesto: quem já está resolvido mantém a data conhecida.
UPDATE public.support_tickets
SET ultima_resolucao_em = resolvido_em
WHERE ultima_resolucao_em IS NULL AND resolvido_em IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.support_ticket_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  empresa_id uuid NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  solicitante_id uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  analista_id uuid NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  -- Ciclo de resolução avaliado: reabrir e resolver de novo gera nova
  -- avaliação sem apagar a anterior.
  resolucao_em timestamptz NOT NULL,
  nota_analista integer NOT NULL CHECK (nota_analista BETWEEN 1 AND 5),
  nota_sistema integer NOT NULL CHECK (nota_sistema BETWEEN 1 AND 5),
  resolveu boolean NOT NULL,
  comentario text NULL CHECK (comentario IS NULL OR char_length(comentario) <= 1000),
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'aprovado', 'oculto', 'invalido')),
  validado_por uuid NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  validado_em timestamptz NULL,
  motivo_validacao text NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ticket_id, resolucao_em)
);
CREATE INDEX IF NOT EXISTS support_ticket_feedback_status_idx
  ON public.support_ticket_feedback (status, criado_em DESC);
CREATE INDEX IF NOT EXISTS support_ticket_feedback_analista_idx
  ON public.support_ticket_feedback (analista_id, status);
CREATE INDEX IF NOT EXISTS support_ticket_feedback_empresa_idx
  ON public.support_ticket_feedback (empresa_id, criado_em DESC);

ALTER TABLE public.support_ticket_feedback ENABLE ROW LEVEL SECURITY;
-- Sem policies públicas: acesso só pelo backend (service role), com
-- escopo/permissão conferidos na rota, como nas demais tabelas de ticket.

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT to_regclass('public.support_ticket_feedback') IS NOT NULL;
--   SELECT count(*) FROM public.support_ticket_feedback; -- nasce 0
