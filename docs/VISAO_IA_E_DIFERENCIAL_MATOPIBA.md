# Visão consolidada — IA, automação e diferencial do Matopiba Log

> Registrado em 2026-12-11 a pedido de Jordão. Documento de visão e
> posicionamento: consolida a ideia central do produto e a pesquisa de
> mercado sobre IA/agentes em TMS e logística rodoviária (Brasil e mundo).
> Não é funcionalidade implementada; é a direção que orienta as
> macrofrentes. Complementa `PLANEJAMENTO_IMPORTACAO_OCR_IA.md`,
> `PLANEJAMENTO_FLUXO_FRETE_PONTA_A_PONTA.md` e
> `PLANEJAMENTO_MATRIZ_FILIAIS_REDE_PARCEIRAS.md`.

---

## 1. A tese central (nas palavras do dono do produto)

O Matopiba Log **não quer brigar com ERPs grandes** nem ser "mais um
sistema para várias pessoas alimentarem". Digitalizar a planilha de papel
não basta. A proposta é **diminuir a carga de trabalho dos operadores**:
um sistema inteligente, totalmente operacional, que realmente ajuda —
monitora, organiza, ajuda na agenda, resolve problemas e gargalos,
diminui o tempo de atuação dos profissionais e entrega a finalização do
trabalho com excelência.

Em uma frase de posicionamento:

> **O Matopiba Log vende horas devolvidas ao operador, não telas.**

Toda funcionalidade nova deve responder: *quantos minutos/horas de
trabalho manual isto elimina, para qual perfil, medido como?* Se a
resposta for "nenhum, só registra melhor", é cadastro — necessário, mas
não é diferencial e não lidera o roadmap.

## 2. Arquitetura da automação: determinístico primeiro, IA nas exceções

A ideia consolidada tem **três camadas**, nesta ordem de confiança:

### Camada 1 — Fluxo determinístico automatizado (a base, tem que ser perfeita)

O fluxo normal da operação roda **sem IA e sem depender de ninguém
lembrar**: regras, estados, cálculos, prazos/SLA, notificações,
idempotência, auditoria. Exemplos: criação do frete com rota/custos,
aprovação do gestor, oferta a motoristas/parceiras, fracionamento,
documentos (NF-e/CT-e/MDF-e via ERP), Central de Pendências com SLA,
alertas de vencimento, backup. Se o fluxo determinístico falha, nenhuma
IA salva — por isso ele é construído e testado primeiro, página a
página, 100% funcional em produção.

### Camada 2 — IA nas situações extras (exceções e gargalos)

Onde a regra não alcança, a IA entra: monitorar desvios, prever atraso,
detectar gargalo antes de virar problema, organizar agenda e fila de
pendências por impacto, sugerir resolução (reagendar, trocar motorista,
acionar parceira, frete de retorno), ler documento/foto, orientar
operador e motorista (inclusive quem tem baixa letramento digital) por
voz e câmera. A IA **propõe e prepara**; a execução segue os limites da
seção 3.

### Camada 3 — Agente sob comando do usuário

