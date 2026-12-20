# Rastreabilidade — SMS fallback (arquitetura preparada, sem contratar)

Data: 2026-12-20. Decisão de Jordão: preparar arquitetura/permissões e
envio sob demanda **se viável sem custo/gateway; não contratar**.

## Conclusão honesta

Envio sob demanda **não é viável hoje sem custo/gateway**, por três
motivos independentes:

1. **Recebimento**: para o SMS do motorista virar ponto na Torre, o
   sistema precisa receber SMS — isso exige gateway (número/shortcode +
   webhook), modem GSM próprio ou serviço equivalente. Sem isso, o SMS
   chegaria no celular de uma pessoa, não no sistema.
2. **Custo**: SMS enviado pelo aparelho do motorista sai do plano dele
   (pré-pago cobra por mensagem). "Sem custo" não existe nesse caminho;
   só muda quem paga.
3. **Sob demanda não alcança quem está offline**: pedir posição à Torre
   exigiria entregar o pedido ao aparelho sem dados — push precisa de
   internet e SMS de entrada também precisa de gateway. O gatilho
   viável é **automático no aparelho** (ex.: X minutos sem conseguir
   enviar por dados durante viagem ativa), não sob demanda do gestor.

Além disso, declarar `SEND_SMS`/`RECEIVE_SMS` no Android esbarra na
política do Google Play (permissões restritas a apps de SMS padrão e
casos aprovados) e pode barrar publicação/atualização. Por isso
**nenhuma permissão de SMS foi declarada** e nenhum envio foi ativado.

## O que ficou preparado

- Protocolo compacto de 1 SMS (`ML1;...`, ver
  `backend/utils/smsRastreabilidade.js`) com codificador/decodificador
  puros e testes (`backend/tests/smsRastreabilidade.test.js`).
- `source = 'sms_fallback'` já aceito no schema de localização, para o
  ponto ingerido no futuro entrar pela mesma regra (filtro de saltos,
  trilha, última posição) das outras camadas.
- Camadas ativas sem SMS: internet frequente (fix 30 s, envio 50 m/60 s),
  trilha offline na fila do aparelho sincronizando ao reconectar em
  ordem cronológica, Torre com última posição/idade/precisão/bateria.

## Desenho para quando houver decisão de contratar

1. Gateway de recebimento com webhook autenticado (assinatura do
   provedor) → endpoint de ingestão que decodifica `ML1`, resolve o
   frete pelo prefixo **dentro do tenant** e grava como `sms_fallback`.
2. Autenticação do ponto: checksum do protocolo só detecta erro de
   transmissão. Antes de ativar, trocar por HMAC truncado com segredo
   por aparelho (emitido junto da credencial de rastreamento) e janela
   de tempo anti-replay.
3. Gatilho no aparelho: viagem ativa + sem envio por dados há N minutos
   (configurável por empresa, padrão desligado) → 1 SMS com a última
   posição; teto diário por aparelho e consentimento explícito do
   motorista (custo do plano dele precisa estar claro/ressarcido).
4. Permissão: avaliar distribuição (Play × APK direto) antes de
   declarar `SEND_SMS`; alternativa sem permissão é abrir o app de SMS
   com texto pré-preenchido (exige toque do motorista — não serve para
   fallback automático).
5. Custo: comparar gateway de recebimento + eventual ressarcimento ao
   motorista contra o ganho operacional; decisão e contratação são do
   dono, fora deste preparo.
