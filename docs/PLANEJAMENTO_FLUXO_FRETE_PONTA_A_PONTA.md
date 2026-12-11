# Planejamento — Fluxo de frete ponta a ponta e perfis da logística

> Registrado em 2026-12-11 a partir da visão de Jordão. Planejamento, não implementação.
> Objetivo: diminuir trabalho manual dos operadores, do fechamento com o produtor/embarcador até a finalização, com cada profissional atuando na sua página — sem páginas sobrando.

## 1. Perfis/profissões da logística rodoviária (pesquisa Brasil)

| Perfil no sistema | Nome no mercado | Papel no fluxo |
|---|---|---|
| Comercial / Mesa de Frete | Analista de mesa de frete, agenciador de fretes, analista de logística rodoviária | Vai à fazenda/embarcador, negocia e lança o frete com todas as informações |
| Embarcador | Embarcador (produtor, indústria, trading) | Dono da carga; emite NF-e; agenda coleta/entrega |
| Gestor de Frota | Gestor/coordenador de frota | Aprova o frete, disponibilidade, custo e risco |
| Operador de Tráfego / Torre | Analista de tráfego, controlador de tráfego | Acompanha viagem, ocorrências, prazos |
| Expedidor | Expedidor / encarregado de expedição | Libera carga, documentos, romaneio na origem |
| Motorista | Motorista profissional (frota, agregado, autônomo/TAC) | Aceita oferta no app, executa, comprova entrega |
| Transportador | Transportadora / TAC com RNTRC | Responsável legal pelo transporte; emite CT-e/MDF-e |
| Financeiro/Fiscal | Analista financeiro/fiscal | Faturamento, CIOT/PEF, vale-pedágio, impostos |
| Manutenção | Gestor de manutenção | Disponibilidade do ativo |
| Administrador | Admin da empresa | Perfis, permissões, integrações |

Regra: página só existe se um perfil trabalha nela diariamente; o restante vira aba/card dentro da página do dono do processo. Exemplo: **Rota Inteligente deixa de ser página e vira etapa/card dentro da criação do frete**.

## 2. Criação do frete com Rota Inteligente embutida

Na criação, o operador vê e edita, antes de fechar:
- Origem/destino, carga, peso/volume, equipamento, janela de coleta e entrega, agendamento (porto, fazenda, indústria).
- Rota calculada: distância, tempo, pedágios (vale-pedágio), custo estimado de combustível, postos prováveis de abastecimento, paradas de descanso/pernoite (lei do descanso), estimativas de saída/chegada.
- Custo total estimado × valor negociado → margem prevista na hora.
- Frete de retorno: sugestão de carga de volta ou fechamento com retorno à origem, com preço combinado.
- Tudo editável; sistema sugere, operador decide. Auditoria e notificação conforme regras §12/§14.

## 3. Aprovação e oferta estilo Uber

1. Comercial fecha → frete vai ao Gestor de Frota para aprovação (valor, margem, risco, documento).
2. Aprovado → sistema lista motoristas disponíveis e dispara oferta no app (push) para os elegíveis.
3. Filtros editáveis de elegibilidade/ordenação: proximidade da coleta, já estar na rota, equipamento compatível, documentos válidos, descanso cumprido, avaliação, vínculo (frota/agregado/autônomo).
4. Motorista aceita no app; aceite trava a vaga (idempotente, sem dupla alocação); recusas/expiração re-disparam para o próximo grupo.
5. Operador só intervém em exceção — some o trabalho de ligar/buscar motorista.

## 4. Fracionamento e multi-coleta

- Demanda maior que um veículo: sistema calcula quantos veículos/motoristas são necessários (peso/volume/equipamento) e gera as vagas automaticamente, com o mesmo acionamento de oferta.
- Coletas em locais diferentes: operador informa os pontos; sistema calcula sequência, distância extra, custo e prazos por ponto, e distribui entre veículos quando fizer sentido.
- Cada fração é rastreável (coleta → entrega → comprovante), consolidando no frete-mãe para faturamento.

## 5. Documentos e integração ERP

Fluxo simples para o operador, documentos gerados no caminho:
- NF-e: emitida pelo embarcador (ou recebida via ERP/API dele); DANFE anexado.
- CT-e: emitido pelo transportador a partir dos dados do frete; DACTE disponível no app/painel.
- MDF-e: consolida CT-es/NF-es da viagem; DAMDFE; encerramento na entrega.
- CIOT/PEF e vale-pedágio quando aplicável (autônomo), RNTRC validado, seguros (RCTR-C e averbação).
- Integração com ERPs das empresas via API (e importação assistida enquanto não houver API): pedidos, NF-e, faturamento, contas a pagar/receber, status — sem redigitar.
- Gate fiscal: nenhuma emissão em produção sem homologação e validação contábil; erros de SEFAZ viram pendência acionável na Central, não beco sem saída.

## 6. Páginas por perfil (sem sobras)

- Comercial/Mesa: cotações, fretes em negociação, criação com Rota Inteligente.
- Gestor de Frota: aprovações, frota, disponibilidade, rentabilidade.
- Torre de Controle: viagens em andamento, alertas, ocorrências.
- Financeiro/Fiscal: documentos, faturamento, pagamentos.
- Motorista (app): ofertas, viagem atual, documentos, comprovantes.
- Embarcador (portal, futuro): pedidos, agendamentos, acompanhamento.
- Admin: usuários/perfis, integrações, configurações.
- Auditoria das páginas atuais: cada página existente deve mapear para um perfil acima ou ser absorvida como aba/card (caso Rota Inteligente).

## 7. Ordem sugerida de implementação

1. Auditoria de páginas × perfis e absorção da Rota Inteligente na criação.
2. Dados de rota/custo na criação (pedágio, combustível, paradas, agendamento, retorno).
3. Aprovação do gestor + oferta aos motoristas com filtros.
4. Fracionamento/multi-coleta com cálculo automático.
5. Documentos CT-e/MDF-e/CIOT e integração ERP por API, com homologação fiscal.
