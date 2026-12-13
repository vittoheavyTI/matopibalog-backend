# Macrofrente — Páginas por perfil (auditoria 2026-12-11)

Regra: página só existe se um perfil trabalha nela todo dia; resto vira
aba/card dentro da página do fluxo. Toda página nasce no padrão visual
validado (tokens, card âncora, métricas clicáveis que resolvem, gráficos
com dados reais, auditoria §12 e notificações §14).

## O que já existe (verificado no código)

### Perfis internos (templates de permissão, migration 072)
Administrador, Operador, Gerente de Frota, Gerente de Filial, Gerente
Regional, Gerente Nacional, Financeiro, **Embarcador** e Motorista.
Habilitados na UI hoje (`UI_ENABLED_TEMPLATE_KEYS`): Administrador,
Operador, Gerente de Frota, Financeiro e Motorista. Filial/Regional/
Nacional e Embarcador existem como template, mas **não são atribuíveis
pela tela** ainda — é por isso que o Embarcador "falta" para o Jordão.

### Páginas internas (painel)
Dashboard, Fretes/Viagens, Torre de Controle, Rota Inteligente (a virar
etapa da criação de frete), Frota, Motoristas/Autônomos, Operacional
(Estrutura), Campanhas, Rede de Parceiros, Solicitações de Embarcadores,
Usuários, Perfis e Permissões, Relatórios, Rentabilidade, Acerto de
Motoristas, Configurações, Minhas Faturas e Painel Administrativo
(Visão geral, Empresas e Autônomos, Planos, Funcionalidades, Contratos,
Billing, Promoções, Financeiro com Assinaturas/Faturas/Inadimplência,
Usuários, Motoristas, Relatórios, Notificações, Termos LGPD, Integrações).

### Páginas do cliente (externas)
- **Portal do Embarcador** (`/portal/embarcador`): login, ativação por
  convite, início, nova solicitação, lista, detalhe/correção, documentos
  e operação. Identidade externa própria (`shipper_portal_users`, sem
  tenant interno), migrations 080/081.
- **Portal do Parceiro** (`/portal/parceiro`): fundação da rede de
  parceiros (migration 082), gated/default-deny.
- **App do Motorista**: menu inferior flutuante, ofertas, histórico,
  avisos.
- Públicas: planos, cadastro, confirmação de e-mail.

Ou seja: páginas de cliente **existem** (embarcador/parceiro/motorista),
mas ainda não estão no padrão visual novo nem ligadas ao fluxo completo
venda → rota → aprovação → oferta → documentos → entrega.

## Lacunas por perfil
- **Comercial/Mesa de Frete**: sem perfil nem página própria (fechar frete
  na fazenda, rota/custos na criação).
- **Embarcador interno**: template existe, não habilitado na UI; portal
  externo existe, falta padrão visual + fluxo fechado.
- **Gerente de Filial/Regional/Nacional**: templates existem, escopo
  operacional ainda sem enforcement e sem CNPJ de filial/centro de custo.
- **Financeiro/Fiscal**: Financeiro operacional existe; fiscal
  (NF-e/CT-e/MDF-e/CIOT) ainda é planejamento com gate de homologação.
- **Manutenção**: dentro da Frota; avaliar página própria só se o perfil
  trabalhar nela todo dia.
- **Parceira logística**: portal fundação; faltam disponibilidade,
  agendamento e oferta de overflow.
- **Autônomo**: app existe; faltam ofertas da rede e disponibilidade.

## Ordem da macrofrente
1. Habilitar na UI os perfis já existentes (Embarcador, Filial, Regional,
   Nacional) com permissões revisadas e teste de fronteira.
2. Criar perfil Comercial/Mesa de Frete + página de fechamento com Rota
   Inteligente dentro da criação (some a página solta).
3. Portal do Embarcador no padrão visual + solicitação virando frete no
   fluxo (aprovação do gestor, oferta a motoristas/parceiras).
