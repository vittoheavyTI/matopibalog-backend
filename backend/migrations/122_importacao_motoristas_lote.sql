-- 122: ficha completa + importação de motoristas em lote (aditiva/idempotente)
ALTER TABLE public.motoristas
 ADD COLUMN IF NOT EXISTS rg text, ADD COLUMN IF NOT EXISTS data_nascimento date,
 ADD COLUMN IF NOT EXISTS nome_mae text, ADD COLUMN IF NOT EXISTS nome_pai text,
 ADD COLUMN IF NOT EXISTS estado_civil text, ADD COLUMN IF NOT EXISTS escolaridade text,
 ADD COLUMN IF NOT EXISTS pis_nit text, ADD COLUMN IF NOT EXISTS cnh_numero text,
 ADD COLUMN IF NOT EXISTS cnh_categoria text, ADD COLUMN IF NOT EXISTS cnh_validade date,
 ADD COLUMN IF NOT EXISTS cnh_ear boolean, ADD COLUMN IF NOT EXISTS toxicologico_validade date,
 ADD COLUMN IF NOT EXISTS mopp_validade date, ADD COLUMN IF NOT EXISTS rntrc text,
 ADD COLUMN IF NOT EXISTS gerenciadora_risco text, ADD COLUMN IF NOT EXISTS gerenciadora_validade date,
 ADD COLUMN IF NOT EXISTS vinculo text, ADD COLUMN IF NOT EXISTS data_admissao date,
 ADD COLUMN IF NOT EXISTS contato_emergencia_nome text, ADD COLUMN IF NOT EXISTS contato_emergencia_telefone text,
 ADD COLUMN IF NOT EXISTS banco text, ADD COLUMN IF NOT EXISTS agencia text,
 ADD COLUMN IF NOT EXISTS conta text, ADD COLUMN IF NOT EXISTS tipo_conta text,
 ADD COLUMN IF NOT EXISTS chave_pix text, ADD COLUMN IF NOT EXISTS observacoes_cadastro text,
 ADD COLUMN IF NOT EXISTS documentos_app jsonb NOT NULL DEFAULT '{}'::jsonb,
 ADD COLUMN IF NOT EXISTS importacao_lote_id uuid, ADD COLUMN IF NOT EXISTS dados_importacao jsonb;
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS complemento text, ADD COLUMN IF NOT EXISTS uf text;
CREATE TABLE IF NOT EXISTS public.importacao_motoristas_lotes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL REFERENCES public.empresas(id),
 lote_key text NOT NULL, arquivo_nome text, arquivo_hash text, opcoes jsonb NOT NULL DEFAULT '{}'::jsonb,
 resultado jsonb, criado_por uuid, criado_em timestamptz NOT NULL DEFAULT now(),
 UNIQUE(empresa_id,lote_key));
ALTER TABLE public.importacao_motoristas_lotes ENABLE ROW LEVEL SECURITY;
-- Sem policies públicas: acesso somente backend service_role.
