-- 108_torre_alertas.sql
-- Lote 6 / Torre lote 3 (2026-12-14): motor de alertas com ciência e
-- escalonamento S1–S4. Número conferido livre após 105/106 e a 107
-- (conversão de tipo, Lote 5): aplicar na ordem 105 → 106 → 107 → 108.
-- ADITIVA e idempotente. Sem aplicar, a Torre de leitura segue funcionando;
-- ciência/regras respondem 503 honesto. Rollback: DROP das tabelas/colunas.

BEGIN;

CREATE TABLE IF NOT EXISTS torre_alert_rules (
  regra text PRIMARY KEY,
  severidade text NOT NULL CHECK (severidade IN ('S1','S2','S3','S4')),
  ativo boolean NOT NULL DEFAULT true,
  ciencia_min integer NOT NULL DEFAULT 1440 CHECK (ciencia_min >= 0),
  resolucao_min integer NOT NULL DEFAULT 4320 CHECK (resolucao_min >= 0),
  adiar_max_min integer NOT NULL DEFAULT 1440 CHECK (adiar_max_min >= 0),
  canais jsonb NOT NULL DEFAULT '["sino"]'::jsonb,
  versao integer NOT NULL DEFAULT 1,
  atualizado_por uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS torre_alert_rule_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  regra text NOT NULL,
  antes jsonb NULL,
  depois jsonb NULL,
  autor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS torre_alert_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  alert_key text NOT NULL,
  regra text NOT NULL,
  severidade text NOT NULL CHECK (severidade IN ('S1','S2','S3','S4')),
  entidade_tipo text NOT NULL DEFAULT 'frete',
  entidade_id text NULL,
  titulo text NOT NULL,
  estado text NOT NULL DEFAULT 'novo'
    CHECK (estado IN ('novo','notificado','ciente','em_tratamento','aguardando_terceiro','adiado','escalado','resolvido','cancelado_auditado')),
  responsavel_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ack_by uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  ack_at timestamptz NULL,
  escalation_level integer NOT NULL DEFAULT 0,
  next_escalation_at timestamptz NULL,
  last_notified_at timestamptz NULL,
  adiado_ate timestamptz NULL,
  adiado_motivo text NULL,
  resolved_at timestamptz NULL,
  UNIQUE (empresa_id, alert_key)
);
CREATE INDEX IF NOT EXISTS torre_alert_states_abertos_idx
  ON torre_alert_states (empresa_id, severidade, next_escalation_at)
  WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS torre_alert_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_state_id uuid NOT NULL REFERENCES torre_alert_states(id) ON DELETE CASCADE,
  empresa_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('criado','notificado','acknowledged','assumido','adiado','escalated','resolved','reaberto')),
  autor_id uuid NULL REFERENCES usuarios(id) ON DELETE SET NULL,
  detalhe jsonb NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

-- Notificações ganham severidade/ciência (aditivo, nulo p/ legado).
-- "Marcar todas como lidas" NÃO dá ciência: ack_at só pela ação de ciência.
ALTER TABLE notificacoes ADD COLUMN IF NOT EXISTS severity text NULL;
ALTER TABLE notificacoes ADD COLUMN IF NOT EXISTS alert_key text NULL;
ALTER TABLE notificacoes ADD COLUMN IF NOT EXISTS requires_ack boolean NOT NULL DEFAULT false;
ALTER TABLE notificacoes ADD COLUMN IF NOT EXISTS ack_at timestamptz NULL;

-- Regras padrão (mesmos valores do fallback em torreAlertService).
INSERT INTO torre_alert_rules (regra, severidade, ciencia_min, resolucao_min, adiar_max_min, canais) VALUES
  ('ocorrencia_critica','S1',15,120,0,'["painel","push","email"]'),
  ('ocorrencia_atraso','S1',15,120,0,'["painel","push","email"]'),
  ('localizacao_atencao','S2',120,1440,240,'["painel","push"]'),
  ('comprovante_recusado','S2',120,1440,240,'["painel","push"]'),
  ('ocorrencia_aberta','S3',1440,4320,1440,'["sino"]'),
  ('sem_comprovante','S3',1440,10080,1440,'["sino"]'),
  ('comprovacao_pendente','S3',1440,4320,1440,'["sino"]'),
  ('dados_incompletos','S3',1440,4320,1440,'["sino"]'),
  ('status_desconhecido','S3',1440,4320,1440,'["sino"]'),
  ('localizacao_sem_confianca','S3',1440,4320,1440,'["sino"]')
ON CONFLICT (regra) DO NOTHING;

-- RLS: acesso só pelo backend (service role); sem policy pública.
ALTER TABLE torre_alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE torre_alert_rule_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE torre_alert_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE torre_alert_events ENABLE ROW LEVEL SECURITY;

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT regra, severidade FROM torre_alert_rules ORDER BY severidade, regra;
--   -- esperado: 10 regras padrão.
