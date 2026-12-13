# Planejamento — Matriz, filiais e rede de parceiras (overflow de demanda)

> Registrado em 2026-12-11 a pedido de Jordão. Planejamento, sem código novo.
> Complementa `PLANEJAMENTO_FLUXO_FRETE_PONTA_A_PONTA.md`.

## 1. Visão

O Matopiba Log atende do motorista autônomo à empresa com 50–100+ caminhões,
filiais em regiões/estados diferentes (Brasil e, depois, mundo). Quando a
frota própria não comporta a demanda, o excedente é ofertado automaticamente
a empresas de logística parceiras e a motoristas autônomos, no estilo
Uber/iFood de recebimento: notificação com todos os detalhes, aceite na tela,
sem o operador telefonar um a um. Ganha a empresa (não perde a carga), ganha
a parceira/autônomo (recebe demanda qualificada) e ganha a plataforma
(assinatura + taxa sobre o fluxo intermediado).

Caso real citado: filial em Luís Eduardo Magalhães–BA de empresa com sede no
Mato Grosso, fábrica de torta de algodão, frota própria insuficiente em pico.

## 2. Auditoria da Estrutura Operacional (estado atual verificado no repo)

Existe fundação, mas vazia e incompleta para matriz/filial de verdade:

- **Schema (migration 067):** `grupos_empresariais`,
  `grupo_empresarial_empresas` (empresa ativa em um grupo por vez),
  `unidades_operacionais` (filial/base), `regioes_operacionais` +
  `regiao_operacional_unidades`, `usuario_operacional_memberships`
  (LOCAL/REGIONAL/GLOBAL; GLOBAL corporativo por grupo) e
  `operational_scope_auditoria` append-only. Produção: **0 grupos, 0
  unidades, 0 memberships** — nenhuma empresa configurou.
- **Tela** `painel_web/src/pages/Operacional.tsx`: unidade só tem nome,
  código, tipo, cidade, UF e padrão; região só nome/código. **Sem CNPJ da
  filial, sem endereço, sem centro de custo, sem responsável, sem fuso/
  moeda/país.** `centro_custo` não existe no repo (0 ocorrências).
- **Autoridade:** entitlement + permissão `estrutura_operacional.gerenciar`
  + escopo, isolamento por empresa no backend — desenho correto.
- **Enforcement desligado por segurança**
  (`OPERATIONAL_SCOPE_ENFORCEMENT_GATE`): escopo existe, mas não filtra de
  fato fretes/frota/financeiro por filial ainda. Papéis formais Gerente de
  Filial/Regional/Nacional são roadmap.
- **Rede de parceiros já tem fundação:** `PARTNER_NETWORK_V1.md`, migration
  082, rotas internas e portal do parceiro com identidade única e seleção
  explícita de contexto (mesma pessoa parceira de várias transportadoras),
  permissões `partner_network.view/manage/share/respond`. Nasce
  `DEFERRED_DEFAULT_DENY`: nenhum plano inclui, nenhuma empresa tem override.
  Falta: disponibilidade/agendamento de capacidade, oferta overflow
  automática, aceite com alocação, monetização.

Conclusão: não começar do zero — completar a fundação e ligar com dados reais
de um piloto (ex.: a filial de LEM), em vez de ativar enforcement no escuro.

## 3. Matriz e filiais — desenho alvo

### 3.1 Modelo
- **Grupo empresarial** → **empresas** (matriz e filiais com CNPJ próprio são
  empresas/tenants ligados ao grupo; filial sem CNPJ próprio é unidade).
  Regra de leitura simples para o gestor: "tem CNPJ próprio? é empresa do
  grupo. Não tem? é unidade da empresa."
- **Unidade operacional:** base/filial operacional com cidade/UF/país, fuso,
  endereço, responsável, centro(s) de custo, tipos de operação.
- **Região:** agrupamento de unidades (ex.: Oeste Baiano, Centro-Oeste).
- **Centro de custo:** entidade própria, ligável a unidade/empresa, com
  código contábil/ERP; frete, manutenção, combustível e folha rateiam nele.
- **Escopos de usuário:** LOCAL (unidade), REGIONAL (região), GLOBAL
  (empresa), CORPORATIVO (grupo). Permissão efetiva = entitlement do plano
  AND permissão do perfil AND escopo — já é a regra do sistema.
