#!/bin/sh
# Teste de restauracao descartavel: baixa o par .dump.age + .sha256 mais
# recente COMPLETO, confere checksum, descriptografa com a chave privada age
# e valida com pg_restore --list. Se TEST_DATABASE_URL estiver definida,
# restaura de verdade num banco DESCARTAVEL e confere integridade
# (tabelas/linhas/RLS/policies). Cada etapa e cronometrada.
#
# Seguranca:
# - A chave privada age (AGE_IDENTITY_FILE) NUNCA fica no servico de backup:
#   rode este teste localmente ou num job separado e temporario.
# - TEST_DATABASE_URL igual a DATABASE_URL e recusada sempre. Host com cara
#   de producao (supabase.co / pooler.supabase.com) exige
#   CONFIRM_DISPOSABLE=1 explicito, confirmando que e projeto descartavel.
# - Nenhuma URL/senha e impressa.
# - Storage (opcional), dois formatos compativeis:
#   a) backup v2 (storage-backup.mjs): STORAGE_BACKUP_DIR contendo
#      manifest.json + manifest.sha256 -> conferido com --verify do script
#      (autoritativo; manifesto v2 NAO e formato sha256sum e nao deve ser
#      passado como STORAGE_MANIFEST);
#   b) legado: STORAGE_BACKUP_DIR + STORAGE_MANIFEST (formato sha256sum,
#      paths relativos a STORAGE_BACKUP_DIR).
#   Sem isso, o teste avisa que Storage NAO foi exercitado. Saida dos
#   checksums e suprimida: nomes/caminhos de objetos nao vao p/ o log.
set -eu
: "${RCLONE_REMOTE:?RCLONE_REMOTE obrigatorio}"
: "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE obrigatorio (chave privada age)}"
[ -f "$AGE_IDENTITY_FILE" ] || { echo "ERRO chave age nao encontrada (caminho nao impresso)"; exit 1; }
case "$(ls -l "$AGE_IDENTITY_FILE" | cut -c1-10)" in
  -rw-------|-r--------) ;;
  *) echo "AVISO chave age com permissao aberta; recomendado chmod 600" ;;
esac
if [ -n "${TEST_DATABASE_URL:-}" ] && [ -n "${DATABASE_URL:-}" ] \
   && [ "$TEST_DATABASE_URL" = "$DATABASE_URL" ]; then
  echo "ERRO TEST_DATABASE_URL igual a DATABASE_URL: recusado (producao?)"; exit 1
fi
case "${TEST_DATABASE_URL:-}" in
  *supabase.co*|*pooler.supabase.com*)
    [ "${CONFIRM_DISPOSABLE:-}" = "1" ] || {
      echo "ERRO host Supabase: defina CONFIRM_DISPOSABLE=1 so se for projeto descartavel"
      exit 1; }
    echo "AVISO destino Supabase confirmado como descartavel pelo operador" ;;
esac

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
TOTAL_INICIO="$(date +%s)"
etapa() { # etapa <nome> <comando...>
  nome="$1"; shift; inicio="$(date +%s)"
  echo "[restore-test] etapa=$nome inicio"
  "$@"
  echo "[restore-test] etapa=$nome ok duracao=$(( $(date +%s) - inicio ))s"
}

# Par completo mais recente: dump sem .sha256 (upload interrompido) e pulado.
LISTA="$(rclone lsf "$RCLONE_REMOTE" --include 'matopiba-*.dump.age' | sort -r)"
LATEST=""
for candidato in $LISTA; do
  if rclone lsf "$RCLONE_REMOTE" --include "$candidato.sha256" | grep -q .; then
    LATEST="$candidato"; break
  fi
  echo "AVISO pulando $candidato (sem .sha256, par incompleto)"
done
[ -n "$LATEST" ] || { echo "nenhum par de backup completo encontrado"; exit 1; }
echo "testando $LATEST"

etapa download rclone copy "$RCLONE_REMOTE/$LATEST" "$TMP"
etapa download-checksum rclone copy "$RCLONE_REMOTE/$LATEST.sha256" "$TMP"
etapa checksum sh -c 'cd "$1" && sha256sum -c "$2" >/dev/null' _ "$TMP" "$LATEST.sha256"
etapa age-decrypt age -d -i "$AGE_IDENTITY_FILE" -o "$TMP/restore.dump" "$TMP/$LATEST"
etapa pg-restore-list sh -c 'pg_restore --list "$1" > "$2"' _ "$TMP/restore.dump" "$TMP/list.txt"
echo "objetos no dump: $(wc -l < "$TMP/list.txt")"
echo "tabelas no dump: $(grep -c 'TABLE public' "$TMP/list.txt" || true)"

