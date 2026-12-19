-- ============================================================================
-- 133_chamada_sem_motoristas.sql
-- Chamada de frete estilo Uber: recusa que esgota as ofertas encerra a
-- chamada como 'sem_motoristas' — estado explícito, distinto de 'cancelada'
-- (cancelamento pelo operador) e de 'expirada' (prazo vencido).
--
-- Caso real (2026-12-19): o único motorista chamado recusou no app, a
-- chamada seguiu 'aberta' na Mesa ("0 de 1 confirmados") até o operador
-- cancelar, quando virou 'cancelada' genérica sem mostrar a recusa.
--
-- ADITIVA E IDEMPOTENTE. NÃO APLICADA automaticamente: aplicar manualmente
-- no SQL Editor com autorização específica, como as 129/131/132. O backend
-- já funciona antes dela: a listagem deriva status_efetivo='sem_motoristas'
-- de chamada 'aberta' sem ofertas pendentes e com recusa, e a tentativa de
-- persistir o novo status tolera o CHECK antigo (23514). Depois dela, a RPC
-- de recusa fecha atomicamente, na mesma serialização do aceite.
-- ============================================================================

-- 1. Novo status terminal da chamada (expande o CHECK da 129).
DO $$ BEGIN
  ALTER TABLE public.freight_calls
    DROP CONSTRAINT IF EXISTS freight_calls_status_check;
  ALTER TABLE public.freight_calls
    ADD CONSTRAINT freight_calls_status_check
    CHECK (status IN ('aberta','preenchida','cancelada','expirada','sem_motoristas'));
END $$;

-- 2. freight_call_decline fecha 'sem_motoristas' quando a recusa esgota as
--    ofertas: nenhuma pendente restante e vagas ainda não preenchidas.
--    Com pendentes restantes a chamada segue 'aberta'. Recusa de oferta
--    pendente de chamada já cancelada/expirada continua válida como
--    limpeza e NÃO reescreve o desfecho (status <> 'aberta' não muda).
CREATE OR REPLACE FUNCTION public.freight_call_decline(
  p_offer_id uuid,
  p_motorista_id uuid,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_offer record;
  v_call record;
  v_confirmados int;
  v_pendentes int;
BEGIN
  SELECT * INTO v_offer FROM public.freight_call_offers WHERE id = p_offer_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_nao_encontrada');
  END IF;
  IF v_offer.motorista_id <> p_motorista_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_de_outro_motorista',
      'call_id', v_offer.call_id);
  END IF;

  SELECT * INTO v_call FROM public.freight_calls
    WHERE id = v_offer.call_id
    FOR UPDATE;
  SELECT * INTO v_offer FROM public.freight_call_offers
    WHERE id = p_offer_id
    FOR UPDATE;

  SELECT count(*) INTO v_confirmados FROM public.freight_call_offers
    WHERE call_id = v_call.id AND status = 'aceita';

  IF v_offer.status = 'recusada' THEN
    RETURN jsonb_build_object('ok', true, 'code', 'ja_recusada',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status);
  END IF;
  IF v_offer.status <> 'pendente' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_nao_pendente',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status, 'oferta_status', v_offer.status);
  END IF;

  UPDATE public.freight_call_offers
    SET status = 'recusada', responded_at = now(),
        decline_reason = NULLIF(btrim(COALESCE(p_reason, '')), '')
    WHERE id = p_offer_id;

  SELECT count(*) INTO v_pendentes FROM public.freight_call_offers
    WHERE call_id = v_call.id AND status = 'pendente';

  -- Prazo vencido é expiração (preguiçosa), não sem_motoristas.
  IF v_call.status = 'aberta' AND v_pendentes = 0 AND v_call.expires_at > now()
     AND v_confirmados < v_call.caminhoes_necessarios THEN
    UPDATE public.freight_calls SET status = 'sem_motoristas' WHERE id = v_call.id;
    v_call.status := 'sem_motoristas';
  END IF;

  RETURN jsonb_build_object('ok', true, 'code', 'recusada',
    'call_id', v_call.id, 'confirmados', v_confirmados,
    'caminhoes_necessarios', v_call.caminhoes_necessarios,
    'pendentes', v_pendentes,
    'chamada_status', v_call.status);
END;
$$;

REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM anon;
REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.freight_call_decline(uuid,uuid,text) TO service_role;

-- 3. Convergência das chamadas já presas: 'aberta', prazo ainda válido ou
--    não, sem nenhuma oferta pendente, com ao menos uma recusada e vagas
--    não preenchidas -> 'sem_motoristas'. Não toca cancelada/expirada/
--    preenchida nem chamada com pendente capaz de responder.
UPDATE public.freight_calls c
   SET status = 'sem_motoristas'
 WHERE c.status = 'aberta' AND c.expires_at > now()
   AND EXISTS (SELECT 1 FROM public.freight_call_offers o
                WHERE o.call_id = c.id AND o.status = 'recusada')
   AND NOT EXISTS (SELECT 1 FROM public.freight_call_offers o
                    WHERE o.call_id = c.id AND o.status = 'pendente')
   AND (SELECT count(*) FROM public.freight_call_offers o
         WHERE o.call_id = c.id AND o.status = 'aceita') < c.caminhoes_necessarios;

-- ROLLBACK manual (lógico): restaurar a freight_call_decline da 129 e o
-- CHECK sem 'sem_motoristas' — antes, converter linhas 'sem_motoristas'
-- para 'expirada' (perde a distinção; por isso não é automático).
