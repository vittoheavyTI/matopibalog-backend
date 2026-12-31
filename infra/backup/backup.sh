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
umask 077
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
      n = split("PGPASSWORD DATABASE_URL DATABASE_URL_PASSWORD RCLONE_CONFIG_GDRIVE_TOKEN RCLONE_CONFIG_GDRIVE_CLIENT_SECRET SUPABASE_SERVICE_KEY SUPABASE_SERVICE_ROLE_KEY ALERT_WEBHOOK_URL", keys, " ")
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
STORAGE_STARTED=0
STORAGE_DONE=0
cleanup() {
  code=$?
  rm -rf "$TMP"
  if [ "$code" != "0" ] && { [ "$DONE" != "1" ] || { [ "$STORAGE_STARTED" = "1" ] && [ "$STORAGE_DONE" != "1" ]; }; }; then
    log "ERRO backup encerrado sem concluir codigo=$code banco_ok=$DONE storage_iniciado=$STORAGE_STARTED storage_ok=$STORAGE_DONE"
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
log "backup banco concluido arquivo=$NAME tamanho=${SIZE} bytes"

# ── Backup do Storage (DESLIGADO por padrao) ────────────────────────────────
# So coleta com STORAGE_BACKUP_ENABLED=true, decisao/gate do operador no
# Railway apos aprovacao de Jordao. Ausente/false/outro valor = nao chama
# rede, nao exige variavel nova e nao altera o backup do banco acima.
# Falha aqui NAO apaga nem invalida o backup do banco ja enviado; a saida
# final e nao-zero (honesta) com alerta proprio.
if [ "${STORAGE_BACKUP_ENABLED:-}" != "true" ]; then
  if [ -n "${STORAGE_BACKUP_ENABLED:-}" ] && [ "${STORAGE_BACKUP_ENABLED}" != "false" ]; then
    log "aviso STORAGE_BACKUP_ENABLED com valor nao reconhecido; tratando como DESLIGADO (use exatamente true para habilitar)"
  fi
  log "storage backup DESLIGADO (STORAGE_BACKUP_ENABLED!=true); nenhuma coleta do Storage executada"
  log "backup concluido arquivo=$NAME tamanho=${SIZE} bytes (somente banco)"
  exit 0
fi

STORAGE_STARTED=1
storage_fail() {
  alert "STORAGE FALHOU etapa=$1 codigo=$2 (backup do banco ${NAME} ja enviado e preservado)"
  log "ERRO etapa=storage-$1 codigo=$2 (backup do banco ja enviado e preservado)"
  exit "$2"
}

STORAGE_SCRIPT="${STORAGE_BACKUP_SCRIPT:-/usr/local/bin/storage-backup.mjs}"
if [ ! -f "$STORAGE_SCRIPT" ]; then
  STORAGE_SCRIPT="$(dirname "$0")/storage-backup.mjs"
fi
[ -f "$STORAGE_SCRIPT" ] || storage_fail "script-ausente" 1
command -v node >/dev/null 2>&1 || storage_fail "node-ausente" 1

# Fixture e SOMENTE teste local: recusada se houver chave de servico no
# ambiente (producao nunca coleta fixture por engano).
STORAGE_MODE="producao"
if [ -n "${STORAGE_BACKUP_FIXTURE_DIR:-}" ]; then
  STORAGE_MODE="fixture-teste"
  if [ "${STORAGE_BACKUP_ALLOW_FIXTURE:-}" != "true" ]; then
    storage_fail "fixture-sem-allow-recusada" 1
  fi
  if [ -n "${SUPABASE_SERVICE_KEY:-}" ] || [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
    storage_fail "fixture-com-chave-recusada" 1
  fi
  log "aviso storage em modo FIXTURE local (teste, sem rede): ${STORAGE_BACKUP_FIXTURE_DIR}"
else
  [ -n "${SUPABASE_URL:-}" ] || storage_fail "config-SUPABASE_URL-ausente" 1
  if [ -z "${SUPABASE_SERVICE_KEY:-}" ] && [ -z "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
    storage_fail "config-SUPABASE_SERVICE_KEY-ausente" 1
  fi
fi

STORAGE_REMOTE="${STORAGE_RCLONE_REMOTE:-${RCLONE_REMOTE%/}/storage}"
STORAGE_RETENTION_DAYS="$(pos_int "${STORAGE_RETENTION_DAYS:-}" "$RETENTION_DAYS")"
if [ "$STORAGE_RETENTION_DAYS" -lt 7 ]; then
  log "aviso STORAGE_RETENTION_DAYS=$STORAGE_RETENTION_DAYS abaixo do piso; usando 7"
  STORAGE_RETENTION_DAYS=7
fi
STORAGE_TIMEOUT="$(pos_int "${STORAGE_BACKUP_TIMEOUT_SECONDS:-}" 1800)"
STORAGE_DIR="$TMP/storage-coleta"
STORAGE_NAME="matopiba-storage-${STAMP}.tar.age"
log "storage backup HABILITADO modo=$STORAGE_MODE arquivo=$STORAGE_NAME destino=$STORAGE_REMOTE retencao=${STORAGE_RETENTION_DAYS}d"

# Confirmacao exata derivada internamente SO neste ramo habilitado pelo
# operador; o script ainda valida project ref/URL antes de qualquer rede.
export MATOPIBA_BACKUP_CONFIRM="backup-storage-producao:rjahjogidyndphdxevom"
if [ -n "${STORAGE_BACKUP_FIXTURE_DIR:-}" ]; then
  run_step "storage-coleta" "$STORAGE_TIMEOUT" 1 \
    node "$STORAGE_SCRIPT" --apply --dest "$STORAGE_DIR" --fixture "$STORAGE_BACKUP_FIXTURE_DIR" \
    || storage_fail "coleta" "$?"
else
  run_step "storage-coleta" "$STORAGE_TIMEOUT" 1 \
    node "$STORAGE_SCRIPT" --apply --dest "$STORAGE_DIR" \
    || storage_fail "coleta" "$?"
fi
run_step "storage-verify" 600 1 node "$STORAGE_SCRIPT" --verify "$STORAGE_DIR" \
  || storage_fail "verify" "$?"

run_step "storage-tar" 600 1 tar -cf "$TMP/storage.tar" -C "$STORAGE_DIR" . \
  || storage_fail "tar" "$?"
run_step "storage-age" 600 1 age -r "$AGE_RECIPIENT" -o "$TMP/$STORAGE_NAME" "$TMP/storage.tar" \
  || storage_fail "age" "$?"
rm -rf "$STORAGE_DIR" "$TMP/storage.tar"
( cd "$TMP" && sha256sum "$STORAGE_NAME" > "$STORAGE_NAME.sha256" ) || storage_fail "checksum" "$?"
STORAGE_SIZE="$(wc -c < "$TMP/$STORAGE_NAME")"
log "etapa=storage-checksum arquivo=$STORAGE_NAME tamanho=${STORAGE_SIZE} bytes"

run_step "storage-upload" "$UPLOAD_TIMEOUT" "$UPLOAD_ATTEMPTS" \
  rclone copy "$TMP/$STORAGE_NAME" "$STORAGE_REMOTE" --contimeout 30s --timeout 120s --retries 1 \
  || storage_fail "upload-rclone" "$?"
run_step "storage-upload-checksum" "$UPLOAD_TIMEOUT" "$UPLOAD_ATTEMPTS" \
  rclone copy "$TMP/$STORAGE_NAME.sha256" "$STORAGE_REMOTE" --contimeout 30s --timeout 120s --retries 1 \
  || storage_fail "upload-checksum" "$?"

# Retencao escopada: subpasta propria + prefixo proprio; nunca toca dumps.
STORAGE_RETENCAO="ok"
if run_step "storage-retencao" 300 1 rclone delete "$STORAGE_REMOTE" \
    --min-age "${STORAGE_RETENTION_DAYS}d" --include 'matopiba-storage-*.tar.age*'; then
  :
else
  STORAGE_RETENCAO="FALHOU"
  log "aviso etapa=storage-retencao falhou (backup do Storage ja enviado, ok)"
fi

STORAGE_DONE=1
alert "STORAGE OK modo=${STORAGE_MODE} ${STORAGE_NAME} (${STORAGE_SIZE} bytes), retencao ${STORAGE_RETENTION_DAYS}d/${STORAGE_RETENCAO}"
log "storage backup concluido modo=$STORAGE_MODE arquivo=$STORAGE_NAME tamanho=${STORAGE_SIZE} bytes"
log "backup concluido banco=$NAME storage=$STORAGE_NAME"
