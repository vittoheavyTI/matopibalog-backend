# Conversas WhatsApp/Teams

Estado: fundação fechada por padrão. Nenhum número conectado, nenhum disparo.

## Desenho aprovado
- Suporte: analista inicia pelo ticket; conversa vinculada sem virar chamado;
  painel Quem chamou; Teams abre aplicativo oficial.
- Cliente: serviço extra desligado, ativação por empresa/entitlement,
  isolamento multitenant, número próprio por QR.
- Campanhas internas: segmento, card+texto, agendamento, aprovação,
  opt-in/opt-out, fila lenta, métricas. Promoção em massa por QR não oficial
  pode restringir o número; escala recorrente pede API oficial/templates.

## Conector QR
Recomendação: serviço isolado próprio Node/TypeScript com Baileys atrás de
interface WhatsAppEngine, fora do Express principal. Sessão criptografada no
conector/secret manager, nunca no painel nem nas tabelas de Conversas.
Números separados: suporte, cada empresa e campanhas. Webhook HMAC,
idempotência, quarentena de desconhecido, rate limit humano, pausa em
restrição/denúncia e auditoria sem corpo em logs.

## Gates
1. Aplicar migration 116 com pré/pós-checagem (inclui baseline de permissões Conversas para Administrador/Gestor e Analista, preservando edições das empresas).
2. Provisionar conector isolado e segredos (infra/custo: decisão do dono).
3. Jordão lê QR do número dedicado de suporte.
4. Piloto uma empresa, limites baixos, validação visual por perfil.
5. Só então campanhas reais pequenas e consentidas.

## Envio QR suporte: ack e destino (2026-12-16)
- A fila usa o mesmo numero do abrir-ticket: celular valido vence
  telefone. Conversa existente acompanha cadastro atualizado.
- Antes de enviar, `onWhatsApp` confirma que o numero tem WhatsApp e
  resolve o JID canonico (com/sem nono digito). Sem WhatsApp, a
  mensagem falha com motivo visivel, nao some como "enviada".
- Status honesto: enfileirada -> enviando -> enviada (confirmacao do
  servidor) -> entregue -> lida; ack de erro marca falhou com motivo.
  A tela faz polling do status e oferece Reenviar para falhou/bloqueada.
- A dona do lease varre a fila no heartbeat: POST que cai em outra
  instancia nao deixa mensagem presa esperando timer local.
- Nota interna em conversa vinculada grava tambem no ticket
  (support_ticket_messages visibilidade interna + evento nota_interna);
  cliente nao ve a nota nem o evento na timeline.
- Reenviar aparece para falhou/bloqueada e tambem para aguardando
  (enfileirada/enviando/enviada sem ack de entrega) alem de 5 minutos,
  com rotulo honesto "sem confirmacao de entrega" (caso ML-1004).
  Reenfileirar e atomico por status+atualizado_em e preserva o
  external_id: se o ack tardio confirmar entregue/lida antes ou durante,
  nada e duplicado para o contato; entregue/lida nunca reenvia.
