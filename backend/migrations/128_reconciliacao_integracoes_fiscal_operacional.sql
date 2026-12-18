-- 128 (PROPOSTA — NÃO APLICADA): reconciliação aditiva das migrations 123
-- (Integrações de API por empresa) e 126 (fiscal operacional do frete).
--
-- Contexto (auditoria financeira/fiscal 2026-12-17, tarefas A/B): o contrato
-- do repositório é servico/config/status + RPC salvar_frete_fiscal_dados com
-- p_dados jsonb, mas o banco descrito na auditoria tem colunas de primeira
-- classe provedor/ambiente/rotulo/escopo/segredo_hash e RPC por parâmetros.
-- Reaplicar 123/126 NÃO corrige: CREATE TABLE IF NOT EXISTS não adiciona
-- coluna, e CREATE OR REPLACE com assinatura diferente só cria overload.
--
-- Esta migration é compatível com os dois formatos e idempotente:
-- - banco já no contrato do repo: praticamente no-op (colunas/índices/RPCs
--   já existem; só grants e funções são reafirmados);
-- - banco no formato legado: adiciona as colunas do contrato, faz backfill
--   revisado (ver abaixo), cria os uniques que o upsert exige e instala as
--   RPCs do contrato como overload, sem tocar nas funções legadas.
--
-- Regras: sem DROP de coluna, tabela ou função; sem apagar dado; segredo
-- gravado só como hash (segredo_hash) é preservado intacto e NUNCA entra em
-- config — hash é irreversível, o segredo utilizável só volta com reentrada
-- pela tela (status 'requer_reentrada_segredo' até lá). A única relaxação é
-- DROP NOT NULL em coluna legada fora do contrato, sem default, que
-- bloquearia o INSERT do contrato (ex.: rotulo/segredo_hash obrigatórios);
-- nenhum dado é removido e provedor/ambiente/escopo seguem preenchidos por
-- escrita dupla na RPC enquanto as colunas existirem.
--
-- GATES ANTES DE APLICAR (decisão do Jordão): confirmar o número livre
-- (125 não existe no repo; 127 já foi usado em outra frente), rodar a
-- introspecção somente-leitura do inventário PR-A/B (colunas, assinaturas,
-- constraints, grants, volume — sem selecionar valor de segredo), backup,
-- pré/pós-checagem e registro no livro-razão só depois de aplicada.
-- Sem emissão fiscal real, sem cobrança: gates da fundação (124) intactos.
BEGIN;

-- 1) Tabelas: cria só se não existirem (banco sem 123/126). Se existirem no
-- formato legado, nada é recriado; as colunas faltantes entram no passo 2.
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

