-- 107_conversao_tipo_conta.sql
-- Lote 5 da fila aprovada (2026-12-14): conversão guiada de tipo de conta
-- (autônomo ⇄ transportadora) só pelo super-admin, com vigência futura.
-- Número conferido livre após 105 (paridade gerentes) e 106 (audit.view):
-- aplicar DEPOIS de 105→106, nesta ordem.
--
-- ADITIVA e idempotente: só colunas novas nullable em empresas. Nenhuma linha
-- muda de tipo/preço ao aplicar; nenhuma cobrança é gerada. A conversão
-- imediata usa as colunas de auditoria; a agendada guarda o destino em
-- tipo_pendente* até o job aplicarConversoesTipo efetivar na vigência.
-- Rollback: DROP das colunas abaixo (seguro; nada mais depende delas).

BEGIN;

ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_pendente text NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_pendente_vigencia timestamptz NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_pendente_plano_id uuid NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_pendente_quantidade integer NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_conversao_motivo text NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_conversao_por uuid NULL;
ALTER TABLE empresas ADD COLUMN IF NOT EXISTS tipo_conversao_em timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'empresas_tipo_pendente_check') THEN
    ALTER TABLE empresas ADD CONSTRAINT empresas_tipo_pendente_check
      CHECK (tipo_pendente IS NULL OR tipo_pendente IN ('autonomo', 'transportadora'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'empresas_tipo_pendente_quantidade_check') THEN
    ALTER TABLE empresas ADD CONSTRAINT empresas_tipo_pendente_quantidade_check
      CHECK (tipo_pendente_quantidade IS NULL OR tipo_pendente_quantidade >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'empresas_tipo_pendente_plano_fkey') THEN
    ALTER TABLE empresas ADD CONSTRAINT empresas_tipo_pendente_plano_fkey
      FOREIGN KEY (tipo_pendente_plano_id) REFERENCES planos(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'empresas_tipo_conversao_por_fkey') THEN
    ALTER TABLE empresas ADD CONSTRAINT empresas_tipo_conversao_por_fkey
      FOREIGN KEY (tipo_conversao_por) REFERENCES usuarios(id) ON DELETE SET NULL;
  END IF;
END $$;

COMMIT;

-- VALIDAÇÃO (somente leitura):
--   SELECT column_name FROM information_schema.columns
--   WHERE table_schema='public' AND table_name='empresas'
--     AND (column_name LIKE 'tipo_pendente%' OR column_name LIKE 'tipo_conversao%');
--   -- esperado: 7 colunas.