- **Dados por filial:** frota, motoristas, fretes, documentos fiscais
  (emissor = CNPJ da filial), financeiro e relatórios consolidados no grupo
  ou recortados por empresa/unidade/região/centro de custo.
- **Internacional depois:** país, moeda, fuso e documento fiscal por país
  entram como campos desde já (barato agora, caro depois); operação fora do
  Brasil só com gate fiscal/legal próprio.

### 3.2 Experiência de configuração (gestor avançado, leitura simples)
- Assistente em etapas: 1) grupo/matriz → 2) filiais (CNPJ com consulta e
  preenchimento automático) → 3) unidades/regiões no mapa → 4) centros de
  custo (importar do ERP/planilha) → 5) pessoas e escopos → 6) revisão em
  árvore visual matriz → região → filial → unidade.
- Empresa pequena não vê nada disso: sem grupo configurado, o sistema segue
  como hoje (decisão D-070 mantida).
- Toda mudança estrutural auditada (§12) e notificada aos gestores afetados
  (§14), sem spam.

### 3.3 Ativação segura
1. Completar campos (CNPJ, centro de custo, responsável, país/fuso).
2. Piloto com uma empresa real multi-filial; importar estrutura.
3. Ligar enforcement por domínio (frota → fretes → financeiro), com
   relatório de divergência antes de bloquear.
4. Papéis formais: Gerente de Filial, Gerente Regional, Gestor Corporativo.

## 4. Rede de parceiras — overflow de demanda

### 4.1 Fluxo ponta a ponta
1. Demanda entra (comercial/mesa, portal do embarcador ou ERP via API) e é
   fracionada em viagens/caminhões necessários.
2. Sistema tenta alocação interna: frota própria da filial → outras filiais
   do grupo → motoristas agregados/autônomos vinculados.
3. **Overflow:** o que sobra vira **oferta** para parceiras elegíveis e/ou
   autônomos da rede, com detalhes completos: rota, carga, janelas,
   documentos, valor, prazo de pagamento, exigências (equipamento, RNTRC,
   seguro, rastreador).
4. Notificação push/e-mail/painel estilo iFood/Uber: parceira aceita total
   ou parcial (ex.: 3 de 10 caminhões), com prazo de expiração da oferta e
   escalonamento automático para a próxima da fila.
5. Aceite idempotente, sem dupla alocação; contrato/ordem gerados; documentos
   (CT-e/MDF-e/CIOT/vale-pedágio conforme quem emite) no mesmo fluxo.
6. Execução acompanhada na Torre de Controle do solicitante (visão limitada
   ao frete compartilhado) e no painel/app da parceira/motorista.
7. Entrega, comprovação, faturamento e pagamento com trilha de auditoria;
   avaliação mútua alimenta o ranking de elegibilidade.

### 4.2 Disponibilidade e agendamento
- Parceira publica capacidade: quantidade/tipo de caminhões, regiões/rotas,
  janelas de data, equipamentos, restrições de carga — calendário de
  disponibilidade editável e recorrente.
- Autônomo faz o mesmo no app (onde está/estará, para onde quer ir, quando).
- IA cruza demanda × disponibilidade × histórico (pontualidade, aceite,
  preço) e ordena a fila de oferta; operador pode editar filtros e ordem.
- Previsão de pico (safra, fábrica) sugere pré-reserva de capacidade com
  parceiras antes da demanda estourar.

### 4.3 Confiança e regras
- Cadastro verificado: CNPJ/CPF, RNTRC, seguros, documentos com vencimento,
  avaliação e histórico; suspensão por inadimplência/ocorrência grave.
- Isolamento total: parceira só vê o que foi compartilhado com ela; cliente
  final e preços do solicitante não vazam além do necessário.
- Anti-desintermediação equilibrado: contato direto liberado para operar,
  mas pagamento/documentos dentro da plataforma protegem os dois lados.

## 5. Pesquisa — serviços similares (Brasil e mundo)

- **Brasil:** Fretebras/Frete.com (bolsa de cargas, grátis p/ motorista,
  receita de embarcador/comissão/fintech/TMS), TruckPad/JSL (app grátis p/
  motorista; transportadora paga assinatura e comissão transacional,
  CIOT/pagamento Pix/torre), Cargo X (enterprise, embarcador paga,
  antecipação), Carga Cheia (retorno/roteiro fixo). Padrão: **quem tem a
  carga paga; quem transporta entra grátis** — é o que enche a rede.
