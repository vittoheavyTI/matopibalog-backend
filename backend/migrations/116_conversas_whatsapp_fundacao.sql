-- 116: Conversas WhatsApp/Teams (fundacao fechada por padrao).
-- Servico extra por empresa, suporte separado, campanhas internas com
-- opt-in/opt-out. Nenhum canal nasce conectado, nenhum numero e conectado
-- e nenhum disparo e habilitado por esta migration. Sessao QR/segredo do
-- conector NAO fica nestas tabelas: apenas referencia opaca e estado.
-- Aplicacao manual no SQL Editor, apos pre-checagem; registrar no
-- docs/MIGRATIONS_APLICADAS.md. Nao reaplicar migrations anteriores.

ALTER TABLE public.empresas
  ADD COLUMN IF NOT EXISTS canal_preferido TEXT NULL
    CHECK (canal_preferido IS NULL OR canal_preferido IN ('whatsapp','teams','email'));
ALTER TABLE public.usuarios
  ADD COLUMN IF NOT EXISTS canal_preferido TEXT NULL
    CHECK (canal_preferido IS NULL OR canal_preferido IN ('whatsapp','teams','email')),
  ADD COLUMN IF NOT EXISTS whatsapp_confirmado BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS conversas_consentimento_em TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS conversas_optout_em TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS teams_upn TEXT NULL;

INSERT INTO public.funcionalidades
  (codigo,nome,descricao_publica,descricao_interna,categoria,modulo,status_ciclo_vida,modelo_cobranca,ativo,visivel_publicamente,plataformas,ordem_exibicao)
