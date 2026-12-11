#!/bin/sh
# Backup Supabase/PostgreSQL -> Google Drive (via rclone), criptografado com age.
# Nenhuma credencial no repo: tudo vem de variaveis de ambiente do Railway.
set -eu

# Dois modos de conexão:
# 1) Preferido: variáveis separadas (PGHOST/PGPORT/PGUSER/PGDATABASE/PGPASSWORD).
#    Só PGPASSWORD é segredo; as demais são configuradas uma vez e não exigem
#    montar URI na mão (sem risco de duplicar usuário, perder @ ou codificar senha).
# 2) Compatibilidade: DATABASE_URL completa, como antes.
if [ -n "${PGPASSWORD:-}" ]; then
  : "${PGHOST:?PGHOST obrigatória no modo variáveis separadas}"
  : "${PGUSER:?PGUSER obrigatória no modo variáveis separadas}"
  : "${PGDATABASE:?PGDATABASE obrigatória no modo variáveis separadas}"
  export PGPORT="${PGPORT:-5432}"
  export PGSSLMODE="${PGSSLMODE:-require}"
  case "$PGHOST" in
    *pooler.supabase.com)
      case "$PGUSER" in
        postgres.*) ;;
        *) echo "ERRO: no pooler do Supabase, PGUSER precisa ser postgres.<project-ref>, não '$PGUSER'." >&2; exit 1 ;;
      esac
      ;;
  esac
  DUMP_TARGET=""
else
  : "${DATABASE_URL:?Defina PGPASSWORD (+PGHOST/PGUSER/PGDATABASE) ou DATABASE_URL completa}"
  DUMP_TARGET="$DATABASE_URL"
fi
: "${AGE_RECIPIENT:?AGE_RECIPIENT obrigatoria (chave publica age; a privada fica fora do Railway)}"
: "${RCLONE_REMOTE:?RCLONE_REMOTE obrigatorio (ex.: gdrive:MatopibaLog/backups)}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="matopiba-${STAMP}.dump.age"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

alert() {
  # Alerta opcional (webhook generico: Discord/Slack/ntfy). Nunca falha o backup.
  [ -n "${ALERT_WEBHOOK_URL:-}" ] || return 0
  curl -fsS -m 15 -H 'Content-Type: application/json' \
    -d "{\"content\":\"[Matopiba backup] $1\"}" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
}
fail() { alert "FALHOU: $1"; echo "ERRO: $1" >&2; exit 1; }

echo "pg_dump ${STAMP}..."
# Sequencial (sem pipe): falha do pg_dump nunca e mascarada pelo age.
pg_dump --format=custom --no-owner --no-privileges -f "$TMP/dump.custom" ${DUMP_TARGET:+"$DUMP_TARGET"} || fail "pg_dump"
age -r "$AGE_RECIPIENT" -o "$TMP/$NAME" "$TMP/dump.custom" || fail "age"
rm -f "$TMP/dump.custom"

# Integridade: checksum do arquivo criptografado + manifesto
( cd "$TMP" && sha256sum "$NAME" > "$NAME.sha256" )
SIZE="$(wc -c < "$TMP/$NAME")"
[ "$SIZE" -gt 1024 ] || fail "dump suspeito (${SIZE} bytes)"

echo "upload ${NAME} (${SIZE} bytes) -> ${RCLONE_REMOTE}"
rclone copy "$TMP/$NAME" "$RCLONE_REMOTE" || fail "upload rclone"
rclone copy "$TMP/$NAME.sha256" "$RCLONE_REMOTE" || fail "upload checksum"

# Retencao: apaga apenas backups nossos mais antigos que RETENTION_DAYS
rclone delete "$RCLONE_REMOTE" --min-age "${RETENTION_DAYS}d" \
  --include 'matopiba-*.dump.age*' || echo "aviso: retencao falhou (backup ok)"

alert "OK ${NAME} (${SIZE} bytes), retencao ${RETENTION_DAYS}d"
echo "backup concluido: $NAME"
