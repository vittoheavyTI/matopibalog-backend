-- 126: página operacional fiscal ligada ao frete (aditiva/idempotente).
-- Completa o modelo de dados fiscal do frete (tomador, carga, origem/destino,
-- itens e impostos) sem alterar fretes nem fiscal_documentos (124).
-- Sem emissão real: gates da fundação (124) continuam valendo.
CREATE TABLE IF NOT EXISTS public.frete_fiscal_dados (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  frete_id uuid NOT NULL REFERENCES public.fretes(id),
  tomador jsonb NOT NULL DEFAULT '{}'::jsonb,
  remetente jsonb NOT NULL DEFAULT '{}'::jsonb,
  destinatario jsonb NOT NULL DEFAULT '{}'::jsonb,
  carga jsonb NOT NULL DEFAULT '{}'::jsonb,
  origem jsonb NOT NULL DEFAULT '{}'::jsonb,
  destino jsonb NOT NULL DEFAULT '{}'::jsonb,
  itens jsonb NOT NULL DEFAULT '[]'::jsonb,
  impostos jsonb NOT NULL DEFAULT '{}'::jsonb,
  codigo_servico text,
  natureza_operacao text,
  responsavel text,
  responsavel_usuario_id uuid,
  atualizado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, frete_id)
);
CREATE TABLE IF NOT EXISTS public.frete_fiscal_dados_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  frete_id uuid NOT NULL REFERENCES public.fretes(id),
  tipo_evento text NOT NULL,
  detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  usuario_id uuid,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_frete_fiscal_dados_empresa
  ON public.frete_fiscal_dados (empresa_id, atualizado_em DESC);
CREATE INDEX IF NOT EXISTS idx_frete_fiscal_eventos_frete
  ON public.frete_fiscal_dados_eventos (empresa_id, frete_id, criado_em);
ALTER TABLE public.frete_fiscal_dados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.frete_fiscal_dados_eventos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.frete_fiscal_dados, public.frete_fiscal_dados_eventos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.frete_fiscal_dados TO service_role;
GRANT SELECT, INSERT ON TABLE public.frete_fiscal_dados_eventos TO service_role;

CREATE OR REPLACE FUNCTION public.salvar_frete_fiscal_dados(
  p_empresa_id uuid, p_frete_id uuid, p_dados jsonb, p_usuario_id uuid
) RETURNS public.frete_fiscal_dados
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.frete_fiscal_dados;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.fretes WHERE id = p_frete_id AND empresa_id = p_empresa_id) THEN
    RAISE EXCEPTION 'frete_nao_encontrado';
  END IF;
  INSERT INTO public.frete_fiscal_dados (
    empresa_id, frete_id, tomador, remetente, destinatario, carga, origem, destino,
    itens, impostos, codigo_servico, natureza_operacao, responsavel,
    responsavel_usuario_id, atualizado_por)
  VALUES (
    p_empresa_id, p_frete_id,
    COALESCE(p_dados->'tomador','{}'::jsonb), COALESCE(p_dados->'remetente','{}'::jsonb),
    COALESCE(p_dados->'destinatario','{}'::jsonb), COALESCE(p_dados->'carga','{}'::jsonb),
    COALESCE(p_dados->'origem','{}'::jsonb), COALESCE(p_dados->'destino','{}'::jsonb),
    COALESCE(p_dados->'itens','[]'::jsonb), COALESCE(p_dados->'impostos','{}'::jsonb),
    NULLIF(p_dados->>'codigo_servico',''), NULLIF(p_dados->>'natureza_operacao',''),
    NULLIF(p_dados->>'responsavel',''),
    NULLIF(p_dados->>'responsavel_usuario_id','')::uuid, p_usuario_id)
  ON CONFLICT (empresa_id, frete_id) DO UPDATE SET
    tomador = EXCLUDED.tomador, remetente = EXCLUDED.remetente,
    destinatario = EXCLUDED.destinatario, carga = EXCLUDED.carga,
    origem = EXCLUDED.origem, destino = EXCLUDED.destino,
    itens = EXCLUDED.itens, impostos = EXCLUDED.impostos,
    codigo_servico = EXCLUDED.codigo_servico,
    natureza_operacao = EXCLUDED.natureza_operacao,
    responsavel = EXCLUDED.responsavel,
    responsavel_usuario_id = EXCLUDED.responsavel_usuario_id,
    atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()
  RETURNING * INTO v;
  INSERT INTO public.frete_fiscal_dados_eventos
    (empresa_id, frete_id, tipo_evento, detalhes, usuario_id)
  VALUES (p_empresa_id, p_frete_id, 'dados_salvos',
    jsonb_build_object('responsavel', v.responsavel), p_usuario_id);
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.salvar_frete_fiscal_dados(uuid,uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_frete_fiscal_dados(uuid,uuid,jsonb,uuid) TO service_role;

-- Pacote de documentos do frete ao motorista: um envio só, com status de
-- entrega/leitura/ciência e canais opcionais registrados com honestidade.
CREATE TABLE IF NOT EXISTS public.fiscal_pacotes_motorista (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  frete_id uuid NOT NULL REFERENCES public.fretes(id),
  motorista_id uuid NOT NULL,
  documento_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  canais jsonb NOT NULL DEFAULT '{"app":true}'::jsonb,
  status_entrega jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'enviado' CHECK (status IN ('enviado','lido','ciencia','falha')),
  enviado_em timestamptz NOT NULL DEFAULT now(),
  lido_em timestamptz,
  ciencia_em timestamptz,
  reenvios integer NOT NULL DEFAULT 0,
  ultimo_erro text,
  criado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fiscal_pacotes_frete
  ON public.fiscal_pacotes_motorista (empresa_id, frete_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_fiscal_pacotes_motorista
  ON public.fiscal_pacotes_motorista (motorista_id, criado_em DESC);
ALTER TABLE public.fiscal_pacotes_motorista ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fiscal_pacotes_motorista FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.fiscal_pacotes_motorista TO service_role;