-- 2) Colunas do contrato que faltarem (formato legado). servico nasce
-- anulável: linha legada sem mapa seguro fica com servico NULL, listada no
-- pós-check, sem apagar nada. Tipos idênticos aos de 123/126.
ALTER TABLE public.empresa_integracoes_api
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS empresa_id uuid,
  ADD COLUMN IF NOT EXISTS servico text,
  ADD COLUMN IF NOT EXISTS config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'configurado',
  ADD COLUMN IF NOT EXISTS ultimo_teste_em timestamptz,
  ADD COLUMN IF NOT EXISTS ultimo_teste_status text,
  ADD COLUMN IF NOT EXISTS ultimo_teste_mensagem text,
  ADD COLUMN IF NOT EXISTS atualizado_por uuid,
  ADD COLUMN IF NOT EXISTS criado_em timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS atualizado_em timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.empresa_integracoes_api_auditoria
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS empresa_id uuid,
  ADD COLUMN IF NOT EXISTS servico text,
  ADD COLUMN IF NOT EXISTS acao text,
  ADD COLUMN IF NOT EXISTS resultado text,
  ADD COLUMN IF NOT EXISTS detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS usuario_id uuid,
  ADD COLUMN IF NOT EXISTS criado_em timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.frete_fiscal_dados
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS empresa_id uuid,
  ADD COLUMN IF NOT EXISTS frete_id uuid,
  ADD COLUMN IF NOT EXISTS tomador jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS remetente jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS destinatario jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS carga jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS origem jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS destino jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS itens jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS impostos jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS codigo_servico text,
  ADD COLUMN IF NOT EXISTS natureza_operacao text,
  ADD COLUMN IF NOT EXISTS responsavel text,
  ADD COLUMN IF NOT EXISTS responsavel_usuario_id uuid,
  ADD COLUMN IF NOT EXISTS atualizado_por uuid,
  ADD COLUMN IF NOT EXISTS criado_em timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS atualizado_em timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.frete_fiscal_dados_eventos
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS empresa_id uuid,
  ADD COLUMN IF NOT EXISTS frete_id uuid,
  ADD COLUMN IF NOT EXISTS tipo_evento text,
  ADD COLUMN IF NOT EXISTS detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS usuario_id uuid,
  ADD COLUMN IF NOT EXISTS criado_em timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.fiscal_pacotes_motorista
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS empresa_id uuid,
  ADD COLUMN IF NOT EXISTS frete_id uuid,
  ADD COLUMN IF NOT EXISTS motorista_id uuid,
  ADD COLUMN IF NOT EXISTS documento_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS canais jsonb NOT NULL DEFAULT '{"app":true}'::jsonb,
  ADD COLUMN IF NOT EXISTS status_entrega jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'enviado',
  ADD COLUMN IF NOT EXISTS enviado_em timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS lido_em timestamptz,
  ADD COLUMN IF NOT EXISTS ciencia_em timestamptz,
  ADD COLUMN IF NOT EXISTS reenvios integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ultimo_erro text,
  ADD COLUMN IF NOT EXISTS criado_por uuid,
  ADD COLUMN IF NOT EXISTS criado_em timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS atualizado_em timestamptz NOT NULL DEFAULT now();

-- 3) Coluna legada fora do contrato, NOT NULL e sem default bloquearia todo
-- INSERT do contrato (a RPC não tem valor para ela). Relaxa só o NOT NULL
-- dessas colunas; dado e coluna permanecem.
DO $$
DECLARE
  alvo record;
  coluna record;
BEGIN
  FOR alvo IN
    SELECT * FROM (VALUES
      ('empresa_integracoes_api', ARRAY['id','empresa_id','servico','config','status','ultimo_teste_em','ultimo_teste_status','ultimo_teste_mensagem','atualizado_por','criado_em','atualizado_em']),
      ('empresa_integracoes_api_auditoria', ARRAY['id','empresa_id','servico','acao','resultado','detalhes','usuario_id','criado_em']),
      ('frete_fiscal_dados', ARRAY['id','empresa_id','frete_id','tomador','remetente','destinatario','carga','origem','destino','itens','impostos','codigo_servico','natureza_operacao','responsavel','responsavel_usuario_id','atualizado_por','criado_em','atualizado_em']),
      ('frete_fiscal_dados_eventos', ARRAY['id','empresa_id','frete_id','tipo_evento','detalhes','usuario_id','criado_em']),
      ('fiscal_pacotes_motorista', ARRAY['id','empresa_id','frete_id','motorista_id','documento_ids','canais','status_entrega','status','enviado_em','lido_em','ciencia_em','reenvios','ultimo_erro','criado_por','criado_em','atualizado_em'])
    ) AS t(tabela, colunas_contrato)
  LOOP
    FOR coluna IN
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = alvo.tabela
        AND is_nullable = 'NO' AND column_default IS NULL
        AND NOT (column_name = ANY (alvo.colunas_contrato))
    LOOP
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL',
                     alvo.tabela, coluna.column_name);
    END LOOP;
  END LOOP;
END $$;