4. ✅ Estrutura Operacional completa (2026-12-12): filial com CNPJ validado,
   endereço/CEP/responsável/país/moeda, centro de custo ligável a unidade ou
   empresa (migration 101), setup guiado com árvore e escopos LOCAL/REGIONAL/
   GLOBAL/CORPORATIVO já existentes. Enforcement por domínio e páginas dos
   gerentes por escopo seguem como evolução com piloto multi-filial.
5. Portal da Parceira: disponibilidade/agendamento + overflow.
6. Fiscal no fluxo (ERP API, NF-e/CT-e/MDF-e) após homologação.
7. Auditoria final páginas × perfis: remover/ fundir página sem dono.

Cada etapa fecha com: produção validada na tela renderizada, auditoria,
notificação, documentação atualizada e métrica de horas devolvidas.

## Cards de métrica — padrão único (2026-12-11)
Design validado no Financeiro replicado via componente compartilhado
`ResumoCard` (âncora escura, chip de ícone, número tabular, progresso,
ação que resolve). Telas migradas/herdando: Financeiro (Visão geral,
Assinaturas, Faturas, Inadimplência), Dashboard (Pendências/SLA),
Fretes, Torre de Controle, Usuários, Configurações, Rentabilidade,
Contratos e Visão Geral administrativa. Restam cards próprios a migrar
nas próximas frentes: Frota (resumo/pendências), Relatórios, Minhas
Faturas, Billing/Planos/Promoções/Funcionalidades e portal do embarcador.

## Execução 2026-12-12 (etapas 1–3, primeira entrega)
- Etapa 1: Embarcador, Gerente de Filial/Regional/Nacional habilitados na UI
  (`UI_ENABLED_TEMPLATE_KEYS`), com teste de fronteira do Embarcador.
- Etapa 2: perfil **Comercial / Mesa de Frete** (`comercial`) + página
  `/mesa-frete`: Rota Inteligente vira etapa de estimativa dentro do
  fechamento (rota antiga `/rota` redireciona), lançamento segue para
  criação/aprovação existente. Migration `094` provisiona o template —
  **gate**: aplicar no SQL Editor do Supabase (como a 093); até lá o
  provisionamento tolera RPC ausente e empresas existentes podem não
  exibir o perfil Comercial.
- Etapa 3 (início): Portal do Embarcador ganhou cards de resumo clicáveis
  (atenção/andamento/comprovantes/total) no padrão de métricas.
- Pendente à época: aplicar migrations 093/094, validação visual logada,
  fluxo solicitação→frete fechado, etapas 4–7.

## Execução 2026-12-13 (auditoria Frente D)
- Migrations 093/094 aplicadas (Gestor/Comercial nas 43 empresas); reparo
  097/099 aplicado. PR #572 (migration 098) obsoleto pela 099 — fechar sem
  merge.
- Etapa 4 entregue e validada (PR #577, migration 101; CEP nativo #582).
  Restam enforcement de escopo e páginas dos gerentes por escopo.
- Etapa 5 (parceira): fundação existe — portal com oportunidades e
  resposta de disponibilidade, compartilhamento de lacuna de campanha —
  mas **não** há página de disponibilidade/agendamento de capacidade nem
  oferta de overflow a partir do excedente do frete. Gates: monetização/
  adjudicação (decisão de Jordão) e LGPD dos documentos da parceira.
- Etapa 6 (fiscal): nada emite; ERP Hub só `disabled`/`fake`, sem
  provedor real. Gates duros: homologação, certificado/credenciais no
  cofre, contador e gasto do provedor.
- Etapa 7: `ResumoCard` confirmado em Fretes, Torre, Usuários,
  Rentabilidade, Contratos, Visão Geral, Financeiro (via
  `FinanceiroMetricas`) e Dashboard (pendências). Restam cards próprios
  em Frota, Relatórios, Minhas Faturas, Billing/Planos/Promoções/
  Funcionalidades e portal do embarcador; remover/fundir página sem dono
  exige decisão de Jordão.
