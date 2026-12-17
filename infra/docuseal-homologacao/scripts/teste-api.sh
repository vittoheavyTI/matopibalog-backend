#!/usr/bin/env bash
# Teste de API contra a instância LOCAL de homologação (dados fictícios).
# Pré-requisitos manuais (UI, uma vez): criar admin em http://127.0.0.1:3000,
# criar template de teste subindo um PDF fictício com campos Signature+Date,
# copiar a API key em Settings > API.
# Uso: DOCUSEAL_API_KEY=... TEMPLATE_ID=1 ./scripts/teste-api.sh
set -euo pipefail
BASE="${DOCUSEAL_BASE:-http://127.0.0.1:3000/api}"
: "${DOCUSEAL_API_KEY:?defina DOCUSEAL_API_KEY (Settings > API da instancia local)}"
: "${TEMPLATE_ID:?defina TEMPLATE_ID do template de teste criado na UI}"
AUTH=(-H "X-Auth-Token: ${DOCUSEAL_API_KEY}" -H "Content-Type: application/json")

echo "== templates =="
curl -fsS "${AUTH[@]}" "${BASE}/templates" | head -c 1000; echo

echo "== criar submission (send_email=false: nada sai) =="
# external_id = chave de idempotência do lado Matopiba (ex.: contrato:<id>)
RESP=$(curl -fsS "${AUTH[@]}" -X POST "${BASE}/submissions" -d "{
  \"template_id\": ${TEMPLATE_ID},
  \"send_email\": false,
  \"submitters\": [{\"role\": \"Signatario\", \"name\": \"Teste Homologacao\",
                   \"email\": \"teste@exemplo.invalid\",
                   \"external_id\": \"homologacao-$(date +%s)\"}]
}")
echo "${RESP}" | head -c 1000; echo
echo "Abra o link de assinatura retornado (embed_src/slug), assine com dados fictícios,"
echo "depois confira: GET ${BASE}/submissions/<id>  (status, audit_log_url)"
echo "e GET ${BASE}/submissions/<id>/documents   (PDF assinado; URL expira ~40min)"
