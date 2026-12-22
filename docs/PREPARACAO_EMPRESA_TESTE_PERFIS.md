# Preparação da empresa TESTE-PERFIS-20261212 (antes dos testes por perfil)

Ordem decidida por Jordão em 2026-12-21: **montar a empresa por completo
antes** de validar perfil por perfil. O Comercial não lança ativo nem
vincula motorista (só `fleet.view`); esse é o trabalho de quem tem
`fleet.manage` — Gestor da Empresa, Gerente de Frota, Gerentes
Filial/Regional/Nacional ou Administrador.

## O que precisa estar pronto

1. **Usuários/perfis (11):** Administrador, Gestor da Empresa, Comercial /
   Mesa de Frete, Operador, Gerente de Frota, Gerente de Filial, Gerente
   Regional, Gerente Nacional, Financeiro, Motorista e Embarcador
   (criados em 2026-12-12; conferir pela consulta 3 do script). Senhas de
   conta de teste nunca são trocadas/resetadas.
2. **Ativos:** 10 cavalos + 10 carretas graneleiras de **50 t**
   (capacidade total 500 t: cobre o teste simples de 50 t e o lote de
   500 t com vagas reais).
3. **Composições:** 10 conjuntos cavalo + carreta ativos.
4. **Vínculos:** cada motorista aprovado vinculado a uma composição —
   é o vínculo que faz a Mesa enxergar a capacidade de 50 t por
   candidato. Hoje há poucos motoristas aprovados; para o lote de 500 t
   fechar com 10 aceites reais, cadastrar os motoristas que faltam pelo
   fluxo normal (Motoristas → cadastrar/convite, pelo Gestor/Gerente de
   Frota) e reexecutar o script (ele vincula os novos sem duplicar).

## Como executar (fluxo normal, sem escrita ad hoc)

Opção A — script idempotente (recomendada para montar de uma vez):

1. Supabase (logado via GitHub) → SQL Editor → colar
   `backend/scripts/preparacao-empresa-teste-perfis.sql` → Run.
2. Conferir as 4 consultas finais: 10 carretas / 500 t; composições com
   motorista; lista de usuários/perfis; motoristas aprovados × vinculados.
3. Reexecutar é seguro: não duplica ativo, composição nem vínculo.

Opção B — pela tela, como Gerente de Frota/Gestor (valida o próprio
fluxo de Frota): Frota → Cadastrar ativo (cavalo e carreta com
capacidade 50 t) → montar composição → atribuir motorista. Repetir para
os conjuntos necessários.

## Depois da preparação, retomar o teste

1. **Comercial** lança 50 t sem motorista → confirmar na prévia
   (capacidade 50 t conhecida, 1 caminhão) → lançamento fica
   **aguardando aprovação do gestor** (opção ligada nesta empresa).
2. **Gestor** aprova na Mesa de Frete (etapa Gestor) → chamada despacha
   e o motorista vinculado recebe a oferta.
3. **Motorista** aceita no app → frete nasce → Operador/Torre acompanha.
4. Repetir com **500 t** para o lote (vários aceites).

## Embarcador não aparece na lista de usuários?

Diagnóstico (2026-12-21): a lista de usuários abria em "Todas as
contas" ignorando o `empresa_id` da subpágina, e os órfãos do Auth
inflavam "Administradores" da aba Pessoas — ambos corrigidos no
painel/backend. Se mesmo filtrando pela empresa o Embarcador não
aparecer, rode a conferência 5 do script: se ele estiver com
`empresa_id` nulo, é dado faltante e o UPDATE guardado (comentado no
script, idempotente) faz o vínculo uma única vez, sem trocar senha.
