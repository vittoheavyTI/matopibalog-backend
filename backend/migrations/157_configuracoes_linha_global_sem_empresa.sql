-- Migration 157: linha global de configuracoes sem empresa dona +
-- remover policies usuario_empresa_* — preparada, NÃO aplicada.
-- Aplicação é gate de Jordão, DEPOIS da 154 (policy global) e do deploy do
-- código que tolera empresa_id NULL nesta linha (mesma PR). Merge ≠
-- aplicação; sem merge = sem aplicação; nenhum dado de produção é tocado
-- por esta PR.
--
-- ── ACHADO 1: a linha global tem "dona" (ressalva da 154) ────────────────
-- public.configuracoes é, no produto atual, uma tabela de UMA linha: a
-- global id=1. Todo o código lê/grava id=1 (configController,
-- routes/integracoes, pagamentos, contratacao, verificarPlano, jobs de
-- trial/fatura/inadimplência, asaasWebhookService, emailService) e o blob
-- dados carrega aparência do login + config de sistema + integrações da
-- plataforma (ex.: integracao_asaas). Config POR EMPRESA não mora aqui:
-- mora em empresas.config_empresa (configController.get/updateEmpresaConfig).
-- Como a coluna empresa_id nasceu NOT NULL, a linha global carrega o
-- empresa_id de alguma empresa — e o código preserva esse dono a cada
-- upsert (configController.update / upsertConfigGlobal). Consequência:
-- os usuários DAQUELA empresa (inclusive motorista) alcançam a linha
-- global inteira pelas policies usuario_empresa_* sempre que
-- authenticated tiver grant DML (hoje revogado pela 150 — latente).
-- Se aquela empresa for excluída/suspensa, a config global fica refém
-- dela (FK/órfã), sem relação com a plataforma.
--
-- ── ACHADO 2: usuario_empresa_* não distingue papel (ressalva da 154) ────
-- As 4 policies concedem SELECT/INSERT/UPDATE/DELETE a QUALQUER usuário
-- da empresa da linha — motorista incluso, sem template/permissão. Para
-- uma tabela por empresa isso seria desenho questionável; para ESTA
-- tabela, cuja única linha legítima é global da plataforma, é defeito:
-- não existe linha por empresa para o usuário comum acessar, e a API já
-- trata a linha como sistema (GET mascarado por whitelist, PUT só
-- super-admin, integrações só super-admin). A policy direta concede
-- muito além da API (blob inteiro, escrita e DELETE).
--
-- ── CORREÇÃO ─────────────────────────────────────────────────────────────
-- 1. empresa_id DROP NOT NULL (a linha global não tem empresa dona);
-- 2. UPDATE só da linha id=1: empresa_id = NULL (dados intactos);
-- 3. DROP das 4 policies usuario_empresa_*_configuracoes.
-- Resta só super_admin_tudo_configuracoes (is_super_admin() = admin sem
-- empresa). Backend (service_role, bypass de RLS) não muda de caminho; o
-- código desta PR passa a preservar empresa_id NULL da linha existente em
-- vez de exigir um dono (antes da 157, preserva o dono atual — compatível
-- nos dois estados). Nenhum grant/helper é tocado.
--
-- ── GUARDA FAIL-CLOSED ───────────────────────────────────────────────────
-- Exige o estado pós-154 exato (5 policies literais E2c sem a global) ou
-- o estado já corrigido (só super_admin_tudo_configuracoes literal).
-- Aborta sem tocar em nada se:
--   * a policy global "Admin pode tudo em configuracoes" ainda existir
--     (aplicar a 154 antes — remover usuario_empresa_* com a global viva
--     deixaria o pior acesso de pé);
--   * houver policy inesperada/divergente, ou super_admin_tudo ausente/
--     divergente (não trancar o superadmin);
--   * existir linha com id <> 1 (linha por empresa inesperada é revisão
--     manual — esta migration não apaga nem reatribui dado de empresa);
--   * a coluna empresa_id não existir.
-- Ambiente sem a tabela legada: NOTICE, no-op. Reaplicação: idempotente.
--
-- ── PRÉ-VOO OBRIGATÓRIO (somente leitura, arquivar saída datada) ─────────
--   SELECT policyname, permissive, roles, cmd, qual, with_check
--     FROM pg_policies
--    WHERE schemaname='public' AND tablename='configuracoes'
--    ORDER BY policyname;  -- esperado: 5 pós-154, sem a global
--   SELECT id, empresa_id, pg_column_size(dados) AS bytes_dados
--     FROM public.configuracoes ORDER BY id;  -- esperado: só id=1
--   SELECT column_name, data_type, is_nullable
--     FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='configuracoes';
-- Gate: divergência ⇒ re-revisar antes de aplicar. Pós-voo: repetir as
-- consultas (1 policy, id=1 com empresa_id NULL, coluna anulável) e
-- registrar em docs/MIGRATIONS_APLICADAS.md. Conferir também na tela/API:
-- GET /configuracoes/public, PUT /configuracoes (super) e salvar
-- integração — a linha global continua gravável sem empresa dona.
--
-- Rollback (só com autorização expressa; reabre os dois achados):
--   UPDATE public.configuracoes SET empresa_id = '<empresa-dona-anterior>'
--    WHERE id = 1;  -- valor do pré-voo arquivado
--   ALTER TABLE public.configuracoes ALTER COLUMN empresa_id SET NOT NULL;
--   CREATE POLICY usuario_empresa_select_configuracoes
--     ON public.configuracoes FOR SELECT TO authenticated
--     USING (empresa_id = empresa_id());
--   CREATE POLICY usuario_empresa_insert_configuracoes
--     ON public.configuracoes FOR INSERT TO authenticated
--     WITH CHECK (empresa_id = empresa_id());
--   CREATE POLICY usuario_empresa_update_configuracoes
--     ON public.configuracoes FOR UPDATE TO authenticated
--     USING (empresa_id = empresa_id())
--     WITH CHECK (empresa_id = empresa_id());
--   CREATE POLICY usuario_empresa_delete_configuracoes
--     ON public.configuracoes FOR DELETE TO authenticated
--     USING (empresa_id = empresa_id());

