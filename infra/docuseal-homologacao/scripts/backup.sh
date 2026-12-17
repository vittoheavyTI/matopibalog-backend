#!/usr/bin/env bash
# Backup consistente da homologação: dump do Postgres + arquivos + .env.
# Os três só fazem sentido juntos (SECRET_KEY_BASE cifra configs/chave de
# assinatura; sem ele o restore não lê o banco). Guarde cópia FORA da máquina.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "${DEST}"
docker compose -f docker-compose.homologacao.yml exec -T postgres \
  pg_dump -U docuseal docuseal | gzip > "${DEST}/docuseal-db.sql.gz"
tar czf "${DEST}/docuseal-arquivos.tar.gz" data .env docker-compose.homologacao.yml
sha256sum "${DEST}"/* > "${DEST}/SHA256SUMS"
echo "backup em ${DEST} — teste o restore antes de confiar nele (ver README)"