Além do monitoramento, o usuário pode **pedir** ao agente que faça algo
dentro da operação ("reorganize as coletas de amanhã", "cobre os
documentos vencidos dos motoristas da filial X", "monte a oferta para as
parceiras desta demanda"). O agente executa usando as mesmas ferramentas
e permissões do próprio usuário — nunca mais do que ele poderia fazer
manualmente — e devolve o resultado com o que foi feito.

## 3. Limites inegociáveis do agente (aprovação, auditoria, reversão)

Autonomia sem governança vira risco operacional e jurídico. Regras:

1. **Níveis de autonomia por tipo de ação**, configuráveis pela empresa:
   observar → recomendar → executar com aprovação → executar sozinho
   (só tarefas rotineiras e reversíveis). O padrão nasce no nível mais
   conservador e sobe com evidência.
2. **Aprovação humana obrigatória** para: compromisso financeiro acima
   de alçada, emissão/cancelamento de documento fiscal, exclusão ou
   cancelamento de registros, mudança de permissão, comunicação externa
   em nome da empresa fora de modelos aprovados, qualquer ação
   irreversível.
3. **Auditoria total**: toda ação do agente entra no mesmo relatório de
   auditoria dos operadores (quem pediu, qual agente, o quê, antes/
   depois, motivo, quando, origem) — regra global §12 de
   `docs/agents/AGENTS.md`. Ação de IA sem trilha não existe no sistema.
4. **Notificação** aos responsáveis pelo que o agente fez ou propôs,
   sem spam e sem notificar o próprio solicitante (regra §14).
5. **Reversão/undo** sempre que tecnicamente possível, com janela e
   registro; quando não for reversível, aprovação prévia (item 2).
6. **Permissão herdada**: o agente age com a identidade e o escopo
   (empresa/filial/região) de quem pediu; nunca enxerga outro tenant.
7. **Kill switch** por empresa e por tipo de agente: desligar a IA
   nunca pode parar a operação — a camada 1 continua sozinha.
8. **Custo controlado**: orçamento de IA por empresa/mês, com medição
   por tarefa; tarefa que custa mais do que a hora que devolve é
   redesenhada ou desligada.

## 4. O que já existe no mercado (pesquisa 2026-12-11)

Resposta curta: **sim, já existem sistemas com IA/agentes atuando na
operação** — a ideia não é inédita no mundo, e fingir que é seria erro.
O que muda é **quem** atende, **a que preço/complexidade** e **quão
fechado** é o fluxo. Resumo do que foi encontrado:

### Brasil

- **nstech — Torre de Controle Agêntica** (lançada out/2026, sobre a
  rede TNS): agentes monitoram, entendem, decidem, agem e aprendem, com
  4 níveis de autonomia (observar, recomendar, executar com aprovação,
  autônomo em rotinas); afirma elevar de 30 para até 500 ativos por
  cadeira operacional; ecossistema declarado de 75 mil clientes e 2,4
  milhões de motoristas. É o concorrente conceitual mais próximo no
  Brasil — porém voltado a grandes embarcadores/transportadoras e à
  orquestração em rede deles.
- **Loadsmart AI** (fundadores brasileiros, operação nos EUA; oferta ao
  mercado corporativo brasileiro anunciada em 2026): 11 agentes
  especializados (documentos, rastreio/status, falha de tender e
  re-oferta, auditoria de carga, claims, agendamento/reagendamento,
  detention, pátio etc.) executando dentro dos sistemas que o cliente já
  usa (API/EDI/MCP), com autorresolução declarada de ~80% e especialistas
  humanos fechando as exceções. Modelo: agente como serviço sobre o TMS
  existente, para grandes embarcadores.
- **Senior Sistemas** (TMS/WMS/YMS + torre de controle; plataforma de
  agentes SARA/SARA Studio): ERP/TMS brasileiro consolidado incorporando
  agentes criáveis pelo cliente com governança. Representa o caminho dos
  ERPs grandes: IA como camada do ecossistema deles.
- **Platform Science — Virtual Tower** (lançamento no Brasil na Fenatran
  2026): torre autônoma focada em segurança/condução — telemetria e
  videotelemetria viram instrução falada na cabine; piloto declarado com
  94% dos desvios resolvidos sem escalar. Foco estreito (risco), não o
  fluxo comercial do frete.
- Marketplaces/redes (Fretebras/Frete.com, TruckPad, Cargo X, LogShare):
  matching de carga e retorno com automação crescente, mas sem fechar
  frota própria + filiais + documentos + financeiro do cliente.

### Mundo

- **Locus** (TMS "agentic"): agentes de capacidade, despacho,
  transportador, hub, cliente e settlement, com níveis de autonomia
  L1–L3, janela de undo e kill switch; forte em last-mile/enterprise.
- **project44 / FourKites**: visibilidade e ETA preditivo com agentes de
  exceção; enterprise, preço enterprise.
- **Uber Freight / DAT (ex-Convoy) / Optimal Dynamics**: matching,
  precificação e negociação automatizada (inclusive agentes de voz);
  monetizam na margem do frete (broker), não como sistema do cliente.
- **Oracle, SAP, Manhattan, Blue Yonder, Trimble, Descartes**: todos
  anunciaram agentes em 2025–2026 (documentos, conversa, workflow ou
  decisão). Anúncio virou commodity; poucos publicam governança completa
  (escopo de autonomia, trilha de decisão, rollback).

### Leitura honesta dos números de mercado

Percentuais como "80% autorresolução" ou "500 ativos por operador" são
**declarações dos fornecedores**, sem linha de base pública comparável.
Servem como direção, não como meta copiada. O Matopiba deve medir o
próprio antes/depois (seção 6).

## 5. Lacunas do mercado que o Matopiba pode ocupar

1. **Pequeno e médio transportador/agro brasileiro**: as soluções
   agênticas acima miram grande embarcador/enterprise, com implantação
   longa e preço alto. Autônomo, frota de 5–100 caminhões, filial de
   indústria no interior (ex.: LEM/MATOPIBA) não têm quem feche o fluxo
   deles de forma simples e barata.
2. **Fluxo fechado num sistema só**: venda na fazenda → rota/custo →
   aprovação → motorista próprio/agregado → overflow para parceira/
   autônomo → documentos fiscais → entrega → financeiro. Hoje isso é
   TMS + marketplace + planilha + WhatsApp + telefone.
3. **Frota própria primeiro, rede depois**: marketplaces querem a carga;
   TMS quer o cadastro. Poucos tratam "minha frota não comporta hoje"
   como evento automático de overflow com governança (ver planejamento
   matriz/filiais/rede de parceiras).
4. **Operador e motorista reais do Brasil**: baixa letramento digital,
   voz, câmera, offline, português claro, padrão de interface familiar
   (regra §13). IA que guia em vez de exigir treinamento longo.
5. **Governança visível**: auditoria de tudo (humano e IA), aprovação
   por alçada, undo, kill switch — como recurso de venda para gestor
   que teme "a IA fazendo besteira", não como rodapé técnico.
6. **Preço que cabe antes da receita**: rodar em infraestrutura enxuta
   (Railway/Supabase hoje, VPS quando houver receita), sem exigir troca
   de ERP — integrar ao ERP do cliente via API em vez de substituí-lo.

## 6. Como provar o diferencial: métrica de horas devolvidas

- Instrumentar o sistema para medir, por perfil e por fluxo: tempo entre
  demanda e motorista alocado, toques/cliques por frete fechado,
  pendências resolvidas sem intervenção, ligações/mensagens evitadas
  (proxy), tempo de fechamento documental e financeiro.
- Piloto com um cliente âncora e linha de base antes/depois; publicar o
  resultado internamente antes de prometer ao mercado.
- Cada agente novo nasce com: tarefa-alvo, linha de base, nível de
  autonomia inicial, critério de subida de autonomia e critério de
  desligamento.

## 7. Ordem de construção (sem dispersão)

1. **Camada 1 impecável num fluxo âncora** (frete ponta a ponta da
   seção 5.2), páginas por perfil sem sobra, produção validada.
2. **IA de exceção sobre esse fluxo** (monitorar, prever, propor) com
   aprovação humana — reaproveitando Central de Pendências/SLA,
   auditoria e notificações já construídos.
3. **Agente sob comando** para tarefas delimitadas e reversíveis.
4. **Rede** (parceiras/autônomos) e matriz/filiais conforme
   planejamentos próprios.
5. Autonomia maior só com evidência acumulada por tipo de ação.

Risco principal não é a ideia — é dispersão. Um fluxo perfeito para um
perfil âncora, com métrica de tempo economizado, vale mais que dez
agentes demonstrativos.

## 8. Fontes da pesquisa (consultadas em 2026-12-11)

- nstech Torre de Controle Agêntica — Portal Logweb:
  https://logweb.com.br/?p=319151 e Mundo Logística:
  https://mundologistica.com.br/artigos/como-a-torre-de-controle-agentica-muda-entrega-de-resultados-logistica
- Loadsmart AI (lançamento e agentes) — blog oficial:
  https://blog.loadsmart.com/press-release-loadsmart-ai e
  https://blog.loadsmart.com/loadsmart-ai
- Senior Sistemas logística/IA — site oficial:
  https://www.senior.com.br/noticias/senior-conclui-presenca-na-intermodal-com-solucoes-integradas-que-mitigam-gargalos-logisticos
- Platform Science Virtual Tower / torre com IA no Brasil:
  https://nexusai.com.br/torre-controle-ia-frota-caminhoes/
- Locus agentic TMS e panorama de fornecedores:
  https://locus.sh/blogs/tms-vendors-shipped-agentic-ai-2026/ e
  https://locus.sh/blogs/best-ai-powered-tms-enterprise-logistics-2026/
- Panorama de ferramentas de IA em transporte/logística:
  https://resources.rework.com/tools/ai-tools/best-ai-tools-for-logistics-2026
