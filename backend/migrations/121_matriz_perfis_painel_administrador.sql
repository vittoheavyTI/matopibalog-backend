-- 121: Matriz de perfis por plano e estrutura (2026-12-17).
--
-- Funcionalidade `painel_administrador`: distingue Autônomo Solo (sem
-- usuários do painel, só Motorista no app) de Autônomo + Admin (somente
-- Administrador) e dos planos de empresa (equipe completa). O backend lê o
-- entitlement efetivo (plano, add-on, cortesia ou negociação via
-- empresa_funcionalidades), não o nome do plano; antes desta migration ele
-- usa fallback por nome/tipo, então o código pode subir antes.
--
-- ADITIVA e idempotente. Não altera empresas, usuários, perfis nem
-- memberships: downgrade/perda de add-on não apaga nem rebaixa ninguém.
-- Isolamento por filial/região continua no entitlement
-- `estrutura_operacional` já existente.

WITH upsert_func AS (
  INSERT INTO public.funcionalidades
    (codigo, nome, descricao_publica, categoria, modulo, status_ciclo_vida,
     modelo_cobranca, ativo, visivel_publicamente, ordem_exibicao)
  VALUES
    ('painel_administrador', 'Painel do administrador',
     'Acesso ao painel web com usuário administrador.', 'governanca', 'portal_cliente',
     'disponivel', 'incluso', true, true, 205)
  ON CONFLICT (codigo) DO UPDATE SET
    nome = EXCLUDED.nome,
    descricao_publica = EXCLUDED.descricao_publica,
    categoria = EXCLUDED.categoria,
    modulo = EXCLUDED.modulo,
    status_ciclo_vida = EXCLUDED.status_ciclo_vida,
    modelo_cobranca = EXCLUDED.modelo_cobranca,
    ativo = true,
    visivel_publicamente = true,
    atualizado_em = now()
  RETURNING id, codigo, nome
),
funcs AS (
  SELECT id, codigo, nome FROM upsert_func
  UNION
  SELECT id, codigo, nome FROM public.funcionalidades
   WHERE codigo = 'painel_administrador'
)
INSERT INTO public.plano_funcionalidades
  (plano_id, funcionalidade_id, disponibilidade, exibir_no_card, texto_publico, ordem_exibicao)
SELECT
  p.id,
  f.id,
  CASE
    -- Solo: sem painel. Qualquer outro plano (Autônomo + Admin e empresas)
    -- inclui o painel; ajuste fino posterior é do catálogo/override.
    WHEN lower(p.nome) LIKE '%solo%' THEN 'indisponivel'
    ELSE 'incluida'
  END,
  true,
  f.nome,
  205
FROM public.planos p
CROSS JOIN funcs f
ON CONFLICT (plano_id, funcionalidade_id) DO UPDATE SET
  disponibilidade = EXCLUDED.disponibilidade,
  exibir_no_card = EXCLUDED.exibir_no_card,
  texto_publico = EXCLUDED.texto_publico,
  ordem_exibicao = EXCLUDED.ordem_exibicao,
  atualizado_em = now();
