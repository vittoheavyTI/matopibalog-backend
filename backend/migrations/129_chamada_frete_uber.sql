-- Migration 129: Chamada de frete estilo Uber (frete avulso -> N caminhoes -> ofertas).
-- NAO aplicar automaticamente em producao. Exige OWNER_MIGRATION_GATE_FREIGHT_CALL_129.
--
-- APLICACAO MANUAL: aplicar UMA UNICA VEZ, manualmente, no SQL Editor do Supabase
-- (ou ferramenta equivalente aprovada), e registrar a aplicacao no livro-razao de
-- migrations do repo logo em seguida. Nunca reaplicar as cegas: o arquivo e
-- idempotente/aditivo (IF NOT EXISTS / CREATE OR REPLACE), mas a aplicacao e um
-- ato unico e auditado. Enquanto nao aplicada, o backend responde 503
-- freight_call_schema_missing nas rotas /freight-calls (nada quebra no resto).
--
-- Contexto: o Dispatch V1 (migration 079) so existe para campanha (uma viagem
-- planejada, um vencedor). O frete avulso nascia ja designado a um motorista.
-- Esta migration sustenta o fluxo pedido: lancado o frete e calculado o peso,
-- o sistema define quantos caminhoes sao necessarios pela capacidade dos
-- motoristas disponiveis e chama os motoristas estilo Uber -- varios aceitam,
-- ate preencher caminhoes_necessarios; os demais perdem a oferta.
--
-- Escopo aditivo:
--   * motoristas: disponibilidade declarada pelo proprio motorista no app
--     (disponivel_para_fretes / disponivel_desde) + capacidade declarada
--     (capacidade_carga_kg) como fallback quando nao ha vinculo com ativo/
--     composicao com capacidade conhecida + tipo_carreta declarado (fallback
--     do equipamento quando o ativo/composicao nao informa);
--   * freight_calls: a chamada (origem/destino/carga/peso/valor por caminhao/
--     caminhoes_necessarios/status/validade), idempotente por
--     (empresa_id, client_request_id), + pontos_coleta (multi-coleta:
--     [{nome, endereco, peso_kg}] em fazendas/locais diferentes; o peso total
--     e a soma dos pontos) e equipamento (carreta/equipamento pedido, ex.
--     'Graneleiro'; o filtro exigido x preferencial e decisao de criacao no
--     backend, nao persiste aqui);
--   * freight_call_offers: uma oferta por motorista chamado, com a capacidade
--     e o equipamento congelados no momento da chamada (snapshot), as fracoes
--     de coleta atribuidas no aceite ([{ponto_nome, endereco, peso_kg,
--     sequencia}] -- cada fracao rastreavel consolidando na chamada-mae) e o
--     frete materializado no aceite;
--   * RPCs SECURITY DEFINER (service_role-only) freight_call_accept /
--     freight_call_decline: a decisao atomica vive no Postgres (lock na linha
--     da chamada serializa aceites concorrentes; quem preenche a ultima vaga
--     fecha a chamada e marca as pendentes restantes como 'perdida').
--
-- Decisao (recusa): RPC propria, nao UPDATE condicional no service. O aceite ja
-- exige lock na chamada; a recusa concorrente com o fechamento (preenchida/
-- cancelada/expirada) precisa da MESMA serializacao para nunca ressuscitar uma
-- oferta ja resolvida nem apagar o motivo de quem recusou antes do fechamento.
-- Cancelamento e expiracao preguicosa ficam no service com UPDATE condicional
-- (WHERE status = 'aberta' / 'pendente'), que o lock da RPC de aceite ja
-- serializa corretamente em READ COMMITTED (o UPDATE espera o lock e reavalia
-- o WHERE sobre a linha ja mutada).
--
-- Nao cria nenhuma linha de negocio (technical/schema only).
-- PRODUCTION_BUSINESS_WRITES=0.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. motoristas: disponibilidade + capacidade declarada
-- ============================================================================