-- 4) Backfill revisado, só onde a coluna legada existir:
-- - servico: apenas quando provedor é exatamente um serviço do catálogo
--   (sem chute tipo 'asaas' -> 'asaas_empresa'; resto fica NULL p/ decisão);
-- - config: só campos públicos provedor/ambiente, sem sobrescrever config
--   existente; rotulo/escopo/segredo_hash NÃO entram em config;
-- - status: linha com segredo só-hash e nenhum segredo utilizável em config
--   fica 'requer_reentrada_segredo' (a tela pede a chave de novo).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'provedor') THEN
    EXECUTE $sql$
      UPDATE public.empresa_integracoes_api SET servico = provedor
      WHERE servico IS NULL AND provedor IN (
        'fiscal_transporte','nfse_nacional','erp_empresa','asaas_empresa',
        'whatsapp_empresa','mapas_rotas','email_empresa','assinatura_digital',
        'rastreamento_telemetria','push_app','ia_voz')
    $sql$;
    EXECUTE $sql$
      UPDATE public.empresa_integracoes_api
      SET config = jsonb_build_object('provedor', provedor) || config
      WHERE provedor IS NOT NULL AND NOT (config ? 'provedor')
    $sql$;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'ambiente') THEN
    EXECUTE $sql$
      UPDATE public.empresa_integracoes_api
      SET config = jsonb_build_object('ambiente', ambiente) || config
      WHERE ambiente IS NOT NULL AND NOT (config ? 'ambiente')
    $sql$;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'segredo_hash') THEN
    EXECUTE $sql$
      UPDATE public.empresa_integracoes_api
      SET status = 'requer_reentrada_segredo'
      WHERE segredo_hash IS NOT NULL
        AND NOT (config ?| ARRAY['api_key','token','webhook_secret'])
    $sql$;
  END IF;
END $$;

-- 5) Uniques que o upsert do contrato exige. Duplicidade pré-existente
-- (ex.: homologação x produção como linhas separadas) aborta a migration
-- inteira com mensagem clara: decidir o modelo antes, nunca apagar linha.
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.empresa_integracoes_api
    WHERE servico IS NOT NULL
    GROUP BY empresa_id, servico HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'reconciliacao_128_duplicidades_integracoes: % grupo(s) (empresa_id, servico) duplicado(s); resolver manualmente antes de aplicar', n;
  END IF;
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.frete_fiscal_dados
    WHERE empresa_id IS NOT NULL AND frete_id IS NOT NULL
    GROUP BY empresa_id, frete_id HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'reconciliacao_128_duplicidades_frete_fiscal: % grupo(s) (empresa_id, frete_id) duplicado(s); resolver manualmente antes de aplicar', n;
  END IF;
