-- Preparação completa e idempotente da empresa TESTE-PERFIS-20261212
-- (2026-12-21, ajuste de rumo do Jordão): antes dos testes por perfil, a
-- empresa precisa estar montada — o Comercial não lança ativo nem vincula
-- motorista; isso é trabalho de quem tem fleet.manage (Gestor/Gerente de
-- Frota). Este script faz esse trabalho de uma vez:
--   * 10 cavalos (tractor) + 10 carretas graneleiras de 50 t
--     (= capacidade para o teste simples de 50 t e para o lote de 500 t);
--   * 10 composições cavalo+carreta ativas;
--   * vínculo composição -> motoristas aprovados existentes (até 10,
--     sem desvincular ninguém de outro ativo e sem trocar senha);
--   * conferência final: ativos, composições, vínculos e os usuários/
--     perfis da empresa (esperado: os 11 perfis + Jack analista).
-- NÃO é migration. Execução documentada em
-- docs/PREPARACAO_EMPRESA_TESTE_PERFIS.md (SQL Editor do Supabase, uma
-- vez; reexecutar não duplica). Aborta fora da empresa TESTE-PERFIS.
DO $$
DECLARE
  v_empresa UUID := 'bc2ed544-a5a4-42fa-8062-6204ca2ec989';
  v_nome TEXT;
  i INTEGER;
  v_cavalo UUID;
  v_carreta UUID;
  v_comp UUID;
  v_driver UUID;
  v_vinculados INTEGER := 0;
BEGIN
  SELECT nome INTO v_nome FROM public.empresas WHERE id = v_empresa;
  IF v_nome IS NULL OR v_nome NOT ILIKE 'TESTE-PERFIS%' THEN
    RAISE EXCEPTION 'Empresa % nao e a TESTE-PERFIS (%); preparacao abortada.', v_empresa, v_nome;
  END IF;

  FOR i IN 1..10 LOOP
    INSERT INTO public.fleet_assets (
      empresa_id, asset_type, internal_identifier, status, metadata
    ) VALUES (
      v_empresa, 'tractor', 'TESTE-CAVALO-' || lpad(i::text, 2, '0'), 'active',
      '{"origem":"preparacao_teste_perfis_20261221"}'::jsonb
    )
    ON CONFLICT (empresa_id, lower(internal_identifier))
    DO UPDATE SET status = 'active', updated_at = now()
    RETURNING id INTO v_cavalo;

    INSERT INTO public.fleet_assets (
      empresa_id, asset_type, internal_identifier, status,
      useful_capacity_kg, metadata
    ) VALUES (
      v_empresa, 'semitrailer', 'TESTE-CARRETA-' || lpad(i::text, 2, '0'), 'active',
      50000, '{"equipamento":"graneleiro","origem":"preparacao_teste_perfis_20261221"}'::jsonb
    )
    ON CONFLICT (empresa_id, lower(internal_identifier))
    DO UPDATE SET useful_capacity_kg = 50000, status = 'active', updated_at = now()
    RETURNING id INTO v_carreta;

    INSERT INTO public.vehicle_compositions (empresa_id, code, name, status, metadata)
    VALUES (
      v_empresa, 'TESTE-COMP-' || lpad(i::text, 2, '0'),
      'Conjunto teste ' || lpad(i::text, 2, '0') || ' (cavalo + carreta 50 t)',
      'active', '{"origem":"preparacao_teste_perfis_20261221"}'::jsonb
    )
    ON CONFLICT (empresa_id, lower(code))
    DO UPDATE SET status = 'active', updated_at = now()
    RETURNING id INTO v_comp;

    INSERT INTO public.vehicle_composition_members (
      empresa_id, composition_id, asset_id, member_role, position_order
    ) VALUES
      (v_empresa, v_comp, v_cavalo, 'primary_power', 1),
      (v_empresa, v_comp, v_carreta, 'trailer', 2)
    ON CONFLICT DO NOTHING;

    -- Vincula um motorista aprovado ainda sem vínculo ativo a esta
    -- composição (nunca rouba vínculo de outro ativo/composição).
    SELECT m.id INTO v_driver
    FROM public.motoristas m
    JOIN public.usuarios u ON u.id = m.id
    WHERE m.empresa_id = v_empresa AND m.status_cadastro = 'aprovado'
      AND NOT EXISTS (
        SELECT 1 FROM public.driver_vehicle_assignments a
        WHERE a.driver_id = m.id AND a.assignment_status = 'active'
          AND a.valid_until IS NULL
      )
    ORDER BY u.nome
    LIMIT 1;

    IF v_driver IS NOT NULL THEN
      INSERT INTO public.driver_vehicle_assignments (
        empresa_id, driver_id, composition_id, assignment_status
      ) VALUES (v_empresa, v_driver, v_comp, 'active')
      ON CONFLICT DO NOTHING;
      v_vinculados := v_vinculados + 1;
    END IF;
  END LOOP;

  RAISE NOTICE 'Preparacao concluida: 10 conjuntos de 50 t; % motorista(s) vinculado(s) nesta execucao.', v_vinculados;