if [ -n "${TEST_DATABASE_URL:-}" ]; then
  # pg_restore sai nao-zero com erros esperados fora do Supabase
  # (schema extensions/auth ja existentes, roles internas) mesmo com os
  # dados restaurados: capturar, classificar e decidir pela integridade.
  inicio="$(date +%s)"
  set +e
  pg_restore --no-owner --no-privileges -d "$TEST_DATABASE_URL" \
    "$TMP/restore.dump" >"$TMP/restore.log" 2>&1
  codigo=$?
  set -e
  echo "[restore-test] etapa=pg-restore codigo=$codigo duracao=$(( $(date +%s) - inicio ))s"
  grep -i 'error' "$TMP/restore.log" | head -n 20 || true
  inesperados="$(grep -ci 'error' "$TMP/restore.log" || true)"
  esperados="$(grep -ciE 'already exists|schema "auth"|role "(authenticated|anon|service_role|supabase_[a-z_]+)"' "$TMP/restore.log" || true)"
  echo "erros pg_restore: total=$inesperados esperados=$esperados"
  etapa integridade psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "
    select 'tabelas_public='||count(*) from information_schema.tables where table_schema='public';
    select 'tabelas_com_rls='||count(*) from pg_tables where schemaname='public' and rowsecurity;
    select 'policies_public='||count(*) from pg_policies where schemaname='public';"
  tabelas="$(psql "$TEST_DATABASE_URL" -tAc \
    "select count(*) from information_schema.tables where table_schema='public'")"
  [ "$tabelas" -gt 0 ] || { echo "ERRO nenhuma tabela restaurada"; exit 1; }
  if [ "$inesperados" -gt "$esperados" ]; then
    echo "ERRO pg_restore com erros nao esperados (ver acima)"; exit 1
  fi
else
  echo "AVISO TEST_DATABASE_URL ausente: restore real NAO exercitado (so --list)"
fi

if [ -n "${STORAGE_BACKUP_DIR:-}" ] && [ -f "$STORAGE_BACKUP_DIR/manifest.json" ] \
   && [ -f "$STORAGE_BACKUP_DIR/manifest.sha256" ]; then
  # Formato v2: --verify confere manifesto, hashes, extras e duplicados.
  STORAGE_SCRIPT="${STORAGE_BACKUP_SCRIPT:-$(dirname "$0")/storage-backup.mjs}"
  [ -f "$STORAGE_SCRIPT" ] || STORAGE_SCRIPT="/usr/local/bin/storage-backup.mjs"
  inicio="$(date +%s)"
  if node "$STORAGE_SCRIPT" --verify "$STORAGE_BACKUP_DIR" >"$TMP/storage-verify.json" 2>"$TMP/storage-verify.stderr"; then
    objetos="$(sed -n 's/.*"objetos": \([0-9][0-9]*\).*/\1/p' "$TMP/storage-verify.json" | head -n 1)"
    echo "[restore-test] etapa=storage-manifesto-v2 ok duracao=$(( $(date +%s) - inicio ))s"
    echo "objetos storage conferidos: ${objetos:-0}"
  else
    echo "ERRO manifesto v2 do Storage nao confere (nomes/caminhos omitidos do log)"
    exit 1
  fi
elif [ -n "${STORAGE_BACKUP_DIR:-}" ] && [ -n "${STORAGE_MANIFEST:-}" ]; then
  # Legado sha256sum: saida suprimida (contem caminhos de objetos).
  etapa storage-manifesto sh -c 'cd "$1" && sha256sum -c "$2" >/dev/null' _ \
    "$STORAGE_BACKUP_DIR" "$STORAGE_MANIFEST"
  echo "objetos storage conferidos: $(wc -l < "$STORAGE_MANIFEST")"
else
  echo "AVISO Storage NAO exercitado (defina STORAGE_BACKUP_DIR com manifesto v2, ou STORAGE_BACKUP_DIR + STORAGE_MANIFEST legado)"
fi
echo "RESTAURACAO OK: $LATEST duracao_total=$(( $(date +%s) - TOTAL_INICIO ))s"
