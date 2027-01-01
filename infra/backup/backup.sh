#!/bin/sh
# Backup Supabase/PostgreSQL -> Google Drive (via rclone), criptografado com age.
# Nenhuma credencial no repo: tudo vem de variaveis de ambiente do Railway.
#
# Observabilidade (correcao do crash silencioso de 2026-12-12 03:19 -03):
# - stderr e stdout vao para o mesmo fluxo (logs do Railway capturam tudo);
# - cada etapa loga inicio/fim com timestamp UTC, duracao e codigo de saida;
# - stdout/stderr de cada comando sao capturados em arquivo e so chegam ao
#   log redigidos; nas etapas storage-* o conteudo bruto NUNCA e impresso
#   (pode conter nome/caminho de objeto): o log recebe so contagens e IDs
#   tecnicos obj_/bucket_ extraidos, nunca nome/caminho/bucket de objeto;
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
      n = split("PGPASSWORD DATABASE_URL DATABASE_URL_PASSWORD RCLONE_CONFIG_GDRIVE_TOKEN RCLONE_CONFIG_GDRIVE_CLIENT_SECRET SUPABASE_SERVICE_KEY SUPABASE_SERVICE_ROLE_KEY ALERT_WEBHOOK_URL MATOPIBA_BACKUP_CONFIRM MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM MATOPIBA_RESTORE_CONFIRM", keys, " ")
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
# Stdout/stderr capturados: nada vai direto ao log. Etapas storage-* nunca
# imprimem o conteudo bruto (nome/caminho de objeto): so contagens e IDs
# tecnicos. Demais etapas imprimem stdout/stderr redigidos (segredos ***).
LAST_STDOUT=""
run_step() {
  etapa="$1"; limite="$2"; tentativas="$3"; shift 3
  tentativa=1
  while :; do
    inicio="$(date +%s)"
    log "etapa=$etapa tentativa=$tentativa/$tentativas timeout=${limite}s inicio"
    err="$TMP/${etapa}.stderr"
    out="$TMP/${etapa}.stdout"
    : > "$err"; : > "$out"
    if command -v timeout >/dev/null 2>&1; then
      timeout "$limite" "$@" >"$out" 2>"$err"
    else
      "$@" >"$out" 2>"$err"
    fi
    code=$?
    LAST_STDOUT="$out"
    duracao=$(( $(date +%s) - inicio ))
    case "$etapa" in
      storage-*)
        # Resumo seguro: apenas numeros de campos conhecidos e IDs tecnicos.
        resumo="$(grep -oE '"(objetos|bytes_baixados|bytes_listagem|hashes_conferidos|conferidos|enviados|ja_existentes)": [0-9]+' "$out" 2>/dev/null | tr -d '" ' | tr '\n' ' ')"
        ids="$(cat "$out" "$err" 2>/dev/null | grep -oE '(obj|bucket|item)_[0-9a-f]{16}' | sort -u | head -n 20 | tr '\n' ' ')"
        [ -n "$resumo" ] && log "etapa=$etapa resumo $resumo"
        [ -n "$ids" ] && log "etapa=$etapa ids $ids"
        ;;
      *)
        if [ -s "$out" ]; then
          redact_file "$out" | tail -n 50 | while IFS= read -r linha; do log "  $linha"; done
        fi
        ;;
    esac
    if [ "$code" = "0" ]; then
      log "etapa=$etapa tentativa=$tentativa ok duracao=${duracao}s"
      return 0
    fi
    log "etapa=$etapa tentativa=$tentativa FALHOU codigo=$code duracao=${duracao}s"
    case "$etapa" in
      storage-*)
        log "stderr etapa=$etapa omitido por seguranca (sem nome/caminho de objeto no log; codigo=$code; 124=timeout, 137=SIGKILL/OOM, 143=SIGTERM)"
        ;;
      *)
        if [ -s "$err" ]; then
          log "stderr etapa=$etapa (redigido, ultimas 50 linhas):"
          redact_file "$err" | tail -n 50 | while IFS= read -r linha; do log "  $linha"; done
        else
          log "stderr etapa=$etapa vazio (processo morto sem mensagem? codigo=$code; 124=timeout, 137=SIGKILL/OOM, 143=SIGTERM)"
        fi
        ;;
    esac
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
  log "aviso storage em modo FIXTURE local (teste, sem rede; caminho omitido do log)"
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
# Retencao preserva sempre as ultimas N copias boas (pares .tar.age +
# .sha256 ja enviados e verificados antes do upload), mesmo vencidas.
STORAGE_RETENTION_KEEP="$(pos_int "${STORAGE_RETENTION_KEEP:-}" 7)"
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
# Coleta vazia NUNCA e enviada nem aciona retencao, mesmo com as duas
# autorizacoes de vazio no script: sem objetos, nao ha copia boa nova e
# apagar antigas destruiria a ultima protecao. Banco ja preservado.
STORAGE_OBJETOS="$(sed -n 's/.*"objetos": \([0-9][0-9]*\).*/\1/p' "$LAST_STDOUT" 2>/dev/null | head -n 1)"
case "$STORAGE_OBJETOS" in
  ''|*[!0-9]*) storage_fail "coleta-sem-resumo" 1 ;;
  0) log "ERRO coleta do Storage vazia: nenhum upload e nenhuma retencao serao executados"
     storage_fail "coleta-vazia-sem-upload-retencao" 1 ;;
