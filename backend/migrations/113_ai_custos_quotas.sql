-- 113: Controle real de custos e quotas da IA + painel super-admin.
-- Reserva atomica ANTES de cada chamada/sessao (lock transacional por mes e
-- por empresa): duas chamadas simultaneas nao ultrapassam o teto mensal.
-- Ledger persistente por empresa/usuario/superficie; quotas de chat/dia,
-- sessoes de voz/dia e minutos de voz/mes contam do ledger (nao da memoria).
-- Configuracao editavel pelo super-admin (ai_controle) e fonte da verdade
-- quando a linha existe; padrao FECHADO (desligada, teto 0), sem provedor.
-- Aditiva e idempotente. Aplicar no SQL Editor do Supabase (projeto Matopiba).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.ai_controle (
  id INT PRIMARY KEY CHECK (id = 1),
  habilitada BOOLEAN NOT NULL DEFAULT false,
  teto_mensal_usd NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (teto_mensal_usd >= 0),
  voz_habilitada BOOLEAN NOT NULL DEFAULT false,
  voz_ws_url TEXT NULL,
  empresas_piloto JSONB NOT NULL DEFAULT '[]'::jsonb,
  chat_mensagens_dia INT NOT NULL DEFAULT 200 CHECK (chat_mensagens_dia >= 0),
  voz_minutos_mes INT NOT NULL DEFAULT 120 CHECK (voz_minutos_mes >= 0),
  voz_sessoes_dia INT NOT NULL DEFAULT 30 CHECK (voz_sessoes_dia >= 0),
  voz_duracao_max_minutos INT NOT NULL DEFAULT 10 CHECK (voz_duracao_max_minutos >= 0),
  preco_entrada_usd_1m NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (preco_entrada_usd_1m >= 0),
  preco_saida_usd_1m NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (preco_saida_usd_1m >= 0),
  preco_voz_usd_minuto NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK (preco_voz_usd_minuto >= 0),
  max_tokens_saida INT NOT NULL DEFAULT 1000 CHECK (max_tokens_saida > 0),
  atualizado_por UUID NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.ai_controle (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ai_controle_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NULL,
  antes JSONB NULL,
  depois JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_usage_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE SET NULL,
  usuario_id UUID NULL,
  superficie TEXT NOT NULL CHECK (superficie IN ('chat', 'voz')),
  tipo TEXT NOT NULL CHECK (tipo IN ('chat_mensagem', 'chat_chamada', 'voz_sessao')),
  status TEXT NOT NULL DEFAULT 'reservada' CHECK (status IN ('reservada', 'consumida', 'liberada')),
  conta_quota BOOLEAN NOT NULL DEFAULT false,
  custo_estimado_usd NUMERIC(14,6) NOT NULL DEFAULT 0 CHECK (custo_estimado_usd >= 0),
  custo_final_usd NUMERIC(14,6) NULL CHECK (custo_final_usd IS NULL OR custo_final_usd >= 0),
  tokens_entrada INT NULL,
  tokens_saida INT NULL,
  modelo TEXT NULL,
  voz_minutos_reservados NUMERIC(10,2) NOT NULL DEFAULT 0,
  voz_minutos_reais NUMERIC(10,2) NULL,
  correlation_id TEXT NULL,
  detalhe TEXT NULL,
  criada_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  expira_em TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '15 minutes'),
  finalizada_em TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_criada ON public.ai_usage_reservations (criada_em DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_empresa ON public.ai_usage_reservations (empresa_id, criada_em DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_status ON public.ai_usage_reservations (status, expira_em);

ALTER TABLE public.ai_controle ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_controle_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_controle_super_admin ON public.ai_controle;
CREATE POLICY ai_controle_super_admin ON public.ai_controle
  FOR SELECT TO authenticated USING (rls_is_super_admin());
DROP POLICY IF EXISTS ai_controle_auditoria_super_admin ON public.ai_controle_auditoria;
CREATE POLICY ai_controle_auditoria_super_admin ON public.ai_controle_auditoria
  FOR SELECT TO authenticated USING (rls_is_super_admin());
DROP POLICY IF EXISTS ai_usage_super_admin ON public.ai_usage_reservations;
CREATE POLICY ai_usage_super_admin ON public.ai_usage_reservations
  FOR SELECT TO authenticated USING (rls_is_super_admin());

-- Reserva atomica: serializa por mes (teto global) e por empresa (quotas).
-- Custo comprometido = consumido + reservado ainda valido (nao expirado).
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
     AND (status = 'consumida' OR (status = 'reservada' AND expira_em > v_agora));

  IF v_comprometido + greatest(coalesce(p_custo_estimado_usd, 0), 0) > coalesce(p_teto_global_usd, 0) THEN
    RETURN jsonb_build_object('ok', false, 'codigo', 'teto_mensal_atingido',
      'comprometido_usd', v_comprometido, 'teto_usd', coalesce(p_teto_global_usd, 0));
  END IF;

  IF p_tipo = 'chat_mensagem' THEN
    SELECT count(*) INTO v_chat_hoje FROM public.ai_usage_reservations
     WHERE tipo = 'chat_mensagem' AND conta_quota
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND (criada_em AT TIME ZONE 'America/Sao_Paulo')::date = v_dia
       AND (status = 'consumida' OR (status = 'reservada' AND expira_em > v_agora));
    IF v_chat_hoje >= coalesce(p_quota_chat_dia, 0) THEN
      RETURN jsonb_build_object('ok', false, 'codigo', 'quota_chat_atingida', 'usadas_hoje', v_chat_hoje);
    END IF;
  END IF;

  IF p_tipo = 'voz_sessao' THEN
    SELECT count(*) INTO v_voz_sessoes_hoje FROM public.ai_usage_reservations
     WHERE tipo = 'voz_sessao'
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND (criada_em AT TIME ZONE 'America/Sao_Paulo')::date = v_dia
       AND (status = 'consumida' OR (status = 'reservada' AND expira_em > v_agora));
    IF v_voz_sessoes_hoje >= coalesce(p_quota_voz_sessoes_dia, 0) THEN
      RETURN jsonb_build_object('ok', false, 'codigo', 'quota_sessoes_atingida', 'usadas_hoje', v_voz_sessoes_hoje);
    END IF;
    SELECT coalesce(sum(CASE WHEN status = 'consumida' THEN coalesce(voz_minutos_reais, voz_minutos_reservados)
                             ELSE voz_minutos_reservados END), 0)
      INTO v_voz_minutos_mes FROM public.ai_usage_reservations
     WHERE tipo = 'voz_sessao'
       AND empresa_id IS NOT DISTINCT FROM p_empresa_id
       AND to_char(criada_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = v_mes
       AND (status = 'consumida' OR (status = 'reservada' AND expira_em > v_agora));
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

-- Finalizacao idempotente: so a primeira transicao vale; repetir devolve o
-- estado ja gravado sem cobrar de novo. custo_final maior que a reserva e
-- aceito no ledger (verdade do provedor) e passa a contar no teto seguinte.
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
  IF v_row.status <> 'reservada' THEN
    RETURN jsonb_build_object('ok', true, 'ja_finalizada', true, 'status', v_row.status,
      'empresa_id', v_row.empresa_id, 'custo_final_usd', v_row.custo_final_usd,
      'criada_em', v_row.criada_em, 'finalizada_em', v_row.finalizada_em);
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

REVOKE ALL ON FUNCTION public.ai_reservar_uso(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC, INT, INT, INT, NUMERIC, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_finalizar_uso(UUID, TEXT, NUMERIC, INT, INT, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
