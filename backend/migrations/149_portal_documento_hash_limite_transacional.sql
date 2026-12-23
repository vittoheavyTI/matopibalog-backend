-- Migration 149: P0-4/P1-2 Fase 0. NÃO aplicada por este PR (gate de Jordão).
--
-- Idempotente de verdade (reaplicar não quebra nem duplica):
--   * coluna criada só se não existir;
--   * CHECK do SHA-256 garantido mesmo se a coluna já existir sem constraint
--     (DO block consultando pg_constraint) — um ADD COLUMN ... CHECK inline
--     seria ignorado em silêncio nesse cenário;
--   * índice único de idempotência (request_id, enviado_por, client_request_id)
--     garantido aqui, mesmo se a 081 não tiver criado/ele tiver sido removido;
--   * descricao vazia/blank legada normalizada para NULL (NULL e '' são o
--     MESMO payload no replay; ver nullif(btrim(...)) na RPC e no serviço JS).
-- Se já houver conteudo_sha256 fora do formato, o ADD CONSTRAINT falha —
-- correto: dado inválido precisa ser corrigido, não escondido.
ALTER TABLE public.shipper_request_documents
  ADD COLUMN IF NOT EXISTS conteudo_sha256 TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.shipper_request_documents'::regclass
       AND conname = 'shipper_request_documents_conteudo_sha256_check'
  ) THEN
    ALTER TABLE public.shipper_request_documents
      ADD CONSTRAINT shipper_request_documents_conteudo_sha256_check
      CHECK (conteudo_sha256 IS NULL OR conteudo_sha256 ~ '^[0-9a-f]{64}$');
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS shipper_request_documents_client_request_key
  ON public.shipper_request_documents (request_id, enviado_por, client_request_id)
  WHERE client_request_id IS NOT NULL;

UPDATE public.shipper_request_documents
   SET descricao = NULL
 WHERE descricao IS NOT NULL AND btrim(descricao) = '';

-- Registro transacional do documento (P1-2): advisory lock por solicitação +
-- SELECT ... FOR UPDATE na linha da solicitação (serializa contra mudança de
-- status concorrente: quem muda o status espera, e a leitura aqui enxerga o
-- status já commitado) + validação de vínculos + replay/conflito pela chave
-- + contagem do limite + insert, tudo na MESMA transação. Duas instâncias
-- disputando a última vaga ou a mesma chave não estouram o limite nem
-- duplicam a linha. Limite é regra do servidor/banco (constante), nunca
-- parâmetro do chamador.
--
-- Estados que aceitam documento: DRAFT, SUBMITTED, CHANGES_REQUESTED e
-- ACCEPTED (mesma lista validada antes do upload no serviço JS). REJECTED e
-- CANCELLED não recebem documento novo.
CREATE OR REPLACE FUNCTION public.shipper_register_request_document(
  p_id uuid, p_request_id uuid, p_empresa_id uuid, p_shipper_org_id uuid,
  p_nome_documento text, p_descricao text, p_storage_path text,
  p_mime_type text, p_tamanho_bytes bigint, p_conteudo_sha256 text,
  p_enviado_por uuid, p_client_request_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public AS $$
DECLARE
  v_request public.shipper_transport_requests;
  v_existing public.shipper_request_documents;
  v_count int; v_row public.shipper_request_documents;
  v_descricao text := nullif(btrim(p_descricao), '');
  v_limite constant int := 10;
BEGIN
  IF p_id IS NULL OR p_request_id IS NULL OR p_empresa_id IS NULL
     OR p_shipper_org_id IS NULL OR p_enviado_por IS NULL
     OR coalesce(btrim(p_nome_documento),'')='' OR coalesce(btrim(p_storage_path),'')=''
     OR p_tamanho_bytes IS NULL OR p_tamanho_bytes <= 0
     OR p_conteudo_sha256 IS NULL OR p_conteudo_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'shipper_document_invalid_params' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('shipper_docs:' || p_request_id::text, 0));
  -- Trava a linha da solicitação: status/empresa/org lidos aqui são os que
  -- valem no insert, mesmo com decisão/cancelamento concorrente.
  SELECT * INTO v_request FROM public.shipper_transport_requests
   WHERE id = p_request_id
   FOR UPDATE;
  -- Validação interna de vínculos: SECURITY DEFINER não confia no chamador.
  IF NOT FOUND
     OR v_request.empresa_id <> p_empresa_id
     OR v_request.shipper_org_id <> p_shipper_org_id
     OR v_request.status NOT IN ('DRAFT','SUBMITTED','CHANGES_REQUESTED','ACCEPTED')
     OR NOT EXISTS (
       SELECT 1 FROM public.shipper_carrier_relationships rel
       JOIN public.shipper_organizations org
         ON org.id = v_request.shipper_org_id AND org.status = 'active'
       JOIN public.shipper_portal_users u
         ON u.id = p_enviado_por AND u.shipper_org_id = v_request.shipper_org_id
        AND u.status = 'active'
       WHERE rel.id = v_request.relationship_id
         AND rel.shipper_org_id = v_request.shipper_org_id
         AND rel.empresa_id = v_request.empresa_id
         AND rel.status = 'ACTIVE'
     ) THEN
    RAISE EXCEPTION 'shipper_document_boundary_invalid' USING ERRCODE='42501';
  END IF;
  IF p_client_request_id IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.shipper_request_documents
     WHERE request_id=p_request_id AND enviado_por=p_enviado_por
       AND client_request_id=p_client_request_id;
    IF FOUND THEN
      RETURN jsonb_build_object('outcome',
        CASE WHEN v_existing.status='ativo' AND v_existing.conteudo_sha256=p_conteudo_sha256
              AND v_existing.nome_documento=p_nome_documento
              AND nullif(btrim(v_existing.descricao),'') IS NOT DISTINCT FROM v_descricao
              AND v_existing.mime_type IS NOT DISTINCT FROM p_mime_type
              AND v_existing.tamanho_bytes=p_tamanho_bytes
             THEN 'replay' ELSE 'conflict' END,
        'documento', to_jsonb(v_existing));
    END IF;
  END IF;
  SELECT count(*) INTO v_count FROM public.shipper_request_documents
   WHERE request_id=p_request_id AND status='ativo';
  IF v_count >= v_limite THEN RETURN jsonb_build_object('outcome','limit'); END IF;
  INSERT INTO public.shipper_request_documents
    (id,request_id,empresa_id,shipper_org_id,nome_documento,descricao,storage_path,
     mime_type,tamanho_bytes,conteudo_sha256,enviado_por,client_request_id)
  VALUES (p_id,p_request_id,p_empresa_id,p_shipper_org_id,p_nome_documento,v_descricao,
     p_storage_path,p_mime_type,p_tamanho_bytes,p_conteudo_sha256,p_enviado_por,p_client_request_id)
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('outcome','inserted','documento',to_jsonb(v_row));
END $$;
REVOKE ALL ON FUNCTION public.shipper_register_request_document(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shipper_register_request_document(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,uuid,text) TO service_role;
