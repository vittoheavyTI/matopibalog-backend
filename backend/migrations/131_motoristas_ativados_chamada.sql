-- 131_motoristas_ativados_chamada.sql
--
-- Pedido do Jordão (2026-12-19): remover o seletor "Disponível para fretes"
-- — todos os motoristas aprovados já nascem ativados para a chamada de frete
-- estilo Uber, e as toneladas/tipo da carreta ficam no cadastro da
-- carreta/ativo da frota, não no app do motorista.
--
-- O código (freightCallService) NÃO depende desta migration: a elegibilidade
-- é status_cadastro='aprovado' + usuário ativo, sem ler
-- disponivel_para_fretes, e capacidade/tipo vêm somente do ativo/composição
-- vinculado. Esta migration é aditiva e idempotente e serve para alinhar o
-- dado/default da coluna legada para qualquer outro leitor dela:
--   1. novos motoristas nascem com disponivel_para_fretes = true;
--   2. motoristas já aprovados são marcados como ativados.
-- Nada é apagado: capacidade_carga_kg/tipo_carreta declarados permanecem na
-- tabela (ignorados pela chamada), sem perda de histórico.
--
-- Aplicar manualmente (pai/responsável), depois da migration 129. Pode ser
-- reaplicada sem efeito colateral.

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'motoristas'
      AND column_name = 'disponivel_para_fretes'
  ) THEN
    EXECUTE 'ALTER TABLE public.motoristas '
         || 'ALTER COLUMN disponivel_para_fretes SET DEFAULT true';

    UPDATE public.motoristas
       SET disponivel_para_fretes = true
     WHERE status_cadastro = 'aprovado'
       AND disponivel_para_fretes IS DISTINCT FROM true;
  END IF;
END $$;

COMMIT;
