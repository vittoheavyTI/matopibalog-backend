-- Migration 111: modalidades de frete por_km e por_tonelada (frente app
-- Matopiba, decisão Jordão 2026-12-15). Aditiva e idempotente.
-- Rodar no Supabase SQL Editor ANTES do deploy do código desta frente
-- (sem ela, criar frete nas modalidades novas falha na constraint e a
-- correção financeira audita snapshot sem os campos novos).
--
-- Modelo:
--   * modalidade_calculo: 'valor_fixo' | 'por_km' | 'por_tonelada' |
--     'tonelada_km' (legado mantido compatível).
--   * valor_km: R$ por km rodado (modalidade por_km).
--   * valor_tonelada: R$ por tonelada (modalidade por_tonelada; toneladas
--     já existe da migration 019).
--   * valor_frete continua sendo o valor final derivado pelo backend
--     (cálculo canônico em backend/utils/calculoFrete.js).
--   * RPC corrigir_frete_financeiro_legacy passa a aceitar valor_km /
--     valor_tonelada no patch e nos snapshots, com os mesmos limites de
--     sanidade do backend (valor_km <= 100, valor_tonelada <= 1000).
--     A comparação do snapshot esperado vira contenção (o snapshot gravado
--     contém o esperado): código antigo, que não conhece os campos novos,
--     continua corrigindo sem falso conflito de concorrência.

ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS valor_km NUMERIC(12,4);

ALTER TABLE public.fretes
  ADD COLUMN IF NOT EXISTS valor_tonelada NUMERIC(12,4);

