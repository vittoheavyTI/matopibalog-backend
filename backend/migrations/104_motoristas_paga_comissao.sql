-- 104: seletor "Paga comissão?" no cadastro do motorista.
-- Aditiva e idempotente. O backend tolera a coluna ausente (pré-migration:
-- "Não" é codificado como percentual 0; pós-migration o percentual é
-- preservado ao desligar, para religar sem redigitar).
--
-- Regra para existentes (sem mudar comportamento): quem já tinha percentual
-- > 0 continua pagando comissão (true); percentual 0/ausente (inclui
-- autônomo, cujo default já era 0) fica false. Lançamentos históricos
-- fechados não são alterados; a flag vale para os cálculos a partir da
-- alteração no cadastro.
ALTER TABLE public.motoristas
  ADD COLUMN IF NOT EXISTS paga_comissao boolean;

UPDATE public.motoristas
   SET paga_comissao = COALESCE(percentual_comissao, 0) > 0
 WHERE paga_comissao IS NULL;

ALTER TABLE public.motoristas
  ALTER COLUMN paga_comissao SET DEFAULT true;

COMMENT ON COLUMN public.motoristas.paga_comissao IS
  'Empresa paga comissão percentual a este motorista? false = comissão 0 nos cálculos, percentual_comissao preservado.';
