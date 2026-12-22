-- Seed idempotente da empresa de teste de perfis (2026-12-21):
-- carreta de 50 t vinculada a um motorista aprovado, para a Mesa calcular
-- 1 caminhão no teste de 50 t (e vagas reais no lote).
-- NÃO é migration: rodar manualmente uma vez no SQL Editor do Supabase,
-- somente na empresa TESTE-PERFIS. Reexecutar não duplica nem troca senha.
DO $$
DECLARE
  v_empresa UUID := 'bc2ed544-a5a4-42fa-8062-6204ca2ec989';
  v_nome TEXT;
  v_asset UUID;
  v_driver UUID;
BEGIN
  SELECT nome INTO v_nome FROM public.empresas WHERE id = v_empresa;
  IF v_nome IS NULL OR v_nome NOT ILIKE 'TESTE-PERFIS%' THEN
    RAISE EXCEPTION 'Empresa % nao e a TESTE-PERFIS (%); seed abortado.', v_empresa, v_nome;
  END IF;

  INSERT INTO public.fleet_assets (
    empresa_id, asset_type, internal_identifier, status,
    useful_capacity_kg, metadata
  ) VALUES (
    v_empresa, 'semitrailer', 'TESTE-CARRETA-50T', 'active',
    50000, '{"equipamento":"graneleiro","origem":"seed_teste_perfis_20261221"}'::jsonb
  )
  ON CONFLICT (empresa_id, lower(internal_identifier))
  DO UPDATE SET useful_capacity_kg = 50000, status = 'active', updated_at = now()
  RETURNING id INTO v_asset;

  SELECT m.id INTO v_driver
  FROM public.motoristas m
  JOIN public.usuarios u ON u.id = m.id
  WHERE m.empresa_id = v_empresa AND m.status_cadastro = 'aprovado'
    AND NOT EXISTS (
      SELECT 1 FROM public.driver_vehicle_assignments a
      WHERE a.driver_id = m.id AND a.assignment_status = 'active'
        AND a.valid_until IS NULL AND a.asset_id IS DISTINCT FROM v_asset
    )
  ORDER BY u.nome
  LIMIT 1;

  IF v_driver IS NULL THEN
    RAISE NOTICE 'Nenhum motorista aprovado livre para vincular; carreta % criada sem vinculo.', v_asset;
    RETURN;
  END IF;

  INSERT INTO public.driver_vehicle_assignments (
    empresa_id, driver_id, asset_id, assignment_status
  ) VALUES (v_empresa, v_driver, v_asset, 'active')
  ON CONFLICT DO NOTHING;

  RAISE NOTICE 'Carreta TESTE-CARRETA-50T (%) vinculada ao motorista %.', v_asset, v_driver;
END $$;

-- Conferência: deve devolver a carreta com 50000 kg e o motorista vinculado.
SELECT a.internal_identifier, a.useful_capacity_kg, u.nome AS motorista
FROM public.fleet_assets a
LEFT JOIN public.driver_vehicle_assignments v
  ON v.asset_id = a.id AND v.assignment_status = 'active' AND v.valid_until IS NULL
LEFT JOIN public.usuarios u ON u.id = v.driver_id
WHERE a.empresa_id = 'bc2ed544-a5a4-42fa-8062-6204ca2ec989'
  AND a.internal_identifier = 'TESTE-CARRETA-50T';
