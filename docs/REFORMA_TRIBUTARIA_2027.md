# Reforma Tributária do Consumo — preparo para jan/2027

> Macrofrente de 2026-12-12 (pedido de Jordão): deixar o Matopiba Log pronto
> para a relação tributária vigente a partir de janeiro de 2027, com os
> campos/indicadores na área Financeiro. **Preparo, não apuração nem
> emissão**: nenhum documento fiscal é emitido pelo sistema nesta frente;
> o gate fiscal (homologação do leiaute + validação do contador) segue
> fechado. Alíquota que depende de regulamentação é parâmetro editável,
> nunca número cravado como definitivo.

## 1. O que foi entregue

- **Página Financeiro → Tributação** (rota mantida por compatibilidade:
  `/financeiro/reforma-tributaria`; escopo: empresa selecionada),
  nos cards de métrica compartilhados: fase atual da transição, CBS estimada
  de 2027, próximo marco do calendário e perfil fiscal da empresa.
- **Perfil fiscal da empresa**: regime (Simples puro, Simples híbrido, Lucro
  Presumido, Lucro Real, MEI), CNAE principal, UF/município, inscrição
  estadual, contador responsável e quais documentos emite (CT-e/MDF-e/NF-e).
- **Parâmetros tributários editáveis por vigência**: referência CBS 2027,
  IBS estadual/municipal de referência 2029+, PIS/Cofins e ICMS/ISS atuais
  do frete, percentual de custos creditáveis, crédito presumido do
  transportador autônomo (CBS/IBS), split payment e destaque nos documentos.
- **Simulador de impacto no frete/margem** rotulado como estimativa:
  débitos CBS/IBS, ICMS/ISS residual pelo fator da transição, créditos
  (custos, presumido do autônomo, combustível manual), carga atual x nova,
  diferença, preço para manter o líquido e margem estimada, com avisos do
  que ainda depende de regulamentação.
- **Calendário/alertas da transição** com data, ação recomendada e fonte
  oficial de cada marco; status passado/próximo/futuro calculado na leitura.
- **Destaque CBS/IBS preparado** para CT-e, CT-e OS, MDF-e, NF-e e NFS-e
  (alíquota e valor por tributo, local da operação), com emissão
  explicitamente bloqueada pelo gate fiscal.
- **Backend** `GET/PUT /fiscal/reforma-tributaria`,
  `POST /fiscal/reforma-tributaria/simular` e
  `POST /fiscal/reforma-tributaria/destaque-documento`, com permissões
  `finance.tax.view`/`finance.tax.manage` (Administrador, Gestor e
  Financeiro gerenciam; Comercial/Mesa de Frete visualiza) e fallback de
  leitura pelo financeiro operacional antes da migration 096.
- **Auditoria (§12)**: toda alteração de perfil/parâmetros grava
  antes/depois em `empresa_configuracao_fiscal_events`, além da auditoria
  global de operador. **Notificações (§14)**: administradores da empresa
  são notificados da mudança (exceto o ator).
- **Migration 096** aditiva/idempotente (`empresa_configuracao_fiscal` +
  eventos + RLS + seed das permissões). Antes dela: leitura devolve os
  padrões, o simulador funciona e a escrita responde 503 com erro claro —
  sem regressão no restante do sistema.

## 2. Cronograma da transição (fontes oficiais)

