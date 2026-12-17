-- 123: fundação de Integrações de API por empresa (aditiva/idempotente).
-- Segredos chegam já criptografados pelo backend (enc:v1); nunca texto puro.
-- Sem emissão fiscal real, sem contratação e sem certificado .pfx nesta etapa.
CREATE TABLE IF NOT EXISTS public.empresa_integracoes_api (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  servico text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'configurado',
  ultimo_teste_em timestamptz,
  ultimo_teste_status text,
  ultimo_teste_mensagem text,
  atualizado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, servico)
);
CREATE TABLE IF NOT EXISTS public.empresa_integracoes_api_auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  servico text NOT NULL,
  acao text NOT NULL,
  resultado text NOT NULL,
  detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  usuario_id uuid,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_empresa_integracoes_api_empresa
  ON public.empresa_integracoes_api (empresa_id, servico);
CREATE INDEX IF NOT EXISTS idx_empresa_integracoes_api_auditoria
  ON public.empresa_integracoes_api_auditoria (empresa_id, servico, criado_em DESC);
ALTER TABLE public.empresa_integracoes_api ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_integracoes_api_auditoria ENABLE ROW LEVEL SECURITY;
-- Sem policies públicas: acesso somente backend service_role.

CREATE OR REPLACE FUNCTION public.salvar_empresa_integracao_api(
  p_empresa_id uuid, p_servico text, p_config jsonb, p_usuario_id uuid,
  p_acao text, p_resultado text, p_detalhes jsonb DEFAULT '{}'::jsonb,
  p_status text DEFAULT 'configurado', p_teste_status text DEFAULT NULL,
  p_teste_mensagem text DEFAULT NULL
) RETURNS public.empresa_integracoes_api
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.empresa_integracoes_api;
BEGIN
  INSERT INTO public.empresa_integracoes_api AS atual
    (empresa_id, servico, config, status, ultimo_teste_em, ultimo_teste_status,
     ultimo_teste_mensagem, atualizado_por, atualizado_em)
  VALUES (p_empresa_id, p_servico, p_config, p_status,
    CASE WHEN p_teste_status IS NULL THEN NULL ELSE now() END,
    p_teste_status, p_teste_mensagem, p_usuario_id, now())
  ON CONFLICT (empresa_id, servico) DO UPDATE SET
    config = EXCLUDED.config, status = EXCLUDED.status,
    ultimo_teste_em = COALESCE(EXCLUDED.ultimo_teste_em, atual.ultimo_teste_em),
    ultimo_teste_status = COALESCE(EXCLUDED.ultimo_teste_status, atual.ultimo_teste_status),
    ultimo_teste_mensagem = COALESCE(EXCLUDED.ultimo_teste_mensagem, atual.ultimo_teste_mensagem),
    atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()
  RETURNING * INTO v;
  INSERT INTO public.empresa_integracoes_api_auditoria
    (empresa_id, servico, acao, resultado, detalhes, usuario_id)
  VALUES (p_empresa_id, p_servico, p_acao, p_resultado, COALESCE(p_detalhes, '{}'::jsonb), p_usuario_id);
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.salvar_empresa_integracao_api(uuid,text,jsonb,uuid,text,text,jsonb,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_empresa_integracao_api(uuid,text,jsonb,uuid,text,text,jsonb,text,text,text)
  TO service_role;
