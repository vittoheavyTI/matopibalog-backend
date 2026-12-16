-- 115: Reserva financeira incerta da IA nunca some por expiracao.
-- Principio: expiracao e sinal de abandono, nao prova de ausencia de
-- cobranca. Reserva reservada (expirada ou nao) e incerta continuam
-- comprometendo teto mensal e quotas pela estimativa ate finalizacao
-- comprovada ou reconciliacao auditada pelo super-admin.
-- Aditiva e idempotente. Aplicar no SQL Editor do Supabase (projeto
-- Matopiba), uma unica vez, apos pre-checagem dos objetos da 113 e da
-- ausencia dos objetos desta migration. Nao reaplicar a 113.
-- Aplicacao manual nao registra no historico padrao supabase_migrations;
-- a rastreabilidade fica em docs/MIGRATIONS_APLICADAS.md.

ALTER TABLE public.ai_usage_reservations
  ADD COLUMN IF NOT EXISTS incerta_em TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS incerta_motivo TEXT NULL,
  ADD COLUMN IF NOT EXISTS reconciliada_em TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS reconciliada_por UUID NULL,
  ADD COLUMN IF NOT EXISTS reconciliacao_motivo TEXT NULL;

-- Troca o CHECK de status para incluir 'incerta' (idempotente).
ALTER TABLE public.ai_usage_reservations
  DROP CONSTRAINT IF EXISTS ai_usage_reservations_status_check;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ai_usage_reservations_status_check_115'
       AND conrelid = 'public.ai_usage_reservations'::regclass
  ) THEN
    ALTER TABLE public.ai_usage_reservations
      ADD CONSTRAINT ai_usage_reservations_status_check_115
      CHECK (status IN ('reservada', 'incerta', 'consumida', 'liberada'));
  END IF;
END $$;

ALTER TABLE public.ai_usage_reservations
  ADD COLUMN IF NOT EXISTS componentes_estimados JSONB NULL,
  ADD COLUMN IF NOT EXISTS componentes_finais JSONB NULL;

ALTER TABLE public.ai_controle
  ADD COLUMN IF NOT EXISTS teto_mensal_empresa_usd NUMERIC(12,4) NOT NULL DEFAULT 0
    CHECK (teto_mensal_empresa_usd >= 0),
  ADD COLUMN IF NOT EXISTS preco_voz_modelo_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0
    CHECK (preco_voz_modelo_usd_minuto >= 0),
  ADD COLUMN IF NOT EXISTS preco_voz_stt_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0
    CHECK (preco_voz_stt_usd_minuto >= 0),
  ADD COLUMN IF NOT EXISTS preco_voz_tts_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0
    CHECK (preco_voz_tts_usd_minuto >= 0),
  ADD COLUMN IF NOT EXISTS preco_voz_telefonia_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0
    CHECK (preco_voz_telefonia_usd_minuto >= 0),
  ADD COLUMN IF NOT EXISTS preco_voz_infraestrutura_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0
    CHECK (preco_voz_infraestrutura_usd_minuto >= 0),
  ADD COLUMN IF NOT EXISTS voz_custo_zero_confirmado BOOLEAN NOT NULL DEFAULT false;