| Período | Regra | Fonte |
|---|---|---|
| 2026 | Ano de teste: CBS 0,9% e IBS estadual 0,1%, compensáveis com PIS/Cofins; recolhimento dispensado para quem cumpre as obrigações acessórias; alíquotas de teste não se aplicam ao Simples Nacional | LC 214/2025, arts. 343, 346 e 348 |
| 03/08/2026 | Destaque CBS/IBS obrigatório na emissão de NF-e, NFC-e, CT-e, CT-e OS, MDF-e etc. (regime regular); Simples Nacional a partir de 01/01/2027 | Ato Conjunto RFB/CGIBS nº 4/2026 (Portal CT-e) |
| set–out/2026 | Opção pelo Simples Nacional para 2027 até 15/10/2026; opção pelo regime regular de CBS/IBS (Simples híbrido) para o 1º semestre de 2027 até 30/10/2026; cancelamento até 20/12/2026 | Resoluções CGSN nº 186/2026 e nº 194/2026; Receita Federal e CGIBS |
| 28/10/2026 | TCU aprova o cálculo da alíquota de referência da CBS para 2027: **11,3%**; a fixação é do Senado Federal por resolução (prazo divulgado pelo TCU: até 15/12/2026) | TCU, TC 006.529/2026-7; LC 214/2025, art. 349 |
| 01/01/2027 | CBS cobrada (referência menos 0,1 p.p. em 2027–2028); PIS/Pasep e Cofins extintos; IPI a zero exceto Zona Franca de Manaus; IBS 0,05% estadual + 0,05% municipal | ADCT art. 126; LC 214/2025, arts. 344 e 347 |
| 02/02/2027 | Início previsto da cobrança do Imposto Seletivo, com alíquotas de 2027 na MP nº 1.399/2026 (pendente de conversão em lei) | LC 214/2025, arts. 409–424 e Anexo XVII; MP 1.399/2026 |
| 2027–2028 | Split payment em implantação gradual; obrigatoriedade prevista a partir de 2028, a confirmar em ato RFB/CGIBS | LC 214/2025, arts. 31–35 |
| 2029–2032 | ICMS e ISS reduzidos a 9/10, 8/10, 7/10 e 6/10; IBS pela alíquota de referência do destino (recalculada ano a ano) | ADCT art. 128; LC 214/2025, arts. 349–369 |
| 2033 | ICMS e ISS extintos; modelo pleno CBS + IBS + Imposto Seletivo | ADCT art. 129 |

## 3. Impacto específico no transporte de cargas

- **Sem alíquota reduzida geral** para o frete de carga: CBS/IBS pela
  alíquota padrão do regime. A redução de 60% existente é para transporte
  coletivo de passageiros e outros regimes diferenciados, não para carga.
- **Local da operação = entrega ao destinatário** constante no documento
  fiscal (LC 214/2025, art. 11, VII): o IBS é do destino, o que torna a
  rota/UF-município de entrega dado fiscal relevante na precificação.
- **Base de cálculo** é o valor da operação, sem CBS/IBS e, de 2026 a 2032,
  sem ICMS/ISS/PIS/Cofins (art. 12, § 2º, I e V).
- **Créditos amplos no regime regular** (não cumulatividade, art. 47),
  condicionados em regra à extinção do débito na etapa anterior — daí a
  importância do split payment e do recolhimento pelo adquirente.
- **Combustível é regime específico monofásico** (arts. 172–180): incidência
  única por quantidade x alíquota específica. O crédito de quem consome
  (transportadora) considera o valor registrado no documento do fornecedor,
  limitado à quantidade x alíquota específica — **nunca** um percentual
  sobre o preço pago no posto. Por isso o simulador recebe o crédito de
  combustível como valor manual estimado.
- **Crédito presumido do transportador autônomo** pessoa física não
  contribuinte ou MEI (art. 169): percentuais definidos anualmente por ato
  conjunto MF/CGIBS até setembro, vigendo no ano seguinte; documento deve
  discriminar valor pago, crédito presumido e valor líquido fiscal.
- **Exportação**: transporte de cargas vinculado direta e exclusivamente à
  exportação tem tratamento de exportação de serviços (art. 80) — validar
  caso a caso com o contador antes de parametrizar alíquota zero.
- **Imposto Seletivo**: incide uma única vez, sem crédito, sobre a lista
  fechada do Anexo XVII. Caminhões ficam fora; automóveis e utilitários de
  carga leves (picapes) entram, com alíquota graduada — impacto na compra
  de veículos leves da frota, não no frete.
