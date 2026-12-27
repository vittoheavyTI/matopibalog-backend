-- Migration 155 (renumerada de 154 em 2026-12-27: o 154 fica com a
-- policy de configuracoes da PR #919, correcao de seguranca anterior na
-- ordem logica de aplicacao; esta RPC nao depende dela): RPC de restauração compensatória de template sob o
-- advisory lock da guarda de último admin (M1 residual, auditoria
-- 2026-12-27, PR #918).
-- NÃO aplicada por este PR — aplicação é gate de Jordão, em janela
-- própria. O backend (services/permissions/restaurarTemplateAnterior.js)
-- detecta a ausência desta função (PGRST202/42883) e usa o fallback
-- pré-155, então a ordem deploy × aplicação não quebra a restauração;
-- só depois de aplicada é que a restauração passa a rodar sob o lock.
--
-- Problema: quando o vínculo de escopo falha depois de
-- atribuir_template_guardando_ultimo_admin (072) gravar o template novo,
-- a compensação restaura o anterior. Com anterior NULL a RPC da 072
-- recusa (guarda_admin_payload_invalido: p_template_id é obrigatório) e
-- o backend restaurava por update direto via PostgREST — FORA do
-- pg_advisory_xact_lock('guarda_ultimo_admin', empresa). Não há como
-- adquirir advisory lock transacional pelo cliente PostgREST (cada
-- chamada é uma transação própria). Risco residual do caminho antigo:
-- corrida entre restauração-null e rebaixamento concorrente de outro
-- admin poderia, em tese, deixar a empresa sem admin de governança.
--
-- Esta função fecha o buraco numa transação só:
--   1. mesmo advisory lock por empresa da 072 (serializa com toda
--      atribuição/override/edição de template guardada);
--   2. CAS: só restaura se o template vigente ainda é o que a
--      requisição chamadora gravou (p_template_esperado) — mudança
--      concorrente de outro operador nunca é sobrescrita, a função
--      recusa com 'restauracao_template_divergente' e o backend declara
--      compensação incompleta para reconciliação;
--   3. restaura permission_template_id (inclusive NULL) E tipo (a RPC
--      da 072 sobrescreve tipo com o stable_key; o snapshot anterior
--      volta exato, validado por formato);
--   4. guarda de governança idêntica à da 072: se o alvo era governance
--      admin, deixou de ser com a restauração e sobraria zero na
--      empresa, RAISE desfaz o UPDATE na mesma transação;
--   5. evento de auditoria na mesma transação (append-only da 072) —
--      não existe restauração sem trilha nem trilha sem restauração.
--
-- Segurança: SECURITY DEFINER com search_path fixo (public, pg_temp) e
-- referências qualificadas; EXECUTE só para service_role (backend),
-- revogado de PUBLIC/anon/authenticated — mesmo padrão fail-closed da
-- 072. p_motivo é allowlist fechada (metadata de auditoria não aceita
-- texto livre do chamador). Nenhum dado é apagado: a função só atualiza
-- a linha do próprio usuário na própria empresa e insere o evento.
--
-- Idempotência: reaplicar substitui o corpo pela mesma definição
-- (CREATE OR REPLACE, mesma assinatura) e reafirma os grants.
-- Rollback (documentação — NÃO executar sem gate):
--   DROP FUNCTION IF EXISTS public.restaurar_template_anterior_guardando_ultimo_admin(uuid,uuid,uuid,text,uuid,uuid,text);
--   (o backend volta sozinho ao fallback pré-155 ao detectar a ausência)

BEGIN;

CREATE OR REPLACE FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(
  p_usuario_id uuid,
  p_empresa_id uuid,
  p_template_id uuid,          -- template ANTERIOR a restaurar (NULL é válido)
  p_tipo_anterior text,        -- snapshot de usuarios.tipo anterior (NULL = manter)
  p_template_esperado uuid,    -- template que a requisição gravou (CAS)
  p_actor_user_id uuid,
  p_motivo text
)
RETURNS public.usuarios
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_alvo public.usuarios;
  v_era_admin boolean;
  v_sera_admin boolean;
  v_outros integer;
BEGIN
  IF p_usuario_id IS NULL OR p_empresa_id IS NULL
     OR p_template_esperado IS NULL THEN
    RAISE EXCEPTION 'guarda_admin_payload_invalido';
  END IF;
  IF p_motivo IS NULL OR p_motivo NOT IN ('vinculo_escopo_falhou') THEN
    RAISE EXCEPTION 'guarda_admin_payload_invalido';
  END IF;
  -- tipo é snapshot do chamador (service_role), nunca texto livre:
  -- formato de stable_key/tipo legado, sem espaço nem maiúscula.
  IF p_tipo_anterior IS NOT NULL
     AND p_tipo_anterior !~ '^[a-z][a-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'guarda_admin_payload_invalido';
  END IF;

  -- MESMA chave da 072: serializa com atribuição/override/edição
  -- guardadas da mesma empresa.
  PERFORM pg_advisory_xact_lock(hashtext('guarda_ultimo_admin'), hashtext(p_empresa_id::text));

  SELECT * INTO v_alvo FROM public.usuarios
   WHERE id = p_usuario_id AND empresa_id = p_empresa_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'usuario_nao_encontrado'; END IF;

  -- CAS: outro operador mudou o perfil depois da gravação que esta
  -- compensação desfaz — não sobrescrever; reconciliação decide.
  IF v_alvo.permission_template_id IS DISTINCT FROM p_template_esperado THEN
    RAISE EXCEPTION 'restauracao_template_divergente';
  END IF;

  -- Template anterior precisa existir NA MESMA empresa (nunca apontar
  -- para template de outro tenant, mesmo que o id seja conhecido).
  IF p_template_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.permission_templates
     WHERE id = p_template_id AND empresa_id = p_empresa_id
  ) THEN
    RAISE EXCEPTION 'template_nao_encontrado';
  END IF;

  v_era_admin := public.eh_governance_admin(p_usuario_id, p_empresa_id);

  UPDATE public.usuarios
     SET permission_template_id = p_template_id,
         tipo = COALESCE(p_tipo_anterior, tipo)
   WHERE id = p_usuario_id AND empresa_id = p_empresa_id
  RETURNING * INTO v_alvo;

  -- Guarda idêntica à da 072, avaliada DEPOIS do update na mesma
  -- transação: restaurar não pode deixar a empresa sem governance admin.
  v_sera_admin := public.eh_governance_admin(p_usuario_id, p_empresa_id);
  IF v_era_admin AND NOT v_sera_admin THEN
    v_outros := public.contar_governance_admins(p_empresa_id, p_usuario_id);
    IF v_outros = 0 THEN RAISE EXCEPTION 'ultimo_admin_da_empresa'; END IF;
  END IF;

  INSERT INTO public.permission_change_events
    (empresa_id, action, actor_user_id, target_type, target_id,
     before_value, after_value, metadata)
  VALUES (p_empresa_id, 'user.template_changed', p_actor_user_id, 'user',
          p_usuario_id, p_template_esperado::text, p_template_id::text,
          jsonb_build_object(
            'restauracao_compensatoria', true,
            'motivo', p_motivo,
            'tipo_anterior', p_tipo_anterior));

  RETURN v_alvo;
END;
$$;

COMMENT ON FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(uuid, uuid, uuid, text, uuid, uuid, text)
  IS 'Restauração compensatória de template (inclusive NULL) + tipo sob o advisory lock guarda_ultimo_admin, com CAS no template gravado, guarda de último admin e auditoria na mesma transação (migration 155, M1/#918). EXECUTE só service_role.';

REVOKE ALL ON FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(uuid, uuid, uuid, text, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(uuid, uuid, uuid, text, uuid, uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(uuid, uuid, uuid, text, uuid, uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.restaurar_template_anterior_guardando_ultimo_admin(uuid, uuid, uuid, text, uuid, uuid, text) TO service_role;

COMMIT;