-- Override do teto financeiro por empresa; NULL/ausente usa o padrao de
-- ai_controle.teto_mensal_empresa_usd. 0 no override = sem teto individual
-- para aquela empresa (decisao explicita do super-admin, auditada).
CREATE TABLE IF NOT EXISTS public.ai_empresa_controle (
  empresa_id UUID PRIMARY KEY REFERENCES public.empresas(id) ON DELETE CASCADE,
  teto_mensal_usd NUMERIC(12,4) NULL CHECK (teto_mensal_usd IS NULL OR teto_mensal_usd >= 0),
  atualizado_por UUID NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_empresa_controle ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_empresa_controle_super_admin ON public.ai_empresa_controle;
CREATE POLICY ai_empresa_controle_super_admin ON public.ai_empresa_controle
  FOR SELECT TO authenticated USING (rls_is_super_admin());

CREATE INDEX IF NOT EXISTS idx_ai_usage_incertas
  ON public.ai_usage_reservations (status, criada_em DESC)
  WHERE status IN ('reservada', 'incerta');

-- Reserva atomica: comprometido e quotas contam consumida + reservada
-- (expirada ou nao) + incerta. Expirada/incerta valem pela estimativa.
CREATE OR REPLACE FUNCTION public.ai_reservar_uso(
  p_empresa_id UUID,
  p_usuario_id UUID,
  p_superficie TEXT,
  p_tipo TEXT,
  p_custo_estimado_usd NUMERIC,
  p_teto_global_usd NUMERIC,
  p_quota_chat_dia INT,
  p_quota_voz_minutos_mes INT,
  p_quota_voz_sessoes_dia INT,
  p_voz_minutos_reservados NUMERIC,
  p_expira_minutos INT,
  p_correlation_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agora TIMESTAMPTZ := now();
  v_mes TEXT := to_char(v_agora AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM');
  v_dia DATE := (v_agora AT TIME ZONE 'America/Sao_Paulo')::date;
  v_comprometido NUMERIC;
  v_comprometido_empresa NUMERIC;
  v_teto_empresa NUMERIC;
  v_chat_hoje INT;
  v_voz_sessoes_hoje INT;
  v_voz_minutos_mes NUMERIC;
  v_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ai_budget:' || v_mes));
  PERFORM pg_advisory_xact_lock(hashtext('ai_empresa:' || coalesce(p_empresa_id::text, 'plataforma') || ':' || v_mes));

  SELECT coalesce(sum(CASE WHEN status = 'consumida' THEN coalesce(custo_final_usd, custo_estimado_usd)
                           ELSE custo_estimado_usd END), 0)
    INTO v_comprometido
    FROM public.ai_usage_reservations
   WHERE to_char(criada_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = v_mes
     AND status IN ('consumida', 'reservada', 'incerta');

  IF v_comprometido + greatest(coalesce(p_custo_estimado_usd, 0), 0) > coalesce(p_teto_global_usd, 0) THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'teto_mensal_atingido',
      'comprometido_usd', v_comprometido, 'teto_usd', coalesce(p_teto_global_usd, 0));
  END IF;

  -- Teto financeiro individual da empresa (override > padrao; 0 = sem
  -- teto individual). Conta o mesmo comprometido incerto do teto global.
  IF p_empresa_id IS NOT NULL THEN
    SELECT coalesce(
      (SELECT teto_mensal_usd FROM public.ai_empresa_controle WHERE empresa_id = p_empresa_id),
      (SELECT teto_mensal_empresa_usd FROM public.ai_controle WHERE id = 1),
      0)
      INTO v_teto_empresa;
    IF coalesce(v_teto_empresa, 0) > 0 THEN
      SELECT coalesce(sum(CASE WHEN status = 'consumida' THEN coalesce(custo_final_usd, custo_estimado_usd)
                               ELSE custo_estimado_usd END), 0)
        INTO v_comprometido_empresa
        FROM public.ai_usage_reservations
       WHERE empresa_id = p_empresa_id
         AND to_char(criada_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = v_mes
         AND status IN ('consumida', 'reservada', 'incerta');
      IF v_comprometido_empresa + greatest(coalesce(p_custo_estimado_usd, 0), 0) > v_teto_empresa THEN
        RETURN jsonb_build_object('ok', false, 'codigo', 'teto_empresa_atingido',
          'comprometido_empresa_usd', v_comprometido_empresa, 'teto_empresa_usd', v_teto_empresa);
      END IF;
    END IF;
  END IF;

  IF p_tipo = 'chat_mensagem' THEN
    SELECT count(*) INTO v_chat_hoje FROM public.ai_usage_reservations
     WHERE tipo = 'chat_mensagem' AND conta_quota
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND (criada_em AT TIME ZONE 'America/Sao_Paulo')::date = v_dia
       AND status IN ('consumida', 'reservada', 'incerta');
    IF v_chat_hoje >= coalesce(p_quota_chat_dia, 0) THEN
      RETURN jsonb_build_object('ok', false, 'codigo', 'quota_chat_atingida', 'usadas_hoje', v_chat_hoje);
    END IF;
  END IF;

  IF p_tipo = 'voz_sessao' THEN
    SELECT count(*) INTO v_voz_sessoes_hoje FROM public.ai_usage_reservations
     WHERE tipo = 'voz_sessao'
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND (criada_em AT TIME ZONE 'America/Sao_Paulo')::date = v_dia
       AND status IN ('consumida', 'reservada', 'incerta');
    IF v_voz_sessoes_hoje >= coalesce(p_quota_voz_sessoes_dia, 0) THEN
      RETURN jsonb_build_object('ok', false, 'codigo', 'quota_sessoes_atingida', 'usadas_hoje', v_voz_sessoes_hoje);
    END IF;
    SELECT coalesce(sum(CASE WHEN status = 'consumida' THEN coalesce(voz_minutos_reais, voz_minutos_reservados)
                             ELSE voz_minutos_reservados END), 0)
      INTO v_voz_minutos_mes FROM public.ai_usage_reservations
     WHERE tipo = 'voz_sessao'
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND to_char(criada_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = v_mes
       AND status IN ('consumida', 'reservada', 'incerta');
    IF v_voz_minutos_mes + greatest(coalesce(p_voz_minutos_reservados, 0), 0) > coalesce(p_quota_voz_minutos_mes, 0) THEN
      RETURN jsonb_build_object('ok', false, 'codigo', 'quota_voz_minutos_atingida',
        'minutos_mes', v_voz_minutos_mes);
    END IF;
  END IF;

  INSERT INTO public.ai_usage_reservations (
    empresa_id, usuario_id, superficie, tipo, conta_quota,
    custo_estimado_usd, voz_minutos_reservados, correlation_id, expira_em
  ) VALUES (
    p_empresa_id, p_usuario_id, p_superficie, p_tipo, p_tipo = 'chat_mensagem',
    greatest(coalesce(p_custo_estimado_usd, 0), 0),
    greatest(coalesce(p_voz_minutos_reservados, 0), 0),
    p_correlation_id,
    v_agora + make_interval(mins => greatest(coalesce(p_expira_minutos, 15), 1))
  ) RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'reserva_id', v_id,
    'comprometido_usd', v_comprometido + greatest(coalesce(p_custo_estimado_usd, 0), 0),
    'teto_usd', coalesce(p_teto_global_usd, 0));
END;
$$;

-- Finalizacao idempotente a partir de reservada OU incerta (retry tardio
-- com usage real vence a incerteza). Liberar incerta ou reservada expirada
-- por esta via e recusado: sem prova de ausencia de cobranca, so a
-- reconciliacao auditada libera.
CREATE OR REPLACE FUNCTION public.ai_finalizar_uso(
  p_reserva_id UUID,
  p_status TEXT,
  p_custo_final_usd NUMERIC,
  p_tokens_entrada INT,
  p_tokens_saida INT,
  p_modelo TEXT,
  p_voz_minutos_reais NUMERIC,
  p_detalhe TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.ai_usage_reservations%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.ai_usage_reservations WHERE id = p_reserva_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_nao_encontrada');
  END IF;
  IF v_row.status IN ('consumida', 'liberada') THEN
    RETURN jsonb_build_object('ok', true, 'ja_finalizada', true, 'status', v_row.status,
      'empresa_id', v_row.empresa_id, 'custo_final_usd', v_row.custo_final_usd,
      'criada_em', v_row.criada_em, 'finalizada_em', v_row.finalizada_em);
  END IF;
  IF p_status = 'liberada' AND (v_row.status = 'incerta' OR v_row.expira_em <= now()) THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_incerta_requer_reconciliacao',
      'status', v_row.status);
  END IF;
  UPDATE public.ai_usage_reservations SET
    status = CASE WHEN p_status = 'liberada' THEN 'liberada' ELSE 'consumida' END,
    custo_final_usd = CASE WHEN p_status = 'liberada' THEN 0
                           ELSE greatest(coalesce(p_custo_final_usd, custo_estimado_usd), 0) END,
    tokens_entrada = p_tokens_entrada,
    tokens_saida = p_tokens_saida,
    modelo = nullif(left(coalesce(p_modelo, ''), 120), ''),
    voz_minutos_reais = p_voz_minutos_reais,
    detalhe = nullif(left(coalesce(p_detalhe, ''), 200), ''),
    finalizada_em = now()
  WHERE id = p_reserva_id
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'ja_finalizada', false, 'status', v_row.status,
    'empresa_id', v_row.empresa_id, 'custo_final_usd', v_row.custo_final_usd,
    'criada_em', v_row.criada_em, 'finalizada_em', v_row.finalizada_em);
END;
$$;

-- Marca reservada -> incerta quando a finalizacao falha apos a chamada ao
-- provedor ou o erro e ambiguo (timeout/rede apos envio). Idempotente.
CREATE OR REPLACE FUNCTION public.ai_marcar_reserva_incerta(
  p_reserva_id UUID,
  p_motivo TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.ai_usage_reservations%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.ai_usage_reservations WHERE id = p_reserva_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_nao_encontrada');
  END IF;
  IF v_row.status = 'incerta' THEN
    RETURN jsonb_build_object('ok', true, 'ja_incerta', true, 'status', v_row.status);
  END IF;
  IF v_row.status <> 'reservada' THEN
    RETURN jsonb_build_object('ok', true, 'ja_finalizada', true, 'status', v_row.status);
  END IF;
  UPDATE public.ai_usage_reservations SET
    status = 'incerta',
    incerta_em = now(),
    incerta_motivo = nullif(left(coalesce(p_motivo, ''), 200), '')
  WHERE id = p_reserva_id
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'ja_incerta', false, 'status', v_row.status,
    'empresa_id', v_row.empresa_id, 'custo_estimado_usd', v_row.custo_estimado_usd);
END;
$$;

-- Reconciliacao auditada (super-admin via backend): resolve incerta ou
-- reservada expirada para consumida (custo real ou estimativa) ou liberada
-- (sem cobranca comprovada), gravando quem/quando/porque e auditoria.
CREATE OR REPLACE FUNCTION public.ai_reconciliar_reserva(
  p_reserva_id UUID,
  p_acao TEXT,
  p_custo_final_usd NUMERIC,
  p_motivo TEXT,
  p_usuario_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.ai_usage_reservations%ROWTYPE;
  v_antes JSONB;
BEGIN
  IF p_acao NOT IN ('consumida', 'liberada') THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'acao_invalida');
  END IF;
  IF length(trim(coalesce(p_motivo, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'motivo_obrigatorio');
  END IF;
  SELECT * INTO v_row FROM public.ai_usage_reservations WHERE id = p_reserva_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_nao_encontrada');
  END IF;
  IF v_row.status IN ('consumida', 'liberada') THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_ja_finalizada', 'status', v_row.status);
  END IF;
  IF v_row.status = 'reservada' AND v_row.expira_em > now() THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'reserva_ainda_ativa', 'status', v_row.status);
  END IF;
  v_antes := to_jsonb(v_row);
  UPDATE public.ai_usage_reservations SET
    status = p_acao,
    custo_final_usd = CASE WHEN p_acao = 'liberada' THEN 0
                           ELSE greatest(coalesce(p_custo_final_usd, custo_estimado_usd), 0) END,
    reconciliada_em = now(),
    reconciliada_por = p_usuario_id,
    reconciliacao_motivo = left(trim(p_motivo), 500),
    detalhe = 'reconciliada_super_admin',
    finalizada_em = now()
  WHERE id = p_reserva_id
  RETURNING * INTO v_row;
  INSERT INTO public.ai_controle_auditoria (usuario_id, antes, depois)
  VALUES (p_usuario_id,
          jsonb_build_object('reconciliacao_reserva', v_antes),
          jsonb_build_object('reconciliacao_reserva', to_jsonb(v_row)));
  RETURN jsonb_build_object('ok', true, 'status', v_row.status,
    'empresa_id', v_row.empresa_id, 'custo_final_usd', v_row.custo_final_usd,
    'reconciliada_em', v_row.reconciliada_em);
END;
$$;

REVOKE ALL ON FUNCTION public.ai_reservar_uso(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC, INT, INT, INT, NUMERIC, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_finalizar_uso(UUID, TEXT, NUMERIC, INT, INT, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_marcar_reserva_incerta(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_reconciliar_reserva(UUID, TEXT, NUMERIC, TEXT, UUID) FROM PUBLIC, anon, authenticated;