- **Simples Nacional**: CBS/IBS passam a integrar o regime; a empresa pode
  optar por recolher CBS/IBS pelo regime regular (híbrido), o que tende a
  importar para quem vende frete para outras empresas que aproveitam
  crédito. A decisão é do contador/empresa e fica registrada no perfil.
- **Documentos**: leiautes do CT-e/CT-e OS/GTV-e adequados pelas Notas
  Técnicas RTC do Portal CT-e (NT 2025.001 e NT 2026.002/2026.004/2026.005);
  campos de split payment nos documentos ainda são preparatórios, sem
  exigência de preenchimento em produção em 2026.

## 4. Lacunas e gates (não inventar número)

1. **Alíquota de referência da CBS 2027**: calculada pelo TCU em 11,3%;
   aguarda resolução do Senado. Atualizar o parâmetro quando publicada
   (a página mostra a fonte e a data do cálculo).
2. **IBS de referência 2029+ e alíquotas de destino** (UF/município):
   dependem de cálculo TCU/Senado e da lei de cada ente. Parâmetros nascem
   vazios e o simulador avisa o resultado parcial.
3. **Percentuais do crédito presumido do autônomo** (art. 169, § 4º):
   ato anual MF/CGIBS; parametrizar quando divulgado.
4. **Split payment**: cronograma de obrigatoriedade e leiaute final dependem
   de ato conjunto RFB/CGIBS; o parâmetro só sinaliza o fluxo de caixa.
5. **Imposto Seletivo**: alíquotas de 2027 estão em MP pendente de
   conversão; não usar como definitivo em decisão de compra sem conferir.
6. **Emissão fiscal em produção** (CT-e/MDF-e/NF-e com destaque): gate
   fechado até homologação do leiaute no ambiente de testes, certificado,
   emissor validado e aceite do contador. Esta frente só prepara os campos.
7. **Apuração/escrituração** (declaração assistida, créditos, ressarcimento):
   fora do escopo; segue no contador/ERP até decisão de produto.
8. **ANTT**: nenhuma norma tributária específica da ANTT foi localizada
   para a transição; piso mínimo de frete e RNTRC não mudam por esta
   reforma. Reconfirmar se surgir ato novo.

## 5. Fontes oficiais consultadas (2026-12-12)

- Emenda Constitucional nº 132/2023 (ADCT arts. 124–133) e Lei Complementar
  nº 214/2025 compilada (com alterações da LC nº 227/2026) — Planalto:
  https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214compilado.htm
- Decreto nº 12.955/2026 (regulamento da CBS) — Planalto:
  https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2026/decreto/d12955.htm
- Receita Federal — prazo de opção pelo Simples Nacional em setembro/2026:
  https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/agosto/prazo-para-solicitacao-pelo-simples-nacional-sera-em-setembro-de-2026
- Receita Federal — alerta de abertura do prazo de opção (01/09/2026):
  https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/setembro/receita-federal-alerta-comeca-hoje-o-prazo-para-opcao-pelo-simples-nacional-e-para-a-escolha-do-modelo-de-recolhimento-do-ibs-e-da-cbs-em-2027
- CGIBS — novos prazos de opção Simples/regime regular para 2027
  (Resolução CGSN nº 194/2026):
  https://www.cgibs.gov.br/embora-os-periodos-sejam-parecidos-tratam-de-escolhas-diferentes-por-isso-e-importante-entender-cada-situacao
- TCU — alíquota de referência da CBS de 11,3% para 2027 (28/10/2026):
  https://portal.tcu.gov.br/imprensa/noticias/tcu-calcula-aliquota-de-referencia-de-113-para-novo-tributo-sobre-consumo
- Portal CT-e (Receita Federal/CONFAZ) — Ato Conjunto RFB/CGIBS nº 4/2026 e
  Notas Técnicas RTC do CT-e/MDF-e:
  https://www.cte.fazenda.gov.br/portal/informe.aspx?informe=162

Fontes secundárias (imprensa/consultorias) foram usadas só para localizar
os atos oficiais acima; nenhum número desta página vem delas sem lastro no
texto legal ou no ato citado.
