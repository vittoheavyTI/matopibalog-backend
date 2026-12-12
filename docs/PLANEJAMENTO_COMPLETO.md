# Planejamento completo — Matopiba Log (doc vivo)

> Atualizado em 2026-12-12, junto do preparo da Reforma Tributária.
> Este é o **mapa único de frentes**: ordem de macrofrentes, dependências,
> gates e critérios de pronto. O detalhe de cada frente continua no seu
> documento próprio (linkado) — aqui não se duplica conteúdo, só estado e
> sequência. Estrutura do que já existe: `docs/ESTRUTURA_SISTEMA_ATUALIZADA.md`.
> Regra de trabalho: **uma macrofrente por vez**; fechar a aberta antes de
> abrir a próxima, salvo gate externo que trave a frente (aí registra-se o
> bloqueio e avança-se para a seguinte da fila, sem declarar a travada pronta).

## 1. Critérios de pronto (valem para toda frente)

Nenhuma frente é declarada pronta sem **todas** as evidências abaixo.
CI verde, merge, health check ou teste isolado **não** equivalem a
produção validada — lição dos falsos positivos já registrados.

1. **Teste de produção como operador**: fluxo real executado em produção
   com conta/tenant de teste controlado, incluindo erro, vazio, permissão
   negada e idempotência (repetir a ação não duplica efeito).
2. **Validação visual na tela real logada** (desktop e, quando aplicável,
   tablet/celular): layout, pt-BR/ortografia, todos os botões, filtros e
   modais auditados; nenhum elemento morto ou redundante.
3. **Auditoria (§12) e notificações (§14)**: toda escrita registrada com
   antes/depois e quem precisa saber/agir é notificado, exceto o ator.
   Cancelar/excluir só com permissão elevada e trilha preservada.
4. **Sem falso positivo**: o relatório da frente distingue fato verificado,
   hipótese e o que não foi possível verificar; pendência de validação
   visual/migration é declarada como pendência, não como entrega.
5. **Docs vivos atualizados** no fechamento: este planejamento, a
   estrutura do sistema e o documento da frente; item concluído sai da
   lista de pendentes.
6. **Migration** (quando houver): aditiva e idempotente, backup confirmado
   antes, fallback pré-migration sem regressão, e aplicação em produção
   registrada com evidência — código mergeado sem migration aplicada é
   "aguardando migration", não "em produção".

### Gates permanentes (só Jordão destrava)

- **Gasto** (plano pago, VPS, provedor, certificado) e **exclusão
  destrutiva** (tenant, dado real, origem de outro sistema).
- **Segredos/credenciais**: chaves Asaas, certificado digital, tokens de
  ERP/provedor fiscal — entram pelo cofre/fluxo seguro, nunca no chat.
- **Emissão fiscal em produção** (CT-e/MDF-e/NF-e/CIOT): só após
  homologação do leiaute, ambiente de testes validado e aceite do contador.
- **Mudança material de produto** (preço, modelo de cobrança da rede,
  remoção de página/fluxo em uso) e **novo acesso amplo** a conta/serviço.

## 2. Estado resumido: produção x planejado

| Área | Em produção (verificado no repo) | Planejado / pendente |
|---|---|---|
| Operação | Fretes/viagens, Torre de Controle, Frota, Motoristas, Campanhas, Central de Pendências + SLA configurável, Mesa de Frete (estimativa + lançamento p/ aprovação) | Rota Inteligente completa na criação, fracionamento/multi-coleta, oferta estilo Uber fechada |
| Perfis | Administrador, Gestor, Operador, Gerente de Frota, Financeiro, Motorista, Comercial; Filial/Regional/Nacional e Embarcador habilitados na UI (etapas 1–3) | Páginas por escopo dos gerentes, auditoria final páginas × perfis (etapas 4–7) |
| Portais | Embarcador (solicitação/documentos), Parceiro (fundação gated), app do motorista | Fluxo solicitação→frete fechado, disponibilidade/agendamento e overflow da rede |
| Financeiro | Assinaturas, Faturas, Inadimplência, Rentabilidade, Acerto, Minhas Faturas, Reforma Tributária (preparo) | Asaas em produção (gate), apuração fiscal/escrituração |
| Fiscal | Destaque CBS/IBS **preparado** (sem emissão) | CT-e/MDF-e/NF-e/CIOT no fluxo via ERP/provedor, após homologação |
| Plataforma | Dashboard editável (pessoal + modelo da empresa), interface editável, auditoria global, notificações, backup no Drive com upload+checksum | Restore testado, validação em aparelho físico, limpeza de tenants de teste |

