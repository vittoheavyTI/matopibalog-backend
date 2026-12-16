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