END $$;
-- Só cria o unique se já não houver um equivalente (a constraint da 123/126
-- já serve de árbitro do ON CONFLICT; índice duplicado é ruído).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname = 'public'
                   AND tablename = 'empresa_integracoes_api'
                   AND indexdef LIKE 'CREATE UNIQUE INDEX%USING btree (empresa_id, servico)%'
                   AND indexdef NOT LIKE '% WHERE %') THEN
    CREATE UNIQUE INDEX uq_empresa_integracoes_api_empresa_servico
      ON public.empresa_integracoes_api (empresa_id, servico);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname = 'public'
                   AND tablename = 'frete_fiscal_dados'
                   AND indexdef LIKE 'CREATE UNIQUE INDEX%USING btree (empresa_id, frete_id)%'
                   AND indexdef NOT LIKE '% WHERE %') THEN
    CREATE UNIQUE INDEX uq_frete_fiscal_dados_empresa_frete
      ON public.frete_fiscal_dados (empresa_id, frete_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_empresa_integracoes_api_empresa
  ON public.empresa_integracoes_api (empresa_id, servico);
CREATE INDEX IF NOT EXISTS idx_empresa_integracoes_api_auditoria
  ON public.empresa_integracoes_api_auditoria (empresa_id, servico, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_frete_fiscal_dados_empresa
  ON public.frete_fiscal_dados (empresa_id, atualizado_em DESC);
CREATE INDEX IF NOT EXISTS idx_frete_fiscal_eventos_frete
  ON public.frete_fiscal_dados_eventos (empresa_id, frete_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_fiscal_pacotes_frete
  ON public.fiscal_pacotes_motorista (empresa_id, frete_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_fiscal_pacotes_motorista
  ON public.fiscal_pacotes_motorista (motorista_id, criado_em DESC);

-- 6) RLS fechada e grants explícitos de service_role (a 123 não concedia
-- grants de tabela; sem eles a leitura direta depende de default privileges).
ALTER TABLE public.empresa_integracoes_api ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_integracoes_api_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.frete_fiscal_dados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.frete_fiscal_dados_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_pacotes_motorista ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.empresa_integracoes_api,
  public.empresa_integracoes_api_auditoria, public.frete_fiscal_dados,
  public.frete_fiscal_dados_eventos, public.fiscal_pacotes_motorista
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.empresa_integracoes_api,
  public.frete_fiscal_dados, public.fiscal_pacotes_motorista TO service_role;
GRANT SELECT, INSERT ON TABLE public.empresa_integracoes_api_auditoria,
  public.frete_fiscal_dados_eventos TO service_role;

-- 7) RPC do contrato 123 (overload coexiste com eventual função legada de
-- outra assinatura). Escrita dupla temporária: se as colunas legadas
-- provedor/ambiente/escopo existirem, são sincronizadas a partir do
-- contrato; rotulo/segredo_hash nunca são tocados.
CREATE OR REPLACE FUNCTION public.salvar_empresa_integracao_api(
  p_empresa_id uuid, p_servico text, p_config jsonb, p_usuario_id uuid,
  p_acao text, p_resultado text, p_detalhes jsonb DEFAULT '{}'::jsonb,
  p_status text DEFAULT 'configurado', p_teste_status text DEFAULT NULL,
  p_teste_mensagem text DEFAULT NULL
) RETURNS public.empresa_integracoes_api
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v public.empresa_integracoes_api;
  v_config jsonb := COALESCE(p_config, '{}'::jsonb);
BEGIN
  IF p_servico IS NULL OR btrim(p_servico) = '' THEN
    RAISE EXCEPTION 'servico_obrigatorio';
  END IF;
  IF jsonb_typeof(v_config) <> 'object' THEN
    RAISE EXCEPTION 'config_invalida';
  END IF;
  INSERT INTO public.empresa_integracoes_api AS atual
    (empresa_id, servico, config, status, ultimo_teste_em, ultimo_teste_status,
     ultimo_teste_mensagem, atualizado_por, atualizado_em)
  VALUES (p_empresa_id, p_servico, v_config, COALESCE(p_status, 'configurado'),
    CASE WHEN p_teste_status IS NULL THEN NULL ELSE now() END,
    p_teste_status, p_teste_mensagem, p_usuario_id, now())
  ON CONFLICT (empresa_id, servico) DO UPDATE SET
    config = EXCLUDED.config, status = EXCLUDED.status,
    ultimo_teste_em = COALESCE(EXCLUDED.ultimo_teste_em, atual.ultimo_teste_em),
    ultimo_teste_status = COALESCE(EXCLUDED.ultimo_teste_status, atual.ultimo_teste_status),
    ultimo_teste_mensagem = COALESCE(EXCLUDED.ultimo_teste_mensagem, atual.ultimo_teste_mensagem),
    atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()
  RETURNING * INTO v;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'provedor') THEN
    EXECUTE 'UPDATE public.empresa_integracoes_api
             SET provedor = COALESCE($1 ->> ''provedor'', $2) WHERE id = $3'
      USING v_config, p_servico, v.id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'ambiente') THEN
    EXECUTE 'UPDATE public.empresa_integracoes_api
             SET ambiente = COALESCE($1 ->> ''ambiente'', ambiente) WHERE id = $2'
      USING v_config, v.id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'empresa_integracoes_api'
               AND column_name = 'escopo') THEN
    EXECUTE 'UPDATE public.empresa_integracoes_api SET escopo = $1 WHERE id = $2'
      USING (CASE p_servico
               WHEN 'mapas_rotas' THEN 'empresa_ou_plataforma'
               WHEN 'email_empresa' THEN 'empresa_ou_plataforma'
               WHEN 'assinatura_digital' THEN 'empresa_ou_plataforma'
               WHEN 'push_app' THEN 'plataforma'
               WHEN 'ia_voz' THEN 'plataforma'
               ELSE 'empresa' END), v.id;
  END IF;
  INSERT INTO public.empresa_integracoes_api_auditoria
    (empresa_id, servico, acao, resultado, detalhes, usuario_id)
  VALUES (p_empresa_id, p_servico, p_acao, p_resultado,
          COALESCE(p_detalhes, '{}'::jsonb), p_usuario_id);
  IF v.id IS NOT NULL THEN
    SELECT * INTO v FROM public.empresa_integracoes_api WHERE id = v.id;
  END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.salvar_empresa_integracao_api(uuid,text,jsonb,uuid,text,text,jsonb,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_empresa_integracao_api(uuid,text,jsonb,uuid,text,text,jsonb,text,text,text)
  TO service_role;

-- 8) RPC do contrato 126: overload com p_dados jsonb, sem tocar na eventual
-- função legada por parâmetros individuais. PostgREST resolve pelo nome dos
-- argumentos; sem defaults para não criar ambiguidade de resolução.
CREATE OR REPLACE FUNCTION public.salvar_frete_fiscal_dados(
  p_empresa_id uuid, p_frete_id uuid, p_dados jsonb, p_usuario_id uuid
) RETURNS public.frete_fiscal_dados
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v public.frete_fiscal_dados;
  v_dados jsonb := COALESCE(p_dados, '{}'::jsonb);
