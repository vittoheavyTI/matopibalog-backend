-- 124: fundação fiscal ERP/emissor/direto/manual (aditiva/idempotente).
-- Espelho/auditoria no Matopiba; registro oficial permanece no ERP/emissor/órgão.
-- Sem emissão real: gate de aplicação bloqueia produção nesta etapa.
CREATE TABLE IF NOT EXISTS public.fiscal_documentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  frete_id uuid REFERENCES public.fretes(id),
  tipo text NOT NULL CHECK (tipo IN ('nfe','cte','mdfe','nfse')),
  modo text NOT NULL CHECK (modo IN ('erp_cliente','emissor_contratado','direto_orgaos','manual')),
  ambiente text NOT NULL DEFAULT 'homologacao' CHECK (ambiente IN ('homologacao','producao')),
  status text NOT NULL DEFAULT 'aguardando_responsavel' CHECK (status IN (
    'rascunho','aguardando_responsavel','na_fila','enviando','aguardando_retorno',
    'autorizado','rejeitado','cancelamento_solicitado','cancelado','contingencia',
    'erro_temporario','erro_definitivo','bloqueado')),
  origem_tipo text NOT NULL DEFAULT 'frete',
  origem_id text NOT NULL,
  chave_idempotencia text NOT NULL,
  payload_hash text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  pendencias jsonb NOT NULL DEFAULT '[]'::jsonb,
  frete_documento_id uuid REFERENCES public.frete_documentos(id),
  versao integer NOT NULL DEFAULT 1,
  provedor text,
  responsavel text,
  responsavel_usuario_id uuid,
  id_externo text,
  numero text,
  serie text,
  chave_acesso text,
  protocolo text,
  xml_storage_path text,
  pdf_storage_path text,
  xml_url text,
  pdf_url text,
  mensagem text,
  retorno jsonb NOT NULL DEFAULT '{}'::jsonb,
  tentativas integer NOT NULL DEFAULT 0,
  proxima_tentativa_em timestamptz,
  lease_ate timestamptz,
  criado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, chave_idempotencia)
);
CREATE TABLE IF NOT EXISTS public.fiscal_documentos_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  documento_id uuid NOT NULL REFERENCES public.fiscal_documentos(id),
  tipo_evento text NOT NULL,
  status_anterior text,
  status_novo text,
  mensagem text,
  detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  usuario_id uuid,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fiscal_documentos_fila
  ON public.fiscal_documentos (status, proxima_tentativa_em, criado_em)
  WHERE status IN ('na_fila','erro_temporario','contingencia');
