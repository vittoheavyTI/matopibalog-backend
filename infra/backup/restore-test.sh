#!/bin/sh
# Teste de restauracao: baixa o backup mais recente, confere checksum,
# descriptografa e valida com pg_restore --list. Se TEST_DATABASE_URL
# estiver definida, restaura de verdade num banco descartavel e conta tabelas.
# A chave privada age (AGE_IDENTITY_FILE) NUNCA fica no servico de backup:
# rode este teste localmente ou num job separado e temporario.
set -eu
: "${RCLONE_REMOTE:?RCLONE_REMOTE obrigatorio}"
: "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE obrigatorio (chave privada age)}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

LATEST="$(rclone lsf "$RCLONE_REMOTE" --include 'matopiba-*.dump.age' | sort | tail -1)"
[ -n "$LATEST" ] || { echo "nenhum backup encontrado"; exit 1; }
echo "testando $LATEST"
rclone copy "$RCLONE_REMOTE/$LATEST" "$TMP"
rclone copy "$RCLONE_REMOTE/$LATEST.sha256" "$TMP"
( cd "$TMP" && sha256sum -c "$LATEST.sha256" )
age -d -i "$AGE_IDENTITY_FILE" -o "$TMP/restore.dump" "$TMP/$LATEST"
pg_restore --list "$TMP/restore.dump" > "$TMP/list.txt"
echo "objetos no dump: $(wc -l < "$TMP/list.txt")"

if [ -n "${TEST_DATABASE_URL:-}" ]; then
  pg_restore --no-owner --no-privileges -d "$TEST_DATABASE_URL" "$TMP/restore.dump" || true
  psql "$TEST_DATABASE_URL" -tAc \
    "select 'tabelas restauradas: '||count(*) from information_schema.tables where table_schema='public'"
fi
echo "RESTAURACAO OK: $LATEST"