ALTER TABLE public.motoristas
  ADD COLUMN IF NOT EXISTS disponivel_para_fretes BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.motoristas
  ADD COLUMN IF NOT EXISTS disponivel_desde TIMESTAMPTZ NULL;
ALTER TABLE public.motoristas
  ADD COLUMN IF NOT EXISTS capacidade_carga_kg NUMERIC(12,2) NULL;
-- Tipo de carreta declarado pelo motorista (ex.: 'Graneleiro', 'Bau', 'Sider'):
-- fallback do equipamento do candidato quando o ativo/composicao vinculado
-- nao traz metadata equipamento/tipo_carreta/carroceria.
ALTER TABLE public.motoristas
  ADD COLUMN IF NOT EXISTS tipo_carreta TEXT NULL;

DO $$ BEGIN
  ALTER TABLE public.motoristas
    ADD CONSTRAINT motoristas_capacidade_carga_kg_positiva
    CHECK (capacidade_carga_kg IS NULL OR capacidade_carga_kg > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Indice parcial: a chamada so varre quem se declarou disponivel.
CREATE INDEX IF NOT EXISTS motoristas_disponiveis_idx
  ON public.motoristas (empresa_id)
  WHERE disponivel_para_fretes = true;

-- ============================================================================
-- 2. freight_calls (a chamada)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.freight_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  -- Sem FK de proposito: a tabela de unidades operacionais e resolvida pelo
  -- escopo operacional no backend; um uuid solto aqui nunca bloqueia a chamada
  -- se a unidade for reorganizada (mesmo espirito de fretes.unidade_operacional_id
  -- como snapshot de criacao).
  unidade_operacional_id UUID NULL,
  origem TEXT NOT NULL,
  destino TEXT NOT NULL,
  carga_descricao TEXT NULL,
  -- Multi-coleta: [{nome, endereco, peso_kg}] na ordem de coleta. Vazio =
  -- coleta unica na origem (comportamento original). Com pontos, o backend
  -- grava peso_total_kg = soma dos pontos (divergencia e recusada na API).
  pontos_coleta JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Equipamento/carreta pedido para a chamada (texto livre, ex. 'Graneleiro');
  -- NULL = sem preferencia. Comparacao normalizada (acento/caixa) no backend.
  equipamento TEXT NULL,
  peso_total_kg NUMERIC(12,2) NOT NULL CHECK (peso_total_kg > 0),
  valor_por_caminhao NUMERIC(12,2) NULL CHECK (valor_por_caminhao IS NULL OR valor_por_caminhao >= 0),
  caminhoes_necessarios INT NOT NULL CHECK (caminhoes_necessarios >= 1),
  status TEXT NOT NULL DEFAULT 'aberta'
    CHECK (status IN ('aberta','preenchida','cancelada','expirada')),
  expires_at TIMESTAMPTZ NOT NULL,
  client_request_id UUID NULL,
  created_by UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Idempotente tambem se a tabela ja existir de uma aplicacao parcial anterior
-- desta mesma migration (o CREATE acima e IF NOT EXISTS).
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS pontos_coleta JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.freight_calls
  ADD COLUMN IF NOT EXISTS equipamento TEXT NULL;

DO $$ BEGIN
  ALTER TABLE public.freight_calls
    ADD CONSTRAINT freight_calls_pontos_coleta_array
    CHECK (jsonb_typeof(pontos_coleta) = 'array');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Idempotencia de criacao: replay do mesmo client_request_id na empresa
-- devolve a chamada existente, nunca duplica ofertas/notificacoes.
CREATE UNIQUE INDEX IF NOT EXISTS freight_calls_client_request_key
  ON public.freight_calls (empresa_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS freight_calls_empresa_status_idx
  ON public.freight_calls (empresa_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS freight_calls_abertas_vencimento_idx
  ON public.freight_calls (empresa_id, expires_at)
  WHERE status = 'aberta';

CREATE OR REPLACE FUNCTION public.freight_calls_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS freight_calls_updated_at ON public.freight_calls;
CREATE TRIGGER freight_calls_updated_at
  BEFORE UPDATE ON public.freight_calls
  FOR EACH ROW EXECUTE FUNCTION public.freight_calls_set_updated_at();

-- ============================================================================
-- 3. freight_call_offers (uma oferta por motorista chamado)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.freight_call_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  call_id UUID NOT NULL REFERENCES public.freight_calls(id) ON DELETE CASCADE,
  -- motoristas.id == usuarios.id (mesmo uid); FK na ficha operacional porque a
  -- oferta so nasce para motorista cadastrado/aprovado.
  motorista_id UUID NOT NULL REFERENCES public.motoristas(id) ON DELETE RESTRICT,
  asset_id UUID NULL REFERENCES public.fleet_assets(id) ON DELETE RESTRICT,
  composition_id UUID NULL REFERENCES public.vehicle_compositions(id) ON DELETE RESTRICT,
  -- Capacidade congelada no momento da chamada (snapshot): o calculo de
  -- caminhoes e auditavel mesmo se o vinculo/capacidade mudar depois.
  capacidade_kg NUMERIC(12,2) NULL CHECK (capacidade_kg IS NULL OR capacidade_kg > 0),
  -- Equipamento do candidato congelado na chamada (snapshot: metadata do
  -- ativo/composicao ou motoristas.tipo_carreta), auditavel depois.
  equipamento TEXT NULL,
  -- Fracoes de coleta atribuidas atomicamente no aceite pela RPC
  -- freight_call_accept: [{ponto_nome, endereco, peso_kg, sequencia}].
  -- Vazio enquanto pendente e em chamadas sem pontos_coleta.
  fracoes JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente','aceita','recusada','expirada','perdida','cancelada')),
  frete_id UUID NULL REFERENCES public.fretes(id) ON DELETE SET NULL,
  decline_reason TEXT NULL,
  responded_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Diferente do Dispatch V1 (exatamente um recurso), aqui o motorista pode nao
  -- ter vinculo com ativo/composicao: capacidade declarada sustenta a oferta.
  CHECK (asset_id IS NULL OR composition_id IS NULL)
);

ALTER TABLE public.freight_call_offers
  ADD COLUMN IF NOT EXISTS equipamento TEXT NULL;
ALTER TABLE public.freight_call_offers
  ADD COLUMN IF NOT EXISTS fracoes JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$ BEGIN
  ALTER TABLE public.freight_call_offers
    ADD CONSTRAINT freight_call_offers_fracoes_array
    CHECK (jsonb_typeof(fracoes) = 'array');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS freight_call_offers_call_motorista_key
  ON public.freight_call_offers (call_id, motorista_id);
CREATE INDEX IF NOT EXISTS freight_call_offers_motorista_idx
  ON public.freight_call_offers (empresa_id, motorista_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS freight_call_offers_call_status_idx
  ON public.freight_call_offers (call_id, status);

-- ============================================================================
-- 4. RLS + grants (least privilege)
-- ============================================================================
-- A superficie real e o backend Express (service_role) + as RPCs abaixo. O
-- browser nunca fala com o Supabase Data API nesta app; mesmo assim anon e
-- authenticated nao recebem grant nenhum nestas tabelas (mais restrito que o
-- Dispatch V1, que dava SELECT a authenticated): oferta/chamada so pela API,
-- onde permissao efetiva + escopo + identidade do token sao revalidados. As
-- policies ficam criadas como defesa em profundidade caso um grant de leitura
-- seja concedido no futuro.

ALTER TABLE public.freight_calls ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS freight_calls_tenant_access ON public.freight_calls;
CREATE POLICY freight_calls_tenant_access ON public.freight_calls
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

ALTER TABLE public.freight_call_offers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS freight_call_offers_tenant_access ON public.freight_call_offers;
CREATE POLICY freight_call_offers_tenant_access ON public.freight_call_offers
  FOR ALL TO authenticated
  USING (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()))
  WITH CHECK (rls_is_super_admin() OR (rls_is_company_admin() AND empresa_id = rls_empresa_id()));

REVOKE ALL ON public.freight_calls FROM anon;
REVOKE ALL ON public.freight_calls FROM authenticated;
GRANT ALL ON public.freight_calls TO service_role;

REVOKE ALL ON public.freight_call_offers FROM anon;
REVOKE ALL ON public.freight_call_offers FROM authenticated;
GRANT ALL ON public.freight_call_offers TO service_role;

-- ============================================================================
-- 5. freight_call_accept - aceite atomico (varios vencedores ate preencher)
-- ============================================================================
-- Retorna jsonb {ok, code, call_id, confirmados, caminhoes_necessarios,
-- chamada_status, fracoes} em vez de RAISE: recusa de negocio (chamada
-- preenchida, expirada, oferta de outro motorista) e resultado esperado do
-- fluxo estilo Uber, nao excecao -- e o service mapeia code -> HTTP/pt-BR sem
-- parsear mensagem de erro do Postgres. Codigos de recusa (ok=false):
--   oferta_nao_encontrada | oferta_de_outro_motorista | oferta_nao_pendente |
--   chamada_nao_aberta | chamada_expirada | chamada_preenchida
-- Sucesso: code='aceita' (ou 'ja_aceita' no replay idempotente do proprio
-- motorista, devolvendo as fracoes ja atribuidas -- a materializacao do
-- frete no service e retryable a partir dai).
--
-- Fracionamento/multi-coleta (pontos_coleta nao vazio): o aceite atribui as
-- fracoes NA MESMA transacao/lock, nesta regra (espelhada em
-- freightCallService.alocarFracoes/distribuirFracoes para a distribuicao
-- sugerida do preview):
--   1. percorre os pontos na ordem enviada (sequencia = posicao 1-based);
--   2. saldo do ponto = peso_kg - soma das fracoes ja atribuidas nas ofertas
--      aceitas anteriores (casadas por sequencia, nao por nome -- nomes de
--      fazenda podem repetir);
--   3. aloca ao aceitante min(saldo do ponto, capacidade restante dele),
--      ponto a ponto, ate esgotar a capacidade_kg (snapshot da oferta) ou os
--      pontos -- um mesmo ponto pode fracionar entre caminhoes;
--   4. capacidade desconhecida (capacidade_kg NULL): nunca se inventa
--      capacidade; aloca o saldo inteiro do primeiro ponto com saldo (menor
--      unidade rastreavel) e para -- EXCETO se este aceite preenche a ultima
--      vaga, quando aloca todo o restante (senao peso ficaria orfao com a
--      chamada preenchida). Capacidade conhecida menor que o restante na
--      ultima vaga NAO e estourada: o restante fica visivel no backend
--      (peso_restante_kg) para o gestor abrir nova chamada.
--
-- SELECT ... FOR UPDATE na linha da chamada serializa aceites/recusas
-- concorrentes da MESMA chamada: quem chega depois enxerga o estado ja mutado
-- (confirmados/status) e falha deterministicamente. Nao persiste 'expirada'
-- aqui de proposito: a expiracao preguicosa e do service (listagens), e um
-- aceite apos o vencimento ja e recusado sem gravar nada.

CREATE OR REPLACE FUNCTION public.freight_call_accept(
  p_offer_id uuid,
  p_motorista_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_offer record;
  v_call record;
  v_confirmados int;
  v_fracoes jsonb := '[]'::jsonb;
  v_ponto record;
  v_ja_atribuido numeric;
  v_saldo numeric;
  v_alocar numeric;
  v_capacidade_restante numeric;
  v_ultima_vaga boolean;
BEGIN
  SELECT * INTO v_offer FROM public.freight_call_offers WHERE id = p_offer_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_nao_encontrada',
      'fracoes', '[]'::jsonb);
  END IF;
  IF v_offer.motorista_id <> p_motorista_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_de_outro_motorista',
      'call_id', v_offer.call_id, 'fracoes', '[]'::jsonb);
  END IF;

  -- Lock na chamada primeiro (ordem unica de lock: chamada -> ofertas), para
  -- aceite/recusa/cancelamento concorrentes nunca se intercalarem.
  SELECT * INTO v_call FROM public.freight_calls
    WHERE id = v_offer.call_id
    FOR UPDATE;

  -- Releitura pos-lock: outra transacao pode ter resolvido esta oferta
  -- enquanto esperavamos o lock da chamada.
  SELECT * INTO v_offer FROM public.freight_call_offers
    WHERE id = p_offer_id
    FOR UPDATE;

  SELECT count(*) INTO v_confirmados FROM public.freight_call_offers
    WHERE call_id = v_call.id AND status = 'aceita';

  -- Idempotencia: replay do proprio aceite devolve o estado atual e as
  -- fracoes ja atribuidas (o service materializa/retoma o frete a partir da
  -- oferta ja aceita, sem realocar nada).
  IF v_offer.status = 'aceita' THEN
    RETURN jsonb_build_object('ok', true, 'code', 'ja_aceita',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status,
      'fracoes', COALESCE(v_offer.fracoes, '[]'::jsonb));
  END IF;
  IF v_offer.status <> 'pendente' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_nao_pendente',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status, 'oferta_status', v_offer.status,
      'fracoes', COALESCE(v_offer.fracoes, '[]'::jsonb));
  END IF;
  IF v_call.status <> 'aberta' THEN
    RETURN jsonb_build_object('ok', false,
      'code', CASE WHEN v_call.status = 'preenchida'
                   THEN 'chamada_preenchida' ELSE 'chamada_nao_aberta' END,
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status, 'fracoes', '[]'::jsonb);
  END IF;
  IF v_call.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'chamada_expirada',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', v_call.status, 'fracoes', '[]'::jsonb);
  END IF;
  IF v_confirmados >= v_call.caminhoes_necessarios THEN
    -- Defensivo: preenchida sem fechar (nao deveria acontecer; o aceite que
    -- preenche fecha na mesma transacao). Fecha agora e perde as pendentes.
    UPDATE public.freight_calls SET status = 'preenchida' WHERE id = v_call.id;
    UPDATE public.freight_call_offers
      SET status = 'perdida', responded_at = now()
      WHERE call_id = v_call.id AND status = 'pendente';
    RETURN jsonb_build_object('ok', false, 'code', 'chamada_preenchida',
      'call_id', v_call.id, 'confirmados', v_confirmados,
      'caminhoes_necessarios', v_call.caminhoes_necessarios,
      'chamada_status', 'preenchida', 'fracoes', '[]'::jsonb);
  END IF;

  -- Atribuicao de fracoes (regra no cabecalho da secao 5). Sob o lock da
  -- chamada, as fracoes das aceitas anteriores estao estaveis: dois aceites
  -- concorrentes nunca alocam o mesmo kg duas vezes.
  IF jsonb_array_length(COALESCE(v_call.pontos_coleta, '[]'::jsonb)) > 0 THEN
    v_ultima_vaga := (v_confirmados + 1 >= v_call.caminhoes_necessarios);
    v_capacidade_restante := v_offer.capacidade_kg; -- NULL = desconhecida
    FOR v_ponto IN
      SELECT elem, ord
        FROM jsonb_array_elements(v_call.pontos_coleta)
             WITH ORDINALITY AS t(elem, ord)
       ORDER BY ord
    LOOP
      EXIT WHEN v_capacidade_restante IS NOT NULL AND v_capacidade_restante <= 0;
      SELECT COALESCE(sum((f.elem->>'peso_kg')::numeric), 0) INTO v_ja_atribuido
        FROM public.freight_call_offers o,
             jsonb_array_elements(COALESCE(o.fracoes, '[]'::jsonb)) AS f(elem)
       WHERE o.call_id = v_call.id
         AND o.status = 'aceita'
         AND (f.elem->>'sequencia')::int = v_ponto.ord;
      v_saldo := (v_ponto.elem->>'peso_kg')::numeric - v_ja_atribuido;
      CONTINUE WHEN v_saldo <= 0;
      IF v_capacidade_restante IS NULL THEN
        v_alocar := v_saldo;
      ELSE
        v_alocar := LEAST(v_saldo, v_capacidade_restante);
        v_capacidade_restante := v_capacidade_restante - v_alocar;
      END IF;
      v_fracoes := v_fracoes || jsonb_build_object(
        'ponto_nome', v_ponto.elem->>'nome',
        'endereco', v_ponto.elem->>'endereco',
        'peso_kg', v_alocar,
        'sequencia', v_ponto.ord);
      -- Capacidade desconhecida fora da ultima vaga: um unico ponto inteiro.
      EXIT WHEN v_offer.capacidade_kg IS NULL AND NOT v_ultima_vaga;
    END LOOP;
  END IF;

  UPDATE public.freight_call_offers
    SET status = 'aceita', responded_at = now(), fracoes = v_fracoes
    WHERE id = p_offer_id;
  v_confirmados := v_confirmados + 1;

  IF v_confirmados >= v_call.caminhoes_necessarios THEN
    UPDATE public.freight_calls SET status = 'preenchida' WHERE id = v_call.id;
    UPDATE public.freight_call_offers
      SET status = 'perdida', responded_at = now()
      WHERE call_id = v_call.id AND status = 'pendente';
    v_call.status := 'preenchida';
  END IF;

  RETURN jsonb_build_object('ok', true, 'code', 'aceita',
    'call_id', v_call.id, 'confirmados', v_confirmados,
    'caminhoes_necessarios', v_call.caminhoes_necessarios,
    'chamada_status', v_call.status, 'fracoes', v_fracoes);
