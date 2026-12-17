#!/bin/sh
# Backup Supabase/PostgreSQL -> Google Drive (via rclone), criptografado com age.
# Nenhuma credencial no repo: tudo vem de variaveis de ambiente do Railway.
#
# Observabilidade (correcao do crash silencioso de 2026-12-12 03:19 -03):
# - stderr e stdout vao para o mesmo fluxo (logs do Railway capturam tudo);
# - cada etapa loga inicio/fim com timestamp UTC, duracao e codigo de saida;
# - stderr de cada comando e capturado em arquivo e impresso (redigido) em
#   caso de falha, em vez de se perder se o processo for morto;
# - pg_dump e upload tem timeout e retry com backoff (operacoes idempotentes:
#   dump vai para arquivo temporario novo a cada tentativa e rclone copy
#   sobrescreve o mesmo destino);
# - saida nao-zero sempre vem acompanhada de linha "ERRO etapa=... codigo=...".
set -u
exec 2>&1

log() { echo "[backup $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

pos_int() {
  case "${1:-}" in
    ''|*[!0-9]*|0) echo "$2" ;;
    *) echo "$1" ;;
  esac
}
PG_DUMP_TIMEOUT="$(pos_int "${PG_DUMP_TIMEOUT_SECONDS:-}" 900)"
PG_DUMP_ATTEMPTS="$(pos_int "${PG_DUMP_ATTEMPTS:-}" 3)"
UPLOAD_TIMEOUT="$(pos_int "${UPLOAD_TIMEOUT_SECONDS:-}" 600)"
UPLOAD_ATTEMPTS="$(pos_int "${UPLOAD_ATTEMPTS:-}" 3)"
RETRY_DELAY="$(pos_int "${BACKUP_RETRY_DELAY_SECONDS:-}" 20)"
export PGCONNECT_TIMEOUT="$(pos_int "${PGCONNECT_TIMEOUT:-}" 30)"

alert() {
  [ -n "${ALERT_WEBHOOK_URL:-}" ] || return 0
  curl -fsS -m 15 -H 'Content-Type: application/json' \
    -d "{\"content\":\"[Matopiba backup] $1\"}" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
}

# Remove segredos conhecidos antes de logar (stderr pode ecoar string de conexao).
redact_file() {
  awk '
    BEGIN {
      n = split("PGPASSWORD DATABASE_URL DATABASE_URL_PASSWORD RCLONE_CONFIG_GDRIVE_TOKEN RCLONE_CONFIG_GDRIVE_CLIENT_SECRET", keys, " ")
      for (i = 1; i <= n; i++) { v = ENVIRON[keys[i]]; if (length(v) >= 4) secrets[++c] = v }
    }
    {
      line = $0
      for (i = 1; i <= c; i++) {
        while ((p = index(line, secrets[i])) > 0)
          line = substr(line, 1, p - 1) "***" substr(line, p + length(secrets[i]))
      }
      print line
    }' "$1"
}

TMP="$(mktemp -d)" || { log "ERRO etapa=mktemp"; exit 1; }
DONE=0
cleanup() {
  code=$?
  rm -rf "$TMP"
  if [ "$DONE" != "1" ] && [ "$code" != "0" ]; then
    log "ERRO backup encerrado sem concluir codigo=$code"
  fi
}
trap cleanup EXIT
trap 'log "ERRO sinal recebido (TERM/INT), encerrando"; exit 143' TERM INT

fail() {
  alert "FALHOU etapa=$1 codigo=$2"
  log "ERRO etapa=$1 codigo=$2"
  exit "$2"
}

# run_step <etapa> <timeout_s> <tentativas> <comando...>
run_step() {
  etapa="$1"; limite="$2"; tentativas="$3"; shift 3
  tentativa=1
  while :; do
    inicio="$(date +%s)"
    log "etapa=$etapa tentativa=$tentativa/$tentativas timeout=${limite}s inicio"
    err="$TMP/${etapa}.stderr"
    : > "$err"
    if command -v timeout >/dev/null 2>&1; then
      timeout "$limite" "$@" 2>"$err"
    else
      "$@" 2>"$err"
    fi
    code=$?
    duracao=$(( $(date +%s) - inicio ))
    if [ "$code" = "0" ]; then
      log "etapa=$etapa tentativa=$tentativa ok duracao=${duracao}s"
      return 0
    fi
    log "etapa=$etapa tentativa=$tentativa FALHOU codigo=$code duracao=${duracao}s"
    if [ -s "$err" ]; then
      log "stderr etapa=$etapa (redigido, ultimas 50 linhas):"
      redact_file "$err" | tail -n 50 | while IFS= read -r linha; do log "  $linha"; done
    else
      log "stderr etapa=$etapa vazio (processo morto sem mensagem? codigo=$code; 124=timeout, 137=SIGKILL/OOM, 143=SIGTERM)"
    fi
    if [ "$tentativa" -ge "$tentativas" ]; then
      return "$code"
    fi
    espera=$(( RETRY_DELAY * tentativa ))
    log "etapa=$etapa aguardando ${espera}s antes de repetir"
    sleep "$espera"
    tentativa=$(( tentativa + 1 ))
  done
}