DO $$
BEGIN
  -- Constraint de modalidade: recria com o domínio novo (idempotente).
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fretes_modalidade_calculo_check'
  ) THEN
    ALTER TABLE public.fretes DROP CONSTRAINT fretes_modalidade_calculo_check;
  END IF;
  ALTER TABLE public.fretes
    ADD CONSTRAINT fretes_modalidade_calculo_check
    CHECK (modalidade_calculo IN ('valor_fixo', 'por_km', 'por_tonelada', 'tonelada_km'));

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fretes_valor_km_positivo_check'
  ) THEN
    ALTER TABLE public.fretes
      ADD CONSTRAINT fretes_valor_km_positivo_check
      CHECK (valor_km IS NULL OR valor_km > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fretes_valor_tonelada_positivo_check'
  ) THEN
    ALTER TABLE public.fretes
      ADD CONSTRAINT fretes_valor_tonelada_positivo_check
      CHECK (valor_tonelada IS NULL OR valor_tonelada > 0);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.corrigir_frete_financeiro_legacy(
  p_frete_id uuid,
  p_empresa_id uuid,
  p_actor_user_id uuid,
  p_actor_auth_uid text,
  p_reason text,
  p_source text,
  p_request_id text,
  p_correction_type text,
  p_expected_before_snapshot jsonb,
  p_patch jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_frete public.fretes%ROWTYPE;
  v_after public.fretes%ROWTYPE;
  v_audit public.fretes_financeiro_auditoria%ROWTYPE;
  v_before_snapshot jsonb;
  v_after_snapshot jsonb;
  v_key text;
  v_allowed_fields text[] := ARRAY[
    'modalidade_calculo',
    'toneladas',
    'valor_tonelada_km',
    'valor_km',
    'valor_tonelada',
    'valor_frete',
    'km_inicial',
    'km_final'
  ];
BEGIN
  IF btrim(coalesce(p_reason, '')) = '' THEN
    RAISE EXCEPTION 'frete_financial_correction_reason_required';
  END IF;
  IF btrim(coalesce(p_source, '')) = '' THEN
    RAISE EXCEPTION 'frete_financial_correction_source_required';
  END IF;
  IF btrim(coalesce(p_request_id, '')) = '' THEN
    RAISE EXCEPTION 'frete_financial_correction_request_id_required';
  END IF;
  IF btrim(coalesce(p_source, '')) <> 'painel_admin' THEN
    RAISE EXCEPTION 'frete_financial_correction_source_not_allowed';
  END IF;
  IF btrim(coalesce(p_correction_type, '')) <> 'manual_legacy_financial_correction' THEN
    RAISE EXCEPTION 'frete_financial_correction_type_not_allowed';
  END IF;
  IF p_expected_before_snapshot IS NULL OR jsonb_typeof(p_expected_before_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'frete_financial_correction_expected_snapshot_required';
  END IF;
  IF coalesce(p_patch, '{}'::jsonb) = '{}'::jsonb THEN
    RAISE EXCEPTION 'frete_financial_correction_empty';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(btrim(p_source)), hashtext(btrim(p_request_id)));

  SELECT *
    INTO v_audit
    FROM public.fretes_financeiro_auditoria
   WHERE source = btrim(p_source)
     AND request_id = btrim(p_request_id);

  IF FOUND THEN
    IF v_audit.frete_id <> p_frete_id OR v_audit.empresa_id <> p_empresa_id THEN
      RAISE EXCEPTION 'frete_financial_correction_request_id_conflict';
    END IF;
    RETURN jsonb_build_object(
      'idempotent', true,
      'audit_id', v_audit.id,
      'frete_id', v_audit.frete_id,
      'before_snapshot', v_audit.before_snapshot,
      'after_snapshot', v_audit.after_snapshot
    );
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_patch)
  LOOP
    IF NOT (v_key = ANY (v_allowed_fields)) THEN
      RAISE EXCEPTION 'frete_financial_correction_field_not_allowed:%', v_key;
    END IF;
  END LOOP;

  SELECT *
    INTO v_frete
    FROM public.fretes
   WHERE id = p_frete_id
     AND empresa_id = p_empresa_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'frete_financial_correction_not_found';
  END IF;

  IF v_frete.status IN ('finalizado', 'cancelado') THEN
    RAISE EXCEPTION 'frete_financial_correction_status_locked';
  END IF;
  IF coalesce(v_frete.status, '') NOT IN ('ativo', 'pendente') THEN
    RAISE EXCEPTION 'frete_financial_correction_status_unknown';
  END IF;

  v_before_snapshot := jsonb_build_object(
    'modalidade_calculo', v_frete.modalidade_calculo,
    'toneladas', v_frete.toneladas,
    'valor_tonelada_km', v_frete.valor_tonelada_km,
    'valor_km', v_frete.valor_km,
    'valor_tonelada', v_frete.valor_tonelada,
    'valor_frete', v_frete.valor_frete,
    'km_inicial', v_frete.km_inicial,
    'km_final', v_frete.km_final,
    'status', v_frete.status
  );

  -- Contenção, não igualdade: snapshot esperado de código antigo (sem
  -- valor_km/valor_tonelada) continua válido; qualquer campo divergente
  -- presente no esperado ainda barra como alteração concorrente.
  IF NOT (v_before_snapshot @> p_expected_before_snapshot) THEN
    RAISE EXCEPTION 'frete_financial_correction_concurrent_change';
  END IF;

  UPDATE public.fretes
     SET modalidade_calculo = CASE WHEN p_patch ? 'modalidade_calculo' THEN p_patch->>'modalidade_calculo' ELSE modalidade_calculo END,
         toneladas = CASE WHEN p_patch ? 'toneladas' THEN (p_patch->>'toneladas')::numeric ELSE toneladas END,
         valor_tonelada_km = CASE WHEN p_patch ? 'valor_tonelada_km' THEN (p_patch->>'valor_tonelada_km')::numeric ELSE valor_tonelada_km END,
         valor_km = CASE WHEN p_patch ? 'valor_km' THEN (p_patch->>'valor_km')::numeric ELSE valor_km END,
         valor_tonelada = CASE WHEN p_patch ? 'valor_tonelada' THEN (p_patch->>'valor_tonelada')::numeric ELSE valor_tonelada END,
         valor_frete = CASE WHEN p_patch ? 'valor_frete' THEN (p_patch->>'valor_frete')::numeric ELSE valor_frete END,
         km_inicial = CASE WHEN p_patch ? 'km_inicial' THEN (p_patch->>'km_inicial')::numeric ELSE km_inicial END,
         km_final = CASE WHEN p_patch ? 'km_final' THEN (p_patch->>'km_final')::numeric ELSE km_final END
   WHERE id = p_frete_id
     AND empresa_id = p_empresa_id
   RETURNING * INTO v_after;

  IF coalesce(v_after.modalidade_calculo, 'valor_fixo') NOT IN ('valor_fixo', 'por_km', 'por_tonelada', 'tonelada_km') THEN
    RAISE EXCEPTION 'frete_financial_correction_invalid_modality';
  END IF;
  IF v_after.toneladas IS NOT NULL AND (v_after.toneladas <= 0 OR v_after.toneladas > 100) THEN
    RAISE EXCEPTION 'frete_operational_limit:toneladas';
  END IF;
  IF v_after.valor_tonelada_km IS NOT NULL AND (v_after.valor_tonelada_km <= 0 OR v_after.valor_tonelada_km > 10) THEN
    RAISE EXCEPTION 'frete_operational_limit:valor_tonelada_km';
  END IF;
  IF v_after.valor_km IS NOT NULL AND (v_after.valor_km <= 0 OR v_after.valor_km > 100) THEN
    RAISE EXCEPTION 'frete_operational_limit:valor_km';
  END IF;
  IF v_after.valor_tonelada IS NOT NULL AND (v_after.valor_tonelada <= 0 OR v_after.valor_tonelada > 1000) THEN
    RAISE EXCEPTION 'frete_operational_limit:valor_tonelada';
  END IF;
  IF v_after.valor_frete IS NOT NULL AND (v_after.valor_frete < 0 OR v_after.valor_frete > 1000000) THEN
    RAISE EXCEPTION 'frete_operational_limit:valor_frete';
  END IF;
  IF coalesce(v_after.modalidade_calculo, 'valor_fixo') NOT IN ('tonelada_km', 'por_km')
     AND v_after.valor_frete IS NOT NULL
     AND v_after.valor_frete <= 0 THEN
    RAISE EXCEPTION 'frete_operational_limit:valor_frete';
  END IF;
  IF v_after.km_inicial IS NOT NULL
     AND v_after.km_final IS NOT NULL
     AND v_after.km_final <= v_after.km_inicial THEN
    RAISE EXCEPTION 'frete_operational_limit:km';
  END IF;

  v_after_snapshot := jsonb_build_object(
    'modalidade_calculo', v_after.modalidade_calculo,
    'toneladas', v_after.toneladas,
    'valor_tonelada_km', v_after.valor_tonelada_km,
    'valor_km', v_after.valor_km,
    'valor_tonelada', v_after.valor_tonelada,
    'valor_frete', v_after.valor_frete,
    'km_inicial', v_after.km_inicial,
    'km_final', v_after.km_final,
    'status', v_after.status
  );

  INSERT INTO public.fretes_financeiro_auditoria (
    frete_id,
    empresa_id,
    actor_user_id,
    actor_auth_uid,
    reason,
    source,
    request_id,
    correction_type,
    before_snapshot,
    after_snapshot
  ) VALUES (
    p_frete_id,
    p_empresa_id,
    p_actor_user_id,
    nullif(btrim(coalesce(p_actor_auth_uid, '')), ''),
    btrim(p_reason),
    btrim(p_source),
    btrim(p_request_id),
    btrim(p_correction_type),
    v_before_snapshot,
    v_after_snapshot
  )
  RETURNING * INTO v_audit;

  RETURN jsonb_build_object(
    'idempotent', false,
    'audit_id', v_audit.id,
    'frete_id', p_frete_id,
    'before_snapshot', v_before_snapshot,
    'after_snapshot', v_after_snapshot
  );
END
$$;

REVOKE ALL ON FUNCTION public.corrigir_frete_financeiro_legacy(uuid, uuid, uuid, text, text, text, text, text, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.corrigir_frete_financeiro_legacy(uuid, uuid, uuid, text, text, text, text, text, jsonb, jsonb)
  TO service_role;