- **Mundo:** Uber Freight e C.H. Robinson Navisphere (broker digital, margem
  no frete, app grátis p/ carrier), J.B. Hunt 360/Schneider FreightPower
  (frota própria + overflow p/ parceiros — o modelo mais próximo do nosso),
  DAT/Truckstop (load board por assinatura), Convoy (matching automatizado;
  fechou em 2023 — lição: automação sem margem e sem operação real não se
  sustenta; sobreviventes dobraram para dentro de brokerage/TMS).
- **iFood/Uber (recebimento):** oferta com expiração, aceite em um toque,
  fila por proximidade/qualidade, avaliação mútua — transplantar a
  experiência, não o modelo trabalhista.

Diferencial Matopiba: não somos bolsa aberta nem broker — somos o **sistema
de gestão da empresa** que, ao estourar a frota, transborda para a rede sem
sair do fluxo (documentos, torre, financeiro e auditoria juntos). Isso é
mais defensável que marketplace puro.

## 6. Monetização — recomendação

1. **Cliente Matopiba (dono da demanda):** módulo "Rede de Parceiras" como
   add-on de assinatura por empresa/filial (previsível, atrativo) +
   **taxa pequena por viagem intermediada concluída** (alinhada ao valor,
   só paga quando resolve). Começar só com assinatura no piloto para não
   travar adoção; ligar a taxa quando houver volume comprovado.
2. **Parceira convidada por um cliente:** página/painel **grátis** enquanto
   atende aquele cliente (é o custo de encher a rede; quem paga é quem tem
   a carga). Limites: só vê demandas de quem a convidou.
3. **Parceira na rede aberta:** assinatura mensal acessível para ficar
   visível a toda a rede, publicar disponibilidade e receber ofertas de
   vários solicitantes; planos por nº de caminhões/regiões. Comissão só se
   um dia intermediar pagamento — evitar comissão sobre frete no início
   (fricção e risco fiscal/regulatório de broker).
4. **Autônomo no app:** grátis para receber ofertas; premium opcional
   (alertas prioritários, rotas favoritas, relatórios) depois, sem nunca
   cobrar para trabalhar.
5. **Serviços futuros:** antecipação de recebível, seguro, pagamento
   garantido — só com parceiro financeiro/fiscal adequado e gates próprios.

Valores exatos: definir após piloto com 1 cliente âncora e 3–5 parceiras,
medindo viagens transbordadas/mês e economia vs. telefone/agenciador.

## 7. IA e automação (com humano no comando)

- Matching demanda × capacidade com explicação ("por que esta parceira").
- Previsão de demanda/pico por filial e sugestão de pré-reserva.
- Preço sugerido por rota/histórico, sempre editável e dentro do piso legal.
- Assistente do operador e do motorista (voz/texto, baixa alfabetização),
  conferência documental por OCR, alertas preventivos.
- Nenhuma decisão crítica autônoma: aprovação humana em alocação, preço e
  documento, conforme regra já registrada do assistente de IA.

## 8. Ordem de construção sugerida

1. ✅ Estrutura Operacional completada em 2026-12-12 (CNPJ validado da filial,
   endereço/CEP/responsável/país/moeda, centro de custo, setup guiado com
   árvore; migration 101). Piloto multi-filial continua pendente.
2. Enforcement de escopo por domínio com dados reais.
3. Overflow manual assistido: operador seleciona excedente e oferta a
   parceiras convidadas (fundação partner_network já existe) — validar valor.
4. Disponibilidade/agendamento de parceiras e autônomos + oferta automática
   com expiração/escalonamento.
5. App do autônomo recebendo ofertas (mesma fila, mesmo aceite).
6. Rede aberta com assinatura de parceira; monetização por viagem.
7. IA de matching/previsão sobre dados reais acumulados.

## 9. Gates e riscos

- Fiscal/regulatório: quem emite CT-e/MDF-e/CIOT em cada arranjo
  (subcontratação × redespacho) precisa de validação contábil/jurídica
  antes de produção; piso mínimo de frete e CIOT sempre respeitados.
- LGPD e isolamento entre empresas da rede; auditoria (§12) e notificações
  (§14) em toda oferta/aceite/cancelamento.
- Não virar broker sem querer: contrato e comunicação deixam claro que a
  plataforma é software de gestão e intermediação tecnológica.
