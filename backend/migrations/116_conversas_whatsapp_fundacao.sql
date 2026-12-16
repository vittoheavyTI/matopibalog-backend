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