## 3. Fila de macrofrentes (ordem, dependências e gates)

### Frente 0 — Fechar o que está aberto (imediato)

- **Tributário 2027 (esta entrega)**: página, parâmetros, simulador,
  calendário e destaque preparado. Falta: aplicar a **migration 096** em
  produção (gate: SQL Editor do Supabase, com backup confirmado),
  validação visual logada e conferência do perfil/parâmetros com o
  contador de cada empresa. Atualizar a referência CBS quando o Senado
  publicar a resolução. Detalhe: `docs/REFORMA_TRIBUTARIA_2027.md`.
- **Migrations 093/094** (Gestor e Comercial): confirmar aplicação em
  produção e presença dos perfis nas empresas; validação visual das
  etapas 1–3 de páginas por perfil.
- **Backup — teste de restore**: upload+checksum no Drive confirmados;
  falta restaurar em ambiente descartável e registrar evidência
  (`docs/runbook_backup_restore.md`). Sem restore testado, backup é
  hipótese, não garantia. Gate: chave privada `age` fora do Railway/chat.
- **Dashboard/interface**: validação visual do último round (cards
  relógio/velocímetro, editor) na tela real.

### Frente 1 — Páginas por perfil, etapas restantes (4–7)

Detalhe: `docs/MACROFRENTE_PAGINAS_POR_PERFIL.md`.

4. **Estrutura Operacional completa** (ver Frente 3) e páginas dos
   gerentes por escopo (Filial/Regional/Nacional).
5. **Portal da Parceira**: disponibilidade/agendamento + overflow (Frente 4).
6. **Fiscal no fluxo** após homologação (Frente 5).
7. **Auditoria final páginas × perfis**: remover/fundir página sem dono;
   migrar cards próprios restantes (Frota, Relatórios, Minhas Faturas,
   Billing/Planos/Promoções/Funcionalidades, portal) para o `ResumoCard`.
- Dependências: Frente 0 fechada. Gate: decisão de Jordão ao remover
  página/fluxo em uso.

### Frente 2 — Fluxo de frete ponta a ponta

Detalhe: `docs/PLANEJAMENTO_FLUXO_FRETE_PONTA_A_PONTA.md`.

- **Rota Inteligente dentro da criação do frete** (sem página solta):
  profissional da fazenda lança com pedágios, combustível, paradas, sono,
  agendamento e retorno; gestor aprova; motoristas escolhem estilo Uber.
  Hoje a Mesa de Frete estima e lança para aprovação — falta o fluxo
  fechado criação→aprovação→oferta→aceite→execução→entrega.
- **Fracionamento e multi-coleta** calculados automaticamente, com
  filtros editáveis (quem pode pegar cada fração).
- **Portal Embarcador ligado ao fluxo**: solicitação vira frete aprovado,
  com documentos e acompanhamento no padrão visual novo; perfil
  Embarcador interno coerente com o portal externo.
- Dependências: perfis (Frente 1, etapas 1–3 feitas); precificação usa o
  simulador tributário da Frente 0. Gates: provedor de rota/mapas com
  custo (decisão de gasto), regras de oferta/cancelamento (decisão de
  produto).

### Frente 3 — Estrutura Operacional: matriz, filiais e escopo

Detalhe: `docs/PLANEJAMENTO_MATRIZ_FILIAIS_REDE_PARCEIRAS.md`.

- Filiais com **CNPJ próprio e centro de custo**, configuração simples
  para o gestor (avançado só para quem precisa), ativação segura sem
  quebrar empresas de uma unidade só.
- **Enforcement de escopo** operacional (filial/região) nas leituras e
  escritas, com teste de fronteira entre escopos.
- Páginas dos gerentes por escopo nascem daqui (Frente 1, etapa 4).
- Dependências: nenhuma externa. Gate: migration aditiva + backfill
  idempotente com backup; decisão de Jordão sobre modelo de cobrança
  por filial, se houver.

### Frente 4 — Rede de parceiras e transbordo (overflow)

Detalhe: `docs/PLANEJAMENTO_MATRIZ_FILIAIS_REDE_PARCEIRAS.md` §4.

- Excedente além da frota própria ofertado estilo Uber/iFood a
  **transportadoras parceiras** (cadastro com documentos e nº de
  caminhões, página de disponibilidade e agendamento) e, se decidido,
  a autônomos no app.
- Confiança/regras: quem vê preço, adjudicação, cancelamento, avaliação;
  convidada entra grátis; cobrança da rede pública a definir (tendência:
  mensalidade).
