-- Disponibilidade do motorista: Disponível/Descansando/Férias + horário.
-- Aditiva e idempotente. Defaults neutros: aplicar não muda o comportamento
-- de quem já está cadastrado (disponivel, sem horário, pausa em viagem
-- ligada — mesmo padrão que o backend já assumia sem as colunas).
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS disponibilidade_status TEXT NOT NULL DEFAULT 'disponivel';
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS disponibilidade_ate TIMESTAMPTZ;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS horario_chamada_inicio_min INTEGER;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS horario_chamada_fim_min INTEGER;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS fuso_offset_min INTEGER NOT NULL DEFAULT -180;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS pausa_automatica_descanso BOOLEAN NOT NULL DEFAULT true;
DO $$ BEGIN
  -- conrelid na guarda: constraint homônima em OUTRA tabela não pode fazer
  -- este CHECK ser pulado em silêncio.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='motoristas_disponibilidade_status_check' AND conrelid='public.motoristas'::regclass) THEN
    ALTER TABLE public.motoristas ADD CONSTRAINT motoristas_disponibilidade_status_check CHECK (disponibilidade_status IN ('disponivel','descansando','ferias'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='motoristas_horario_chamada_check' AND conrelid='public.motoristas'::regclass) THEN
    ALTER TABLE public.motoristas ADD CONSTRAINT motoristas_horario_chamada_check CHECK (
      (horario_chamada_inicio_min IS NULL OR horario_chamada_inicio_min BETWEEN 0 AND 1439)
      AND (horario_chamada_fim_min IS NULL OR horario_chamada_fim_min BETWEEN 0 AND 1439));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='motoristas_fuso_offset_check' AND conrelid='public.motoristas'::regclass) THEN
    ALTER TABLE public.motoristas ADD CONSTRAINT motoristas_fuso_offset_check CHECK (fuso_offset_min BETWEEN -720 AND 840);
  END IF;
END $$;