VALUES
  ('conversas_whatsapp','Conversas WhatsApp','Comunicacao operacional por WhatsApp dentro da plataforma.','Servico extra por empresa; suporte e campanhas separados; conector QR isolado.','comunicacao','conversas','em_desenvolvimento','adicional',true,false,ARRAY['web'],900)
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO public.plano_funcionalidades (plano_id,funcionalidade_id,disponibilidade,exibir_no_card,ordem_exibicao)
SELECT p.id,f.id,'indisponivel',false,900 FROM public.planos p
CROSS JOIN public.funcionalidades f WHERE f.codigo='conversas_whatsapp'
ON CONFLICT (plano_id,funcionalidade_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.conversa_servico_empresa (
  empresa_id UUID PRIMARY KEY REFERENCES public.empresas(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'nao_contratado' CHECK (status IN ('nao_contratado','teste','ativo','suspenso')),
  limite_usuarios INTEGER NOT NULL DEFAULT 0 CHECK (limite_usuarios>=0),
  limite_numeros INTEGER NOT NULL DEFAULT 0 CHECK (limite_numeros>=0),
  limite_mensagens_dia INTEGER NOT NULL DEFAULT 0 CHECK (limite_mensagens_dia>=0),
  vigencia_inicio TIMESTAMPTZ NULL, vigencia_fim TIMESTAMPTZ NULL,
  motivo TEXT NULL, ativado_por UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.conversa_canais (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  escopo TEXT NOT NULL CHECK (escopo IN ('suporte','empresa','campanha')),
  empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'desconectado'
    CHECK (status IN ('desconectado','conectando','conectado','restrito','erro')),
  numero_mascarado TEXT NULL, numero_hash TEXT NULL, sessao_ref TEXT NULL,
  ultimo_erro TEXT NULL, conectado_em TIMESTAMPTZ NULL, desconectado_em TIMESTAMPTZ NULL,
  criado_por UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((escopo='empresa' AND empresa_id IS NOT NULL) OR (escopo<>'empresa' AND empresa_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS conversa_canais_suporte_unico ON public.conversa_canais(escopo) WHERE escopo IN ('suporte','campanha');
CREATE INDEX IF NOT EXISTS conversa_canais_empresa_idx ON public.conversa_canais(empresa_id,status);
CREATE TABLE IF NOT EXISTS public.conversas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  escopo TEXT NOT NULL CHECK (escopo IN ('suporte','empresa')),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  canal_id UUID NULL REFERENCES public.conversa_canais(id) ON DELETE SET NULL,
  contato_usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  contato_motorista_id UUID NULL, contato_nome TEXT NULL,
  telefone_mascarado TEXT NULL, telefone_hash TEXT NULL,
  ticket_id UUID NULL REFERENCES public.support_tickets(id) ON DELETE SET NULL,
  responsavel_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','aguardando','encerrada','quarentena')),
  canal_preferido TEXT NULL CHECK (canal_preferido IS NULL OR canal_preferido IN ('whatsapp','teams','email')),
  nao_lidas INTEGER NOT NULL DEFAULT 0 CHECK (nao_lidas>=0),
  ultima_mensagem_em TIMESTAMPTZ NULL, retencao_ate TIMESTAMPTZ NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversas_empresa_status_idx ON public.conversas(empresa_id,escopo,status,atualizado_em DESC);
CREATE INDEX IF NOT EXISTS conversas_ticket_idx ON public.conversas(ticket_id) WHERE ticket_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS conversas_ticket_escopo_unica ON public.conversas(ticket_id,escopo) WHERE ticket_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.conversa_mensagens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversa_id UUID NOT NULL REFERENCES public.conversas(id) ON DELETE CASCADE,
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  direcao TEXT NOT NULL CHECK (direcao IN ('entrada','saida','interna','sistema')),
  tipo TEXT NOT NULL DEFAULT 'texto' CHECK (tipo IN ('texto','imagem','audio','documento','card','nota')),
  corpo TEXT NULL, metadados JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'registrada' CHECK (status IN ('registrada','enfileirada','enviando','enviada','entregue','lida','falhou','bloqueada')),
  autor_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  idempotency_key TEXT NULL, external_id TEXT NULL, erro TEXT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversa_mensagens_conversa_idx ON public.conversa_mensagens(conversa_id,criado_em);
CREATE UNIQUE INDEX IF NOT EXISTS conversa_mensagens_idempotency_idx ON public.conversa_mensagens(empresa_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS conversa_mensagens_external_idx ON public.conversa_mensagens(external_id) WHERE external_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.conversa_eventos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  conversa_id UUID NULL REFERENCES public.conversas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL, ator_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  detalhe JSONB NOT NULL DEFAULT '{}'::jsonb, criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.conversa_optouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id UUID NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  telefone_hash TEXT NULL, escopo TEXT NOT NULL DEFAULT 'campanhas' CHECK (escopo IN ('campanhas','conversas','tudo')),
  motivo TEXT NULL, criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversa_optouts_idx ON public.conversa_optouts(empresa_id,usuario_id,telefone_hash,escopo);
CREATE TABLE IF NOT EXISTS public.conversa_campanhas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), nome TEXT NOT NULL, titulo TEXT NULL, corpo TEXT NOT NULL,
  card JSONB NOT NULL DEFAULT '{}'::jsonb, segmento JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','aguardando_aprovacao','aprovada','agendada','enviando','pausada','concluida','cancelada','bloqueada')),
  agendada_para TIMESTAMPTZ NULL, limite_dia INTEGER NOT NULL DEFAULT 0 CHECK (limite_dia>=0),
  intervalo_segundos INTEGER NOT NULL DEFAULT 60 CHECK (intervalo_segundos>=10),
  criada_por UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  aprovada_por UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL, aprovada_em TIMESTAMPTZ NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.conversa_campanha_destinatarios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campanha_id UUID NOT NULL REFERENCES public.conversa_campanhas(id) ON DELETE CASCADE,
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  usuario_id UUID NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  telefone_mascarado TEXT NULL, telefone_hash TEXT NULL,
  status TEXT NOT NULL DEFAULT 'elegivel' CHECK (status IN ('elegivel','bloqueado_optout','bloqueado_sem_consentimento','enfileirado','enviado','entregue','lido','respondeu','falhou','pausado')),
  idempotency_key TEXT NOT NULL, agendado_para TIMESTAMPTZ NULL, enviado_em TIMESTAMPTZ NULL, erro TEXT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(), atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(campanha_id,empresa_id,usuario_id), UNIQUE(idempotency_key)
);
ALTER TABLE public.conversa_servico_empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_canais ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_mensagens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_optouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_campanhas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversa_campanha_destinatarios ENABLE ROW LEVEL SECURITY;


-- Permissoes baseline: Administrador/Gestor da empresa recebem
-- conversations.view/manage (entitlement conversas_whatsapp continua
-- fail-closed sem servico ativo); Analista recebe conversations.support.
-- Recria a RPC de baseline com todas as chaves vigentes e backfill
-- ON CONFLICT DO NOTHING, preservando edicao da empresa.
CREATE OR REPLACE FUNCTION public.ensure_baseline_template_permissions_for_empresa(p_empresa_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $baseline$
BEGIN
  IF p_empresa_id IS NULL THEN RAISE EXCEPTION 'empresa_id_nulo'; END IF;
  INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
  SELECT t.id, v.permission_key, true
  FROM public.permission_templates t
  JOIN (VALUES
    ('administrador', 'company.settings.view'),
    ('administrador', 'company.settings.manage'),
    ('administrador', 'users.view'),
    ('administrador', 'users.manage'),
    ('administrador', 'permissions.manage'),
    ('administrador', 'freight.view'),
    ('administrador', 'freight.create'),
    ('administrador', 'freight.manage'),
    ('administrador', 'freight.finish'),
    ('administrador', 'launch.view'),
    ('administrador', 'launch.create'),
    ('administrador', 'launch.approve'),
    ('administrador', 'launch.reject'),
    ('administrador', 'launch.cancel'),
    ('administrador', 'documents.view'),
    ('administrador', 'documents.manage'),
    ('administrador', 'drivers.view'),
    ('administrador', 'drivers.manage'),
    ('administrador', 'fleet.view'),
    ('administrador', 'fleet.manage'),
    ('administrador', 'fleet.delete'),
    ('administrador', 'pendencias.sla.manage'),
    ('administrador', 'campaign.view'),
    ('administrador', 'campaign.create'),
    ('administrador', 'campaign.plan'),
    ('administrador', 'campaign.approve'),
    ('administrador', 'campaign.manage'),
    ('administrador', 'campaign.dispatch'),
    ('administrador', 'finance.operational.view'),
    ('administrador', 'finance.operational.manage'),
    ('administrador', 'finance.tax.view'),
    ('administrador', 'finance.tax.manage'),
    ('administrador', 'finance.saas.view'),
    ('administrador', 'reports.operational.view'),
    ('administrador', 'reports.financial.view'),
    ('administrador', 'audit.view'),
    ('administrador', 'estrutura_operacional.gerenciar'),
    ('administrador', 'integracoes_erp.gerenciar'),
    ('administrador', 'acesso_corporativo_sso.gerenciar'),
    ('administrador', 'partner_network.view'),
    ('administrador', 'partner_network.manage'),
    ('administrador', 'partner_network.share'),
    ('administrador', 'partner_network.respond'),
    ('administrador', 'shipper_portal.manage'),
    ('administrador', 'shipper_portal.requests.review'),
    ('administrador', 'shipper_portal.documents.share'),
    ('administrador', 'conversations.view'),
    ('administrador', 'conversations.manage'),
    ('gestor', 'company.settings.view'),
    ('gestor', 'company.settings.manage'),
    ('gestor', 'users.view'),
    ('gestor', 'users.manage'),
    ('gestor', 'permissions.manage'),
    ('gestor', 'freight.view'),
    ('gestor', 'freight.create'),
    ('gestor', 'freight.manage'),
    ('gestor', 'freight.finish'),
    ('gestor', 'launch.view'),
    ('gestor', 'launch.create'),
    ('gestor', 'launch.approve'),
    ('gestor', 'launch.reject'),
    ('gestor', 'launch.cancel'),
    ('gestor', 'documents.view'),
    ('gestor', 'documents.manage'),
    ('gestor', 'drivers.view'),
    ('gestor', 'drivers.manage'),
    ('gestor', 'fleet.view'),
    ('gestor', 'fleet.manage'),
    ('gestor', 'fleet.delete'),
    ('gestor', 'pendencias.sla.manage'),
    ('gestor', 'campaign.view'),
    ('gestor', 'campaign.create'),
    ('gestor', 'campaign.plan'),
    ('gestor', 'campaign.approve'),
    ('gestor', 'campaign.manage'),
    ('gestor', 'campaign.dispatch'),
    ('gestor', 'finance.operational.view'),
    ('gestor', 'finance.operational.manage'),
    ('gestor', 'finance.tax.view'),
    ('gestor', 'finance.tax.manage'),
    ('gestor', 'finance.saas.view'),
    ('gestor', 'reports.operational.view'),
    ('gestor', 'reports.financial.view'),
    ('gestor', 'audit.view'),
    ('gestor', 'estrutura_operacional.gerenciar'),
    ('gestor', 'integracoes_erp.gerenciar'),
    ('gestor', 'acesso_corporativo_sso.gerenciar'),
    ('gestor', 'partner_network.view'),
    ('gestor', 'partner_network.manage'),
    ('gestor', 'partner_network.share'),
    ('gestor', 'partner_network.respond'),
    ('gestor', 'shipper_portal.manage'),
    ('gestor', 'shipper_portal.requests.review'),
    ('gestor', 'shipper_portal.documents.share'),
    ('gestor', 'conversations.view'),
    ('gestor', 'conversations.manage'),
    ('operador', 'company.settings.view'),
    ('operador', 'freight.view'),
    ('operador', 'freight.create'),
    ('operador', 'freight.manage'),
    ('operador', 'launch.view'),
    ('operador', 'launch.create'),
    ('operador', 'documents.view'),
    ('operador', 'documents.manage'),
    ('operador', 'drivers.view'),
    ('operador', 'campaign.view'),
    ('operador', 'campaign.create'),
    ('operador', 'campaign.plan'),
    ('operador', 'reports.operational.view'),
    ('gerente_frota', 'company.settings.view'),
    ('gerente_frota', 'freight.view'),
    ('gerente_frota', 'freight.create'),
    ('gerente_frota', 'freight.manage'),
    ('gerente_frota', 'freight.finish'),
    ('gerente_frota', 'launch.view'),
    ('gerente_frota', 'launch.create'),
    ('gerente_frota', 'launch.approve'),
    ('gerente_frota', 'launch.reject'),
    ('gerente_frota', 'launch.cancel'),
    ('gerente_frota', 'documents.view'),
    ('gerente_frota', 'documents.manage'),
    ('gerente_frota', 'drivers.view'),
    ('gerente_frota', 'drivers.manage'),
    ('gerente_frota', 'fleet.view'),
    ('gerente_frota', 'fleet.manage'),
    ('gerente_frota', 'fleet.delete'),
    ('gerente_frota', 'pendencias.sla.manage'),
    ('gerente_frota', 'campaign.view'),
    ('gerente_frota', 'campaign.create'),
    ('gerente_frota', 'campaign.plan'),
    ('gerente_frota', 'campaign.approve'),
    ('gerente_frota', 'campaign.manage'),
    ('gerente_frota', 'campaign.dispatch'),
    ('gerente_frota', 'reports.operational.view'),
    ('gerente_frota', 'audit.view'),
    ('gerente_frota', 'partner_network.view'),
    ('gerente_frota', 'partner_network.manage'),
    ('gerente_frota', 'partner_network.share'),
    ('gerente_frota', 'partner_network.respond'),
    ('gerente_frota', 'shipper_portal.requests.review'),
    ('gerente_frota', 'shipper_portal.documents.share'),
    ('gerente_filial', 'company.settings.view'),
    ('gerente_filial', 'freight.view'),
    ('gerente_filial', 'freight.create'),
    ('gerente_filial', 'freight.manage'),
    ('gerente_filial', 'freight.finish'),
    ('gerente_filial', 'launch.view'),
    ('gerente_filial', 'launch.create'),
    ('gerente_filial', 'launch.approve'),
    ('gerente_filial', 'launch.reject'),
    ('gerente_filial', 'launch.cancel'),
    ('gerente_filial', 'documents.view'),
    ('gerente_filial', 'documents.manage'),
    ('gerente_filial', 'drivers.view'),
    ('gerente_filial', 'drivers.manage'),
    ('gerente_filial', 'fleet.view'),
    ('gerente_filial', 'fleet.manage'),
    ('gerente_filial', 'fleet.delete'),
    ('gerente_filial', 'pendencias.sla.manage'),
    ('gerente_filial', 'campaign.view'),
    ('gerente_filial', 'campaign.create'),
    ('gerente_filial', 'campaign.plan'),
    ('gerente_filial', 'campaign.approve'),
    ('gerente_filial', 'campaign.manage'),
    ('gerente_filial', 'campaign.dispatch'),
    ('gerente_filial', 'reports.operational.view'),
    ('gerente_filial', 'audit.view'),
    ('gerente_filial', 'partner_network.view'),
    ('gerente_filial', 'partner_network.manage'),
    ('gerente_filial', 'partner_network.share'),
    ('gerente_filial', 'partner_network.respond'),
    ('gerente_filial', 'shipper_portal.requests.review'),
    ('gerente_filial', 'shipper_portal.documents.share'),
    ('gerente_regional', 'company.settings.view'),
    ('gerente_regional', 'freight.view'),
    ('gerente_regional', 'freight.create'),
    ('gerente_regional', 'freight.manage'),
    ('gerente_regional', 'freight.finish'),
    ('gerente_regional', 'launch.view'),
    ('gerente_regional', 'launch.create'),
    ('gerente_regional', 'launch.approve'),
    ('gerente_regional', 'launch.reject'),
    ('gerente_regional', 'launch.cancel'),
    ('gerente_regional', 'documents.view'),
    ('gerente_regional', 'documents.manage'),
    ('gerente_regional', 'drivers.view'),
    ('gerente_regional', 'drivers.manage'),
    ('gerente_regional', 'fleet.view'),
    ('gerente_regional', 'fleet.manage'),
    ('gerente_regional', 'fleet.delete'),
    ('gerente_regional', 'pendencias.sla.manage'),
    ('gerente_regional', 'campaign.view'),
    ('gerente_regional', 'campaign.create'),
    ('gerente_regional', 'campaign.plan'),
    ('gerente_regional', 'campaign.approve'),
    ('gerente_regional', 'campaign.manage'),
    ('gerente_regional', 'campaign.dispatch'),
    ('gerente_regional', 'reports.operational.view'),
    ('gerente_regional', 'audit.view'),
    ('gerente_regional', 'partner_network.view'),
    ('gerente_regional', 'partner_network.manage'),
    ('gerente_regional', 'partner_network.share'),
    ('gerente_regional', 'partner_network.respond'),
    ('gerente_regional', 'shipper_portal.requests.review'),
    ('gerente_regional', 'shipper_portal.documents.share'),
    ('gerente_nacional', 'company.settings.view'),
    ('gerente_nacional', 'freight.view'),
    ('gerente_nacional', 'freight.create'),
    ('gerente_nacional', 'freight.manage'),
    ('gerente_nacional', 'freight.finish'),
    ('gerente_nacional', 'launch.view'),
    ('gerente_nacional', 'launch.create'),
    ('gerente_nacional', 'launch.approve'),
    ('gerente_nacional', 'launch.reject'),
    ('gerente_nacional', 'launch.cancel'),
    ('gerente_nacional', 'documents.view'),
    ('gerente_nacional', 'documents.manage'),
    ('gerente_nacional', 'drivers.view'),
    ('gerente_nacional', 'drivers.manage'),
    ('gerente_nacional', 'fleet.view'),
    ('gerente_nacional', 'fleet.manage'),
    ('gerente_nacional', 'fleet.delete'),
    ('gerente_nacional', 'pendencias.sla.manage'),
    ('gerente_nacional', 'campaign.view'),
    ('gerente_nacional', 'campaign.create'),
    ('gerente_nacional', 'campaign.plan'),
    ('gerente_nacional', 'campaign.approve'),
    ('gerente_nacional', 'campaign.manage'),
    ('gerente_nacional', 'campaign.dispatch'),
    ('gerente_nacional', 'reports.operational.view'),
    ('gerente_nacional', 'audit.view'),
    ('gerente_nacional', 'partner_network.view'),
    ('gerente_nacional', 'partner_network.manage'),
    ('gerente_nacional', 'partner_network.share'),
    ('gerente_nacional', 'partner_network.respond'),
    ('gerente_nacional', 'shipper_portal.requests.review'),
    ('gerente_nacional', 'shipper_portal.documents.share'),
    ('financeiro', 'company.settings.view'),
    ('financeiro', 'freight.view'),
    ('financeiro', 'launch.view'),
    ('financeiro', 'documents.view'),
    ('financeiro', 'drivers.view'),
    ('financeiro', 'finance.operational.view'),
    ('financeiro', 'finance.operational.manage'),
    ('financeiro', 'finance.tax.view'),
    ('financeiro', 'finance.tax.manage'),
    ('financeiro', 'finance.saas.view'),
    ('financeiro', 'reports.operational.view'),
    ('financeiro', 'reports.financial.view'),
    ('embarcador', 'freight.view'),
    ('embarcador', 'documents.view'),
    ('embarcador', 'reports.operational.view'),
    ('comercial', 'company.settings.view'),
    ('comercial', 'freight.view'),
    ('comercial', 'freight.create'),
    ('comercial', 'freight.manage'),
    ('comercial', 'documents.view'),
    ('comercial', 'documents.manage'),
    ('comercial', 'drivers.view'),
    ('comercial', 'fleet.view'),
    ('comercial', 'campaign.view'),
    ('comercial', 'campaign.create'),
    ('comercial', 'campaign.plan'),
    ('comercial', 'finance.operational.view'),
    ('comercial', 'finance.tax.view'),
    ('comercial', 'reports.operational.view'),
    ('comercial', 'partner_network.view'),
    ('comercial', 'shipper_portal.requests.review'),
    ('comercial', 'shipper_portal.documents.share'),
    ('motorista', 'freight.view'),
    ('motorista', 'launch.view'),
    ('motorista', 'launch.create'),
    ('motorista', 'documents.view'),
    ('motorista', 'campaign.dispatch_respond')
  ) AS v(stable_key, permission_key) ON v.stable_key = t.stable_key
  WHERE t.empresa_id = p_empresa_id AND t.is_system_baseline = true
  ON CONFLICT (template_id, permission_key) DO NOTHING;
END;
$baseline$;

REVOKE ALL ON FUNCTION public.ensure_baseline_template_permissions_for_empresa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_baseline_template_permissions_for_empresa(uuid) TO service_role;

DO $seed$
DECLARE v_emp uuid;
BEGIN
  FOR v_emp IN SELECT id FROM public.empresas LOOP
    PERFORM public.ensure_baseline_template_permissions_for_empresa(v_emp);
  END LOOP;
END
$seed$;


INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
SELECT t.id, 'conversations.support', true
FROM public.permission_templates t
WHERE t.stable_key = 'analista_suporte' AND t.is_system_baseline = true
ON CONFLICT (template_id, permission_key) DO NOTHING;