esac
log "storage coleta objetos=$STORAGE_OBJETOS"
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

# Retencao escopada e conservadora: so arquivos com nome estrito
# matopiba-storage-<stamp>.tar.age(+.sha256) na subpasta propria, mais
# velhos que STORAGE_RETENTION_DAYS E alem das ultimas
# STORAGE_RETENTION_KEEP copias boas. Dumps do banco e qualquer outro
# nome nunca sao apagados aqui. Qualquer duvida (listagem/corte) preserva.
storage_retention() {
  inicio="$(date +%s)"
  log "etapa=storage-retencao tentativa=1/1 inicio manter_ultimas=$STORAGE_RETENTION_KEEP retencao=${STORAGE_RETENTION_DAYS}d"
  corte_epoch=$(( $(date +%s) - STORAGE_RETENTION_DAYS * 86400 ))
  corte_stamp="$(date -u -d "@$corte_epoch" +%Y%m%dT%H%M%SZ 2>/dev/null)" || corte_stamp=""
  case "$corte_stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) ;;
    *) log "aviso etapa=storage-retencao sem corte confiavel; nada apagado"; return 1 ;;
  esac
  lista="$(rclone lsf "$STORAGE_REMOTE" --include 'matopiba-storage-*.tar.age' 2>"$TMP/storage-retencao.stderr")" || {
    log "aviso etapa=storage-retencao listagem falhou; nada apagado"; return 1; }
  lista_sha="$(rclone lsf "$STORAGE_REMOTE" --include 'matopiba-storage-*.tar.age.sha256' 2>>"$TMP/storage-retencao.stderr")" || {
    log "aviso etapa=storage-retencao listagem de checksums falhou; nada apagado"; return 1; }
  # Copia boa = par completo (.tar.age + .sha256). Par incompleto nao conta
  # nas ultimas N nem e apagado aqui (preservado p/ inspecao manual).
  nomes="$(printf '%s\n' "$lista" | grep -E '^matopiba-storage-[0-9]{8}T[0-9]{6}Z\.tar\.age$' | sort -r)"
  completos=""
  for nome in $nomes; do
    if printf '%s\n' "$lista_sha" | grep -Fxq "$nome.sha256"; then
      completos="$completos $nome"
    fi
  done
  nomes="$completos"
  total=0; apagadas=0; falhas=0
  for nome in $nomes; do
    total=$((total + 1))
    [ "$total" -le "$STORAGE_RETENTION_KEEP" ] && continue
    stamp="$(printf '%s' "$nome" | sed -n 's/^matopiba-storage-\([0-9TZ]*\)\.tar\.age$/\1/p')"
    # So apaga estritamente mais velho que o corte (fronteira preservada).
    if [ "$stamp" \< "$corte_stamp" ]; then
      if rclone deletefile "$STORAGE_REMOTE/$nome" >>"$TMP/storage-retencao.stderr" 2>&1; then
        apagadas=$((apagadas + 1))
        rclone deletefile "$STORAGE_REMOTE/$nome.sha256" >>"$TMP/storage-retencao.stderr" 2>&1 || true
      else
        falhas=$((falhas + 1))
      fi
    fi
  done
  duracao=$(( $(date +%s) - inicio ))
  log "etapa=storage-retencao copias=$total manter_ultimas=$STORAGE_RETENTION_KEEP apagadas=$apagadas falhas=$falhas duracao=${duracao}s"
  [ "$falhas" = "0" ]
}
STORAGE_RETENCAO="ok"
if storage_retention; then
  :
else
  STORAGE_RETENCAO="FALHOU"
  log "aviso etapa=storage-retencao falhou (backup do Storage ja enviado, ok; copias preservadas)"
fi

STORAGE_DONE=1
alert "STORAGE OK modo=${STORAGE_MODE} ${STORAGE_NAME} (${STORAGE_SIZE} bytes), retencao ${STORAGE_RETENTION_DAYS}d/${STORAGE_RETENCAO}"
log "storage backup concluido modo=$STORAGE_MODE arquivo=$STORAGE_NAME tamanho=${STORAGE_SIZE} bytes"
log "backup concluido banco=$NAME storage=$STORAGE_NAME"