BEGIN
  IF jsonb_typeof(v_dados) <> 'object' THEN
    RAISE EXCEPTION 'dados_fiscais_invalidos';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fretes
                 WHERE id = p_frete_id AND empresa_id = p_empresa_id) THEN
    RAISE EXCEPTION 'frete_nao_encontrado';
  END IF;
  INSERT INTO public.frete_fiscal_dados (
    empresa_id, frete_id, tomador, remetente, destinatario, carga, origem, destino,
    itens, impostos, codigo_servico, natureza_operacao, responsavel,
    responsavel_usuario_id, atualizado_por)
  VALUES (
    p_empresa_id, p_frete_id,
    COALESCE(v_dados->'tomador','{}'::jsonb), COALESCE(v_dados->'remetente','{}'::jsonb),
    COALESCE(v_dados->'destinatario','{}'::jsonb), COALESCE(v_dados->'carga','{}'::jsonb),
    COALESCE(v_dados->'origem','{}'::jsonb), COALESCE(v_dados->'destino','{}'::jsonb),
    COALESCE(v_dados->'itens','[]'::jsonb), COALESCE(v_dados->'impostos','{}'::jsonb),
    NULLIF(v_dados->>'codigo_servico',''), NULLIF(v_dados->>'natureza_operacao',''),
    NULLIF(v_dados->>'responsavel',''),
    CASE WHEN v_dados->>'responsavel_usuario_id'
              ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         THEN (v_dados->>'responsavel_usuario_id')::uuid ELSE NULL END,
    p_usuario_id)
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
REVOKE ALL ON FUNCTION public.salvar_frete_fiscal_dados(uuid,uuid,jsonb,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_frete_fiscal_dados(uuid,uuid,jsonb,uuid)
  TO service_role;

-- 9) PostgREST recarrega o cache de schema (novas colunas/overloads).
NOTIFY pgrst, 'reload schema';

COMMIT;

-- Pós-check (somente leitura, rodar depois e anexar à auditoria):
-- select count(*) as linhas_sem_servico from public.empresa_integracoes_api
--   where servico is null;
-- select status, count(*) from public.empresa_integracoes_api group by status;
-- select proname, pg_get_function_identity_arguments(oid) from pg_proc
--   where pronamespace = 'public'::regnamespace
--     and proname in ('salvar_empresa_integracao_api','salvar_frete_fiscal_dados');
