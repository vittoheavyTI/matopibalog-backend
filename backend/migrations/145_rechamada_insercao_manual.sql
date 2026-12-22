-- 145: re-chamada e inserção manual anti-fraude (decisão do Jordão 2026-12-22).
-- Aditiva e idempotente. O código é tolerante: antes desta migration, a
-- ligação entre tentativas e a auditoria da inserção manual viajam no
-- marcador da observação de lançamento; depois dela, também nestas colunas.
-- NÃO aplicar sem autorização específica/janela logada.

-- Ligação da tentativa de chamada com a anterior encerrada sem preencher.
alter table public.freight_calls
  add column if not exists tentativa_numero integer not null default 1,
  add column if not exists chamada_anterior_id uuid references public.freight_calls(id),
  add column if not exists rechamada_por uuid,
  add column if not exists resultado_anterior text;

create index if not exists freight_calls_chamada_anterior_idx
  on public.freight_calls (empresa_id, chamada_anterior_id)
  where chamada_anterior_id is not null;

-- Auditoria estruturada da inserção manual: chamada de origem, caminho
-- (imediato_com_gestor | imediato_autoaprovado | apos_duas_expiradas |
-- sem_aprovacao_empresa), motivo, quem propôs, tentativas expiradas sem
-- resposta e histórico das tentativas.
alter table public.fretes
  add column if not exists insercao_manual jsonb;

create index if not exists fretes_insercao_manual_chamada_idx
  on public.fretes (empresa_id, (insercao_manual ->> 'chamada_id'))
  where insercao_manual is not null;