END $$;

-- Conferência 1: conjuntos e capacidade total (esperado 10 x 50 t = 500 t).
SELECT count(*) AS carretas_50t,
       sum(useful_capacity_kg) / 1000 AS capacidade_total_t
FROM public.fleet_assets
WHERE empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
  AND internal_identifier LIKE 'TESTE-CARRETA-%' AND status = 'active';

-- Conferência 2: composições com motorista vinculado (capacidade que a
-- Mesa enxerga por candidato).
SELECT c.code, u.nome AS motorista
FROM public.vehicle_compositions c
LEFT JOIN public.driver_vehicle_assignments v
  ON v.composition_id = c.id AND v.assignment_status = 'active' AND v.valid_until IS NULL
LEFT JOIN public.usuarios u ON u.id = v.driver_id
WHERE c.empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
  AND c.code LIKE 'TESTE-COMP-%'
ORDER BY c.code;

-- Conferência 3: usuários e perfis da empresa (esperado: Administrador,
-- Gestor, Comercial, Operador, Gerente de Frota, Gerente de Filial,
-- Gerente Regional, Gerente Nacional, Financeiro, Motorista, Embarcador
-- + Jack analista de suporte). Perfil faltando = criar pelo fluxo normal
-- (Configurações/Usuários), nunca por este script e sem trocar senhas.
SELECT u.nome, u.email, u.status, t.stable_key AS perfil
FROM public.usuarios u
LEFT JOIN public.permission_templates t ON t.id = u.permission_template_id
WHERE u.empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
ORDER BY t.stable_key NULLS LAST, u.nome;

-- Conferência 4: motoristas aprovados (candidatos da chamada) e quantos
-- já têm capacidade conhecida via composição/ativo vinculado.
SELECT count(*) AS motoristas_aprovados,
       count(v.id) AS com_vinculo_ativo
FROM public.motoristas m
LEFT JOIN public.driver_vehicle_assignments v
  ON v.driver_id = m.id AND v.assignment_status = 'active' AND v.valid_until IS NULL
WHERE m.empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
  AND m.status_cadastro = 'aprovado';

-- Conferência 5: Embarcador da empresa teste. Ele aparecia na aba
-- Pessoas mas não na lista de usuários filtrada pela empresa — causas
-- possíveis: paginação global (filtro inicial corrigido no painel) ou
-- vínculo faltante (empresa_id nulo/divergente). Esta consulta mostra
-- onde ele está ancorado; NÃO altera nada.
SELECT u.nome, u.email, u.status, u.empresa_id, t.stable_key AS perfil
FROM public.usuarios u
LEFT JOIN public.permission_templates t ON t.id = u.permission_template_id
WHERE t.stable_key = 'embarcador'
  AND (u.empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
       OR u.nome ILIKE 'TESTE%embarcador%')
ORDER BY u.nome;

-- Se a conferência 5 mostrar o TESTE Embarcador com empresa_id NULO
-- (dado faltante, não defeito de código), o vínculo idempotente é este
-- UPDATE guardado — executar manualmente uma vez, conferindo o retorno
-- (esperado: UPDATE 1; reexecutar retorna UPDATE 0). Nunca trocar senha.
-- UPDATE public.usuarios u
-- SET empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
-- FROM public.permission_templates t
-- WHERE t.id = u.permission_template_id
--   AND t.stable_key = 'embarcador'
--   AND u.nome ILIKE 'TESTE%embarcador%'
--   AND u.empresa_id IS NULL;