- Dependências: Frente 2 (oferta/aceite) e Frente 3 (escopo). Gates:
  decisão de Jordão sobre monetização e preço/adjudicação; LGPD dos
  documentos das parceiras.

### Frente 5 — Fiscal no fluxo: CT-e, MDF-e, NF-e, CIOT

- Orquestrar emissão via **ERP/provedor** (Matopiba não vira emissor
  primário sem decisão expressa): criação, retorno, vínculo do documento
  ao frete e destaque CBS/IBS já preparado na Frente 0.
- CIOT/vale-pedágio e documentos do transporte conforme o tipo de
  contratação (autônomo x frota própria x parceira).
- Dependências: Frente 0 (parâmetros/destaque), Frente 2 (frete fechado).
  **Gates duros**: homologação do leiaute em ambiente de testes,
  certificado digital e credenciais do provedor (cofre), aceite do
  contador, decisão de gasto do provedor. Nada emite em produção antes.

### Frente 6 — Documentos de motoristas e alertas de vencimento

Detalhes: `docs/PLANEJAMENTO_USUARIOS_DOCUMENTOS_MOTORISTAS.md` e
`docs/PLANEJAMENTO_ALERTAS_VENCIMENTO.md`.

- Documentos obrigatórios no primeiro acesso ao app: lista padrão do
  gestor, ajuste por motorista/lote, liberação configurável pela empresa
  (padrão recomendado: após aprovação do operador; exceção urgente
  auditada).
- **Alertas padrão de vencimento** (documentos, CNH, exames, licenças):
  responsável, escalonamento e anti-spam, integrados à Central de
  Pendências e às notificações (§14).
- Dependências: Central/auditoria/notificações já em produção. Gate:
  LGPD (documento pessoal) e decisão sobre bloqueio x aviso.

### Frente 7 — Importação, OCR e IA guiada

Detalhe: `docs/PLANEJAMENTO_IMPORTACAO_OCR_IA.md` e
`docs/VISAO_IA_E_DIFERENCIAL_MATOPIBA.md`.

- Importação em massa (CSV/XLSX/XML/PDF/Word) com mapeamento, prévia,
  validação, duplicidades, relatório de erros e idempotência.
- OCR por foto/documento com conferência humana; assistente de IA que
  guia operador/motorista (inclusive não alfabetizado) no fluxo normal
  automatizado e trata exceções como agente dentro da operação.
- Dependências: fluxos das Frentes 2–3 estáveis (IA guia o que já
  funciona; não mascara fluxo quebrado). Gates: custo de provedor de
  IA/OCR, LGPD de documentos importados.

### Frente 8 — Central, auditoria e notificações (evolução contínua)

- Central de Pendências já em produção com SLA configurável; evoluir
  contadores do Dashboard, SLA por tipo e resolução/agendamento em um
  clique, sempre com auditoria e notificação a quem age.
- Auditoria global de operadores e trilha por entidade como padrão de
  toda frente nova (critério de pronto §1), não como frente separada.
- Dependência: nenhuma; entra como requisito transversal das demais.

### Frente 9 — Qualidade de produção: aparelho físico e limpeza

- **Validação em aparelho físico** (Android): câmera/scanner, GPS, push,
  menu flutuante e fluxos do motorista; emulador em CI cobre abertura até
  o login, não substitui o aparelho. Sem emulador local (máquina fraca):
  aparelho via ADB ou CI em nuvem.
- **Limpeza de tenants/usuários de teste**: somente após Jordão validar
  quais usa; preservar o tenant de evidência e os dados
  `TESTE-FROTA-20261211` até instrução contrária. Gate: exclusão
  destrutiva — lista exata aprovada antes de apagar qualquer coisa.
- **Performance/latência**: manter o padrão (payload enxuto, cache,
  skeleton, atualização otimista) sem VPS até receita justificar
  (`docs/LATENCIA_MACROFRENTE.md`, `docs/INFRA_VPS_BACKLOG.md`).

### Gates comerciais transversais

- **Asaas em produção** (assinaturas/faturas): credenciais no cofre,
  webhook validado, teste com valor real mínimo aprovado por Jordão.
- **NFS-e da plataforma** (entidade jurídica/CNAE da Matopiba) e demais
  relatórios-alvo (espelho, histórico, consumo): decisão de produto.

## 4. Como manter este documento

Ao fechar cada macrofrente: mover o item para "produção" com evidência
(PR/merge, migration aplicada, teste de produção e validação visual),
atualizar a fila e a estrutura do sistema, e registrar gate que continua
aberto. Documento desatualizado é defeito.