if [ -n "${PGPASSWORD:-}" ]; then
  [ -n "${PGHOST:-}" ] || fail "config-PGHOST-ausente" 1
  [ -n "${PGUSER:-}" ] || fail "config-PGUSER-ausente" 1
  [ -n "${PGDATABASE:-}" ] || fail "config-PGDATABASE-ausente" 1
  export PGPORT="${PGPORT:-5432}"
  export PGSSLMODE="${PGSSLMODE:-require}"
  case "$PGHOST" in
    *pooler.supabase.com)
      case "$PGUSER" in
        postgres.*) ;;
        *) log "ERRO: no pooler do Supabase, PGUSER precisa ser postgres.<project-ref>."; fail "config-PGUSER-pooler" 1 ;;
      esac
      ;;
  esac
  DUMP_TARGET=""
  log "config modo=variaveis-separadas host=$PGHOST porta=$PGPORT banco=$PGDATABASE sslmode=$PGSSLMODE"
else
  [ -n "${DATABASE_URL:-}" ] || fail "config-sem-PGPASSWORD-nem-DATABASE_URL" 1
  DUMP_TARGET="$DATABASE_URL"
  # Senha isolada da URL tambem entra na redacao (stderr pode ecoa-la sozinha).
  DATABASE_URL_PASSWORD="$(printf '%s' "$DATABASE_URL" | sed -n 's#^[a-zA-Z][a-zA-Z0-9+.-]*://[^:/@]*:\([^@/]*\)@.*#\1#p')"
  export DATABASE_URL_PASSWORD
  log "config modo=DATABASE_URL (valor nao logado)"
fi
[ -n "${AGE_RECIPIENT:-}" ] || fail "config-AGE_RECIPIENT-ausente" 1
# Destinatario errado = backup indescriptografavel descoberto so no restore.
# A chave publica nao e segredo: logar inteira p/ conferir com o detentor da privada.
case "$AGE_RECIPIENT" in
  age1[0-9a-z]*)
    [ "${#AGE_RECIPIENT}" = "62" ] || fail "config-AGE_RECIPIENT-formato" 1 ;;
  *) fail "config-AGE_RECIPIENT-formato" 1 ;;
esac
log "config age_recipient=$AGE_RECIPIENT"
[ -n "${RCLONE_REMOTE:-}" ] || fail "config-RCLONE_REMOTE-ausente" 1
RETENTION_DAYS="$(pos_int "${RETENTION_DAYS:-}" 30)"
if [ "$RETENTION_DAYS" -lt 7 ]; then
  log "aviso RETENTION_DAYS=$RETENTION_DAYS abaixo do piso; usando 7"
  RETENTION_DAYS=7
fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="matopiba-${STAMP}.dump.age"
log "inicio backup arquivo=$NAME destino=$RCLONE_REMOTE retencao=${RETENTION_DAYS}d"

# Comando externo direto (timeout nao executa funcao de shell); pg_dump
# sobrescreve o arquivo parcial a cada tentativa.
if [ -n "$DUMP_TARGET" ]; then
  run_step "pg_dump" "$PG_DUMP_TIMEOUT" "$PG_DUMP_ATTEMPTS" \
    pg_dump --format=custom --no-owner --no-privileges --verbose -f "$TMP/dump.custom" "$DUMP_TARGET" \
    || fail "pg_dump" "$?"
else
  run_step "pg_dump" "$PG_DUMP_TIMEOUT" "$PG_DUMP_ATTEMPTS" \
    pg_dump --format=custom --no-owner --no-privileges --verbose -f "$TMP/dump.custom" \
    || fail "pg_dump" "$?"
fi

DUMP_SIZE="$(wc -c < "$TMP/dump.custom" 2>/dev/null || echo 0)"
log "etapa=pg_dump tamanho_dump=${DUMP_SIZE} bytes"
[ "$DUMP_SIZE" -gt 1024 ] || fail "dump-suspeito-${DUMP_SIZE}-bytes" 1

# Dump legivel antes de criptografar: TOC do formato custom precisa abrir.
if command -v pg_restore >/dev/null 2>&1; then
  run_step "pg_restore-list" 300 1 pg_restore --list -f "$TMP/list.txt" "$TMP/dump.custom" \
    || fail "pg_restore-list" "$?"
  log "etapa=pg_restore-list objetos=$(wc -l < "$TMP/list.txt") tabelas_public=$(grep -c 'TABLE public' "$TMP/list.txt" || true)"
fi
run_step "age" 300 1 age -r "$AGE_RECIPIENT" -o "$TMP/$NAME" "$TMP/dump.custom" || fail "age" "$?"
rm -f "$TMP/dump.custom"

( cd "$TMP" && sha256sum "$NAME" > "$NAME.sha256" ) || fail "checksum" "$?"
SIZE="$(wc -c < "$TMP/$NAME")"
log "etapa=checksum arquivo=$NAME tamanho=${SIZE} bytes"

run_step "upload" "$UPLOAD_TIMEOUT" "$UPLOAD_ATTEMPTS" \
  rclone copy "$TMP/$NAME" "$RCLONE_REMOTE" --contimeout 30s --timeout 120s --retries 1 \
  || fail "upload-rclone" "$?"
run_step "upload-checksum" "$UPLOAD_TIMEOUT" "$UPLOAD_ATTEMPTS" \
  rclone copy "$TMP/$NAME.sha256" "$RCLONE_REMOTE" --contimeout 30s --timeout 120s --retries 1 \
  || fail "upload-checksum" "$?"

if run_step "retencao" 300 1 rclone delete "$RCLONE_REMOTE" --min-age "${RETENTION_DAYS}d" \
    --include 'matopiba-*.dump.age*'; then
  :
else
  log "aviso etapa=retencao falhou (backup ja enviado, ok)"
fi

DONE=1
alert "OK ${NAME} (${SIZE} bytes), retencao ${RETENTION_DAYS}d"
log "backup concluido arquivo=$NAME tamanho=${SIZE} bytes"
