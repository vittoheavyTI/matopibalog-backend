# Billing piloto manual + suporte (resumo operacional)

> Não autoriza cobrança real. Produção Asaas segue desarmada após o primeiro Pix
> controlado; ver `docs/billing/asaas-production-first-payment-postmortem.md` e
> `docs/RUNBOOK_GOLIVE_ASAAS.md`.

## Modelo do piloto
1 empresa, 1 cobrança avulsa Pix, operador humano, desarmar depois. Sem
subscription/recorrência em produção (não validada), sem conversão automática
trial→pago, sem allowlist > 1 sem nova aprovação do responsável.

## Antes de cobrar (tudo obrigatório)
Aprovação específica (empresa/valor/vencimento); contrato/aceite registrado;
plano compatível com o tipo da empresa e quantidade contratada conferidos;
trial respeitado (vencimento ≥ `trial_ends_at`); cadastro fiscal completo;
dry-run do one-shot conferido. Armar só o mínimo (allowlist de 1 UUID, provider
production, chave só no runtime). Timeout/408/429/5xx: parar e reconciliar por
externalReference antes de qualquer retry. Confirmar webhook → fatura `pago`,
entregar `invoice_url` (Pix de produção não sai pela rota legada sandbox) e
desarmar na ordem do runbook de go-live, registrando evidência sem segredo.

## Suporte
SLA padrão: S1 15min/4h, S2 2h/24h, S3 8h/72h, S4 24h/7d (Scale = metade).
Pausa aguardando cliente/gestor; escalar sem responsável a 50% do prazo;
incidente financeiro: congelar runner, não apagar fatura/outbox, reconciliar
local × Asaas e registrar a decisão antes de qualquer estorno/cancelamento.

## Limites ditos ao cliente
Cobrança manual assistida; IA/voz, WhatsApp do cliente, NF-e/MDF-e, aprovação
de frete e rede de parceiros fora do piloto salvo aditivo; sem RTO/RPO prometido
(restore ainda não testado ponta a ponta).
