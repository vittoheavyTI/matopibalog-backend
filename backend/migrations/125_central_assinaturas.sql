-- 125: central operacional de assinaturas (aditiva/idempotente).
-- Matopiba é dono do processo/evidência; provedor externo é adaptador.
-- RLS fechada: acesso somente pelo backend service_role, com escopo de empresa.
CREATE TABLE IF NOT EXISTS public.assinatura_modelos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  nome text NOT NULL,
  tipo text NOT NULL DEFAULT 'contrato' CHECK (tipo IN ('contrato','aditivo','termo','ciencia','comprovante','outro')),
  descricao text,
  conteudo text NOT NULL,
  versao integer NOT NULL DEFAULT 1 CHECK (versao > 0),
  nivel text NOT NULL DEFAULT 'simples' CHECK (nivel IN ('simples','avancada','qualificada')),
  metodo text NOT NULL DEFAULT 'interno_otp' CHECK (metodo IN ('interno_otp','docuseal_selfhost','opensign_selfhost','govbr','icp_brasil','manual')),
  provider_template_id text,
  expiracao_dias integer NOT NULL DEFAULT 15 CHECK (expiracao_dias BETWEEN 1 AND 365),
  lembrete_horas integer NOT NULL DEFAULT 48 CHECK (lembrete_horas BETWEEN 1 AND 720),
  ativo boolean NOT NULL DEFAULT true,
  criado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, nome, versao)
);
CREATE TABLE IF NOT EXISTS public.assinatura_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  modelo_id uuid REFERENCES public.assinatura_modelos(id),
  titulo text NOT NULL,
  tipo text NOT NULL DEFAULT 'contrato' CHECK (tipo IN ('contrato','aditivo','termo','ciencia','comprovante','outro')),
  descricao text,
  documento_texto text NOT NULL,
  documento_hash text NOT NULL CHECK (documento_hash ~ '^[0-9a-f]{64}$'),
  nivel text NOT NULL DEFAULT 'simples' CHECK (nivel IN ('simples','avancada','qualificada')),
  metodo text NOT NULL DEFAULT 'interno_otp' CHECK (metodo IN ('interno_otp','docuseal_selfhost','opensign_selfhost','govbr','icp_brasil','manual')),
  ambiente text NOT NULL DEFAULT 'homologacao' CHECK (ambiente IN ('homologacao','producao')),
  status text NOT NULL DEFAULT 'aguardando_assinaturas' CHECK (status IN ('rascunho','aguardando_assinaturas','concluido','recusado','expirado','cancelado','bloqueado_provedor')),
  provider text,
  provider_id text,
  provider_status text,
  provider_erro text,
  chave_idempotencia text NOT NULL,
  payload_hash text NOT NULL,
  expira_em timestamptz NOT NULL,
  lembrete_horas integer NOT NULL DEFAULT 48 CHECK (lembrete_horas BETWEEN 1 AND 720),
  concluido_em timestamptz,
  cancelado_em timestamptz,
  motivo_cancelamento text,
  criado_por uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, chave_idempotencia)
);
CREATE TABLE IF NOT EXISTS public.assinatura_signatarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  envelope_id uuid NOT NULL REFERENCES public.assinatura_envelopes(id),
  nome text NOT NULL,
  email text NOT NULL,
  telefone text,
  papel text NOT NULL DEFAULT 'signatario' CHECK (papel IN ('signatario','testemunha','aprovador','ciencia')),
  ordem integer NOT NULL CHECK (ordem > 0),
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','assinado','recusado','expirado','cancelado')),
  token_hash text NOT NULL UNIQUE,
  token_expira_em timestamptz NOT NULL,
  otp_hash text,
  otp_expira_em timestamptz,
  otp_tentativas integer NOT NULL DEFAULT 0,
  consentimento_versao text,
  consentido_em timestamptz,
  nome_assinatura text,
  assinado_em timestamptz,
  recusado_em timestamptz,
  motivo_recusa text,
  ip_hash text,
  dispositivo_hash text,
  provider_submitter_id text,
  provider_signing_url text,
  ultimo_lembrete_em timestamptz,
  lembretes_enviados integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (envelope_id, ordem),
  UNIQUE (envelope_id, email)
);
CREATE TABLE IF NOT EXISTS public.assinatura_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES public.empresas(id),
  envelope_id uuid NOT NULL REFERENCES public.assinatura_envelopes(id),
  signatario_id uuid REFERENCES public.assinatura_signatarios(id),
  tipo_evento text NOT NULL,
  ator_tipo text NOT NULL DEFAULT 'sistema' CHECK (ator_tipo IN ('sistema','usuario','signatario','provedor')),
  ator_id text,
  mensagem text,
  detalhes jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_event_id text,
  hash_anterior text,
  hash_evento text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_assinatura_eventos_provider
  ON public.assinatura_eventos (empresa_id, provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assinatura_modelos_empresa ON public.assinatura_modelos (empresa_id, ativo, nome);
CREATE INDEX IF NOT EXISTS idx_assinatura_envelopes_empresa ON public.assinatura_envelopes (empresa_id, status, expira_em, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_assinatura_signatarios_envelope ON public.assinatura_signatarios (envelope_id, ordem);
CREATE INDEX IF NOT EXISTS idx_assinatura_eventos_envelope ON public.assinatura_eventos (envelope_id, criado_em);
ALTER TABLE public.assinatura_modelos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assinatura_envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assinatura_signatarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assinatura_eventos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.assinatura_modelos, public.assinatura_envelopes,
  public.assinatura_signatarios, public.assinatura_eventos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.assinatura_modelos, public.assinatura_envelopes,
  public.assinatura_signatarios TO service_role;
GRANT SELECT, INSERT ON TABLE public.assinatura_eventos TO service_role;