CREATE INDEX IF NOT EXISTS idx_fiscal_documentos_empresa
  ON public.fiscal_documentos (empresa_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_fiscal_documentos_frete
  ON public.fiscal_documentos (empresa_id, frete_id) WHERE frete_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fiscal_documentos_chave_acesso
  ON public.fiscal_documentos (empresa_id, tipo, chave_acesso) WHERE chave_acesso IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fiscal_eventos_documento
  ON public.fiscal_documentos_eventos (documento_id, criado_em);
ALTER TABLE public.fiscal_documentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_documentos_eventos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fiscal_documentos, public.fiscal_documentos_eventos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.fiscal_documentos TO service_role;
GRANT SELECT, INSERT ON TABLE public.fiscal_documentos_eventos TO service_role;

CREATE OR REPLACE FUNCTION public.criar_fiscal_documento(
  p_empresa_id uuid, p_documento jsonb, p_usuario_id uuid
) RETURNS public.fiscal_documentos
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.fiscal_documentos; v_novo boolean := false;
BEGIN
  INSERT INTO public.fiscal_documentos (
    empresa_id, frete_id, tipo, modo, ambiente, status, origem_tipo, origem_id,
    chave_idempotencia, payload_hash, payload, provedor, responsavel,
    responsavel_usuario_id, criado_por)
  VALUES (
    p_empresa_id, NULLIF(p_documento->>'frete_id','')::uuid,
    p_documento->>'tipo', p_documento->>'modo', p_documento->>'ambiente',
    'aguardando_responsavel', p_documento->>'origem_tipo', p_documento->>'origem_id',
    p_documento->>'chave_idempotencia', p_documento->>'payload_hash',
    COALESCE(p_documento->'payload','{}'::jsonb), NULLIF(p_documento->>'provedor',''),
    NULLIF(p_documento->>'responsavel',''),
    NULLIF(p_documento->>'responsavel_usuario_id','')::uuid, p_usuario_id)
  ON CONFLICT (empresa_id, chave_idempotencia) DO NOTHING
  RETURNING * INTO v;
  IF v.id IS NOT NULL THEN
    v_novo := true;
  ELSE
    SELECT * INTO v FROM public.fiscal_documentos
     WHERE empresa_id = p_empresa_id
       AND chave_idempotencia = p_documento->>'chave_idempotencia';
    IF v.payload_hash <> p_documento->>'payload_hash' THEN
      RAISE EXCEPTION 'chave_idempotencia_reutilizada_com_payload_diferente' USING ERRCODE = '23505';
    END IF;
  END IF;
  IF v_novo THEN
    INSERT INTO public.fiscal_documentos_eventos
      (empresa_id, documento_id, tipo_evento, status_novo, mensagem, detalhes, usuario_id)
    VALUES (p_empresa_id, v.id, 'criado', v.status,
      'Documento fiscal criado para conferência do responsável.',
      jsonb_build_object('modo', v.modo, 'ambiente', v.ambiente, 'tipo', v.tipo), p_usuario_id);
  END IF;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.transicionar_fiscal_documento(
  p_empresa_id uuid, p_documento_id uuid, p_status text, p_evento text,
  p_mensagem text, p_detalhes jsonb, p_usuario_id uuid, p_retorno jsonb DEFAULT '{}'::jsonb
) RETURNS public.fiscal_documentos
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.fiscal_documentos; v_anterior text;
BEGIN
  SELECT * INTO v FROM public.fiscal_documentos
   WHERE id = p_documento_id AND empresa_id = p_empresa_id FOR UPDATE;
  IF v.id IS NULL THEN RAISE EXCEPTION 'documento_fiscal_nao_encontrado'; END IF;
  v_anterior := v.status;
  UPDATE public.fiscal_documentos SET
    status = p_status,
    mensagem = COALESCE(p_mensagem, mensagem),
    retorno = COALESCE(p_retorno, '{}'::jsonb),
    id_externo = COALESCE(NULLIF(p_retorno->>'id_externo',''), id_externo),
    numero = COALESCE(NULLIF(p_retorno->>'numero',''), numero),
    serie = COALESCE(NULLIF(p_retorno->>'serie',''), serie),
    chave_acesso = COALESCE(NULLIF(p_retorno->>'chave_acesso',''), chave_acesso),
    protocolo = COALESCE(NULLIF(p_retorno->>'protocolo',''), protocolo),
    xml_url = COALESCE(NULLIF(p_retorno->>'xml_url',''), xml_url),
    pdf_url = COALESCE(NULLIF(p_retorno->>'pdf_url',''), pdf_url),
    xml_storage_path = COALESCE(NULLIF(p_retorno->>'xml_storage_path',''), xml_storage_path),
    pdf_storage_path = COALESCE(NULLIF(p_retorno->>'pdf_storage_path',''), pdf_storage_path),
    tentativas = CASE WHEN p_evento = 'envio_iniciado' THEN tentativas + 1 ELSE tentativas END,
    proxima_tentativa_em = CASE
      WHEN p_status = 'erro_temporario'
        THEN now() + make_interval(mins => LEAST(360, power(2, LEAST(tentativas + 1, 8))::integer))
      WHEN p_status IN ('na_fila','contingencia') THEN proxima_tentativa_em
      ELSE NULL END,
    lease_ate = CASE WHEN p_status = 'enviando' THEN now() + interval '2 minutes' ELSE NULL END,
    atualizado_em = now()
  WHERE id = v.id RETURNING * INTO v;
  INSERT INTO public.fiscal_documentos_eventos
    (empresa_id, documento_id, tipo_evento, status_anterior, status_novo, mensagem, detalhes, usuario_id)
  VALUES (p_empresa_id, v.id, p_evento, v_anterior, p_status, p_mensagem,
    COALESCE(p_detalhes, '{}'::jsonb), p_usuario_id);
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public.criar_fiscal_documento(uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transicionar_fiscal_documento(uuid,uuid,text,text,text,jsonb,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.criar_fiscal_documento(uuid,jsonb,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.transicionar_fiscal_documento(uuid,uuid,text,text,text,jsonb,uuid,jsonb) TO service_role;