END;
$$;

-- ============================================================================
-- 6. freight_call_decline - recusa atomica (mesma serializacao do aceite)
-- ============================================================================
-- Recusar continua valido mesmo se a chamada ja expirou/foi cancelada mas a
-- oferta segue 'pendente' (limpeza do proprio motorista); se a chamada
-- preencheu antes, a oferta ja virou 'perdida' e a recusa e recusada com
-- oferta_nao_pendente -- nunca sobrescreve o desfecho real.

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

  RETURN jsonb_build_object('ok', true, 'code', 'recusada',
    'call_id', v_call.id, 'confirmados', v_confirmados,
    'caminhoes_necessarios', v_call.caminhoes_necessarios,
    'chamada_status', v_call.status);
END;
$$;

-- ============================================================================
-- 7. Grants das RPCs (least privilege): so service_role executa.
-- ============================================================================

REVOKE ALL ON FUNCTION public.freight_call_accept(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.freight_call_accept(uuid,uuid) FROM anon;
REVOKE ALL ON FUNCTION public.freight_call_accept(uuid,uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.freight_call_accept(uuid,uuid) TO service_role;

REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM anon;
REVOKE ALL ON FUNCTION public.freight_call_decline(uuid,uuid,text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.freight_call_decline(uuid,uuid,text) TO service_role;

REVOKE ALL ON FUNCTION public.freight_calls_set_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.freight_calls_set_updated_at() FROM anon;
REVOKE ALL ON FUNCTION public.freight_calls_set_updated_at() FROM authenticated;

-- ============================================================================
-- ROLLBACK manual (logico, nao executado automaticamente):
--   DROP FUNCTION IF EXISTS public.freight_call_decline(uuid,uuid,text);
--   DROP FUNCTION IF EXISTS public.freight_call_accept(uuid,uuid);
--   DROP TABLE IF EXISTS public.freight_call_offers;
--   DROP TABLE IF EXISTS public.freight_calls;
--   DROP FUNCTION IF EXISTS public.freight_calls_set_updated_at();
--   ALTER TABLE public.motoristas DROP COLUMN IF EXISTS tipo_carreta;
--   ALTER TABLE public.motoristas DROP COLUMN IF EXISTS capacidade_carga_kg;
--   ALTER TABLE public.motoristas DROP COLUMN IF EXISTS disponivel_desde;
--   ALTER TABLE public.motoristas DROP COLUMN IF EXISTS disponivel_para_fretes;