BEGIN;

DO $$
DECLARE
  v_presentes text[];
  v_desconhecidas text[];
  v_divergentes text[];
  v_outras_linhas bigint;
  v_esperadas CONSTANT text[] := ARRAY[
    'super_admin_tudo_configuracoes',
    'usuario_empresa_delete_configuracoes',
    'usuario_empresa_insert_configuracoes',
    'usuario_empresa_select_configuracoes',
    'usuario_empresa_update_configuracoes'];
BEGIN
  IF to_regclass('public.configuracoes') IS NULL THEN
    RAISE NOTICE '157: public.configuracoes ausente; nada a corrigir';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'configuracoes'
       AND column_name = 'empresa_id') THEN
    RAISE EXCEPTION '157 abortada: coluna empresa_id ausente em configuracoes; revisão manual no gate';
  END IF;

  LOCK TABLE public.configuracoes IN SHARE ROW EXCLUSIVE MODE;

  SELECT COALESCE(array_agg(policyname ORDER BY policyname), '{}')
    INTO v_presentes
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'configuracoes';

  IF 'Admin pode tudo em configuracoes' = ANY (v_presentes) THEN
    RAISE EXCEPTION '157 abortada: policy global ainda presente; aplicar a 154 antes';
  END IF;

  SELECT COALESCE(array_agg(p ORDER BY p), '{}') INTO v_desconhecidas
    FROM unnest(v_presentes) AS p
   WHERE NOT (p = ANY (v_esperadas));
  IF cardinality(v_desconhecidas) > 0 THEN
    RAISE EXCEPTION '157 abortada: policies inesperadas em configuracoes (%); revisão manual no gate',
      array_to_string(v_desconhecidas, ', ');
  END IF;

  -- Literal E2c: super_admin_tudo é obrigatória; usuario_empresa_* ou
  -- estão as 4 literais (pré-157) ou nenhuma (já corrigido). Parcial ou
  -- divergente aborta.
  WITH esperado(policyname, cmd, qual, with_check) AS (VALUES
    ('super_admin_tudo_configuracoes', 'ALL',
     'is_super_admin()', 'is_super_admin()'),
    ('usuario_empresa_delete_configuracoes', 'DELETE',
     '(empresa_id = empresa_id())', NULL::text),
    ('usuario_empresa_insert_configuracoes', 'INSERT',
     NULL::text, '(empresa_id = empresa_id())'),
    ('usuario_empresa_select_configuracoes', 'SELECT',
     '(empresa_id = empresa_id())', NULL::text),
    ('usuario_empresa_update_configuracoes', 'UPDATE',
     '(empresa_id = empresa_id())', '(empresa_id = empresa_id())')
  )
  SELECT COALESCE(array_agg(e.policyname ORDER BY e.policyname), '{}')
    INTO v_divergentes
    FROM esperado e
    LEFT JOIN pg_policies p
      ON p.schemaname = 'public' AND p.tablename = 'configuracoes'
     AND p.policyname = e.policyname
   WHERE (e.policyname = 'super_admin_tudo_configuracoes'
          AND p.policyname IS NULL)
      OR (p.policyname IS NOT NULL AND (
            p.permissive <> 'PERMISSIVE'
         OR p.roles::text <> '{authenticated}'
         OR p.cmd <> e.cmd
         OR p.qual IS DISTINCT FROM e.qual
         OR p.with_check IS DISTINCT FROM e.with_check));
  IF cardinality(v_divergentes) > 0 THEN
    RAISE EXCEPTION '157 abortada: policies divergentes/ausentes em configuracoes (%); conferir pré-voo e re-revisar',
      array_to_string(v_divergentes, ', ');
  END IF;

  IF (SELECT count(*) FROM unnest(v_presentes) AS p
       WHERE p LIKE 'usuario_empresa_%') NOT IN (0, 4) THEN
    RAISE EXCEPTION '157 abortada: conjunto usuario_empresa_* parcial (%); revisão manual no gate',
      array_to_string(v_presentes, ', ');
  END IF;

  SELECT count(*) INTO v_outras_linhas
    FROM public.configuracoes WHERE id <> 1;
  IF v_outras_linhas > 0 THEN
    RAISE EXCEPTION '157 abortada: % linha(s) com id <> 1 em configuracoes; inventariar antes (nenhum dado de empresa é tocado sem revisão)',
      v_outras_linhas;
  END IF;

  ALTER TABLE public.configuracoes
    ALTER COLUMN empresa_id DROP NOT NULL;

  UPDATE public.configuracoes SET empresa_id = NULL
   WHERE id = 1 AND empresa_id IS NOT NULL;

  DROP POLICY IF EXISTS usuario_empresa_select_configuracoes
    ON public.configuracoes;
  DROP POLICY IF EXISTS usuario_empresa_insert_configuracoes
    ON public.configuracoes;
  DROP POLICY IF EXISTS usuario_empresa_update_configuracoes
    ON public.configuracoes;
  DROP POLICY IF EXISTS usuario_empresa_delete_configuracoes
    ON public.configuracoes;

  ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
  RAISE NOTICE '157: linha global id=1 sem empresa dona; usuario_empresa_* removidas; resta super_admin_tudo_configuracoes';
END $$;

COMMIT;
