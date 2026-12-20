-- Disponibilidade do motorista: Disponível/Descansando/Férias + horário.
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS disponibilidade_status TEXT NOT NULL DEFAULT 'disponivel';
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS disponibilidade_ate TIMESTAMPTZ;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS horario_chamada_inicio_min INTEGER;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS horario_chamada_fim_min INTEGER;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS fuso_offset_min INTEGER NOT NULL DEFAULT -180;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS pausa_automatica_descanso BOOLEAN NOT NULL DEFAULT true;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='motoristas_disponibilidade_status_check') THEN
    ALTER TABLE public.motoristas ADD CONSTRAINT motoristas_disponibilidade_status_check CHECK (disponibilidade_status IN ('disponivel','descansando','ferias'));
  END IF;
END $$;
