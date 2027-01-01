#!/bin/sh
# Testes do backup.sh com stubs (sem banco, sem Drive, sem segredos reais).
# Uso: sh infra/backup/test-backup.sh
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"; mkdir -p "$BIN"
FAILURES=0
check() { # check <descricao> <condicao...>
  desc="$1"; shift
  if "$@"; then echo "ok - $desc"; else echo "FALHOU - $desc"; FAILURES=$((FAILURES+1)); fi
}
contains() { grep -q "$2" "$1"; }
not_contains() { ! grep -q "$2" "$1"; }

# Stubs: age copia entrada->saida; rclone registra chamadas e sempre ok.
cat > "$BIN/age" <<'EOF'
#!/bin/sh
out=""; in=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -r) shift 2;; *) in="$1"; shift;; esac; done
cp "$in" "$out"
EOF
cat > "$BIN/rclone" <<'EOF'
#!/bin/sh
echo "rclone $*" >> "$RCLONE_LOG"
if [ "$1" = "lsf" ] && [ -n "${RCLONE_LSF_FILE:-}" ] && [ -f "$RCLONE_LSF_FILE" ]; then
  while IFS= read -r linha; do
    case "$linha" in $4) echo "$linha";; esac
  done < "$RCLONE_LSF_FILE"
fi
exit 0
EOF
cat > "$BIN/pg_restore" <<'EOF'
#!/bin/sh
out=""; while [ $# -gt 0 ]; do case "$1" in -f) out="$2"; shift 2;; *) shift;; esac; done
printf '1; 1259 1 TABLE public empresas postgres\n' > "$out"
EOF
chmod +x "$BIN/age" "$BIN/rclone" "$BIN/pg_restore"

run_backup() { # run_backup <log> ; usa env ja exportado
  PATH="$BIN:$PATH" RCLONE_LOG="$WORK/rclone.log" \
  PGHOST="aws-1-sa-east-1.pooler.supabase.com" PGUSER="postgres.ref" PGDATABASE="postgres" \
  PGPASSWORD="segredo-teste-123" AGE_RECIPIENT="${AGE_RECIPIENT:-age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq}" RCLONE_REMOTE="gdrive:Teste/backups" \
  BACKUP_RETRY_DELAY_SECONDS=1 \
  sh "$DIR/backup.sh" > "$1" 2>&1
  echo $?
}

# 1) pg_dump falha na 1a tentativa (stderr com segredo) e sucede na 2a: retry + redacao.
cat > "$BIN/pg_dump" <<'EOF'
#!/bin/sh
count_file="$PG_DUMP_COUNT"
n=$(cat "$count_file" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$count_file"
out=""; while [ $# -gt 0 ]; do case "$1" in -f) out="$2"; shift 2;; *) shift;; esac; done
if [ "$n" = "1" ]; then echo "erro conexao senha=segredo-teste-123" >&2; exit 2; fi
head -c 4096 /dev/zero > "$out"
EOF
chmod +x "$BIN/pg_dump"
export PG_DUMP_COUNT="$WORK/count1"; echo 0 > "$PG_DUMP_COUNT"; : > "$WORK/rclone.log"
code="$(PG_DUMP_ATTEMPTS=3 run_backup "$WORK/log1")"
check "retry pg_dump conclui (codigo 0)" test "$code" = "0"
check "log registra falha tentativa 1" contains "$WORK/log1" "etapa=pg_dump tentativa=1 FALHOU codigo=2"
check "stderr capturado no log" contains "$WORK/log1" "erro conexao"
check "segredo redigido do stderr" not_contains "$WORK/log1" "segredo-teste-123"
check "backup concluido logado" contains "$WORK/log1" "backup concluido"
check "upload chamado" contains "$WORK/rclone.log" "rclone copy"
check "TOC validado antes de criptografar" contains "$WORK/log1" "etapa=pg_restore-list objetos=1"

# 2) pg_dump sempre falha: sai com codigo do pg_dump e ERRO explicito (nunca silencioso).
cat > "$BIN/pg_dump" <<'EOF'
#!/bin/sh
echo "FATAL: banco indisponivel" >&2
exit 3
EOF
chmod +x "$BIN/pg_dump"
code="$(PG_DUMP_ATTEMPTS=2 run_backup "$WORK/log2")"
check "falha permanente propaga codigo 3" test "$code" = "3"
check "ERRO etapa=pg_dump codigo=3 logado" contains "$WORK/log2" "ERRO etapa=pg_dump codigo=3"
check "stderr da falha permanente no log" contains "$WORK/log2" "FATAL: banco indisponivel"

# 3) pg_dump trava: timeout mata e codigo 124 fica explicito.
cat > "$BIN/pg_dump" <<'EOF'
#!/bin/sh
sleep 30
EOF
chmod +x "$BIN/pg_dump"
code="$(PG_DUMP_ATTEMPTS=1 PG_DUMP_TIMEOUT_SECONDS=1 run_backup "$WORK/log3")"
check "timeout propaga codigo 124" test "$code" = "124"
check "timeout explicado no log" contains "$WORK/log3" "124=timeout"

# 4) Config ausente falha cedo com etapa nomeada.
code="$(PATH="$BIN:$PATH" sh "$DIR/backup.sh" > "$WORK/log4" 2>&1; echo $?)"
check "sem config sai nao-zero" test "$code" != "0"
check "sem config nomeia a etapa" contains "$WORK/log4" "ERRO etapa=config-"

# 5) AGE_RECIPIENT malformado falha cedo (backup indescriptografavel nao sobe).
code="$(AGE_RECIPIENT="age1curta" run_backup "$WORK/log5")"
check "recipient invalido sai nao-zero" test "$code" != "0"
check "recipient invalido nomeia a etapa" contains "$WORK/log5" "config-AGE_RECIPIENT-formato"

# ── Storage: desligado por padrao, habilitado so com true ───────────────────
cat > "$BIN/pg_dump" <<'EOF'
#!/bin/sh
out=""; while [ $# -gt 0 ]; do case "$1" in -f) out="$2"; shift 2;; *) shift;; esac; done
head -c 4096 /dev/zero > "$out"
EOF
chmod +x "$BIN/pg_dump"
unset STORAGE_BACKUP_ENABLED STORAGE_BACKUP_FIXTURE_DIR SUPABASE_URL \
  SUPABASE_SERVICE_KEY SUPABASE_SERVICE_ROLE_KEY STORAGE_BACKUP_SCRIPT \
  STORAGE_RCLONE_REMOTE

# 6) Desligado (ausente): node nunca e chamado, banco conclui.
cat > "$BIN/node" <<'EOF'
#!/bin/sh
echo "node $*" >> "$NODE_LOG"
exit 9
EOF
chmod +x "$BIN/node"
export NODE_LOG="$WORK/node.log"; : > "$NODE_LOG"; : > "$WORK/rclone.log"
code="$(run_backup "$WORK/log6")"
check "storage desligado conclui banco (codigo 0)" test "$code" = "0"
check "storage desligado logado" contains "$WORK/log6" "storage backup DESLIGADO"
check "desligado nao chama node/rede" test ! -s "$NODE_LOG"
check "desligado nao sobe storage" not_contains "$WORK/rclone.log" "matopiba-storage-"
rm -f "$BIN/node"

# 6b) Valor invalido nao habilita (fail-closed) e avisa.
export STORAGE_BACKUP_ENABLED="sim"
code="$(run_backup "$WORK/log6b")"
check "STORAGE_BACKUP_ENABLED=sim nao habilita" contains "$WORK/log6b" "tratando como DESLIGADO"
check "valor invalido ainda conclui banco" test "$code" = "0"
unset STORAGE_BACKUP_ENABLED

# 7) Habilitado com fixture local (script real, sem rede): coleta, verify,
# tar, age stub, checksum, upload p/ subpasta propria, retencao escopada.
FX="$WORK/fixture"; mkdir -p "$FX/comprovantes" "$FX/avatars"
head -c 200 /dev/zero > "$FX/comprovantes/doc.bin"
head -c 100 /dev/zero > "$FX/avatars/foto.bin"
export STORAGE_BACKUP_ENABLED="true" STORAGE_BACKUP_FIXTURE_DIR="$FX" STORAGE_BACKUP_ALLOW_FIXTURE="true"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log7")"
check "storage fixture conclui (codigo 0)" test "$code" = "0"
check "coleta fixture logada" contains "$WORK/log7" "etapa=storage-coleta tentativa=1 ok"
check "verify logado" contains "$WORK/log7" "etapa=storage-verify tentativa=1 ok"
check "upload storage p/ subpasta propria" contains "$WORK/rclone.log" "gdrive:Teste/backups/storage"
check "arquivo storage nomeado" contains "$WORK/rclone.log" "matopiba-storage-"
check "checksum storage enviado" contains "$WORK/rclone.log" ".tar.age.sha256"
check "retencao storage lista so subpasta/prefixo" contains "$WORK/rclone.log" "lsf gdrive:Teste/backups/storage --include"
check "retencao storage sem copias antigas nao apaga" not_contains "$WORK/rclone.log" "deletefile"
check "retencao preserva ultimas N logado" contains "$WORK/log7" "manter_ultimas=7"
check "log storage sem nome de objeto/bucket/fixture" not_contains "$WORK/log7" "doc.bin"
check "log storage sem bucket comprovantes" not_contains "$WORK/log7" "comprovantes"
check "log storage sem caminho da fixture" not_contains "$WORK/log7" "$FX"
check "storage concluido logado" contains "$WORK/log7" "storage backup concluido"
unset STORAGE_BACKUP_FIXTURE_DIR

# 8) Falha da coleta: banco ja enviado e preservado, saida nao-zero honesta.
export STORAGE_BACKUP_FIXTURE_DIR="$WORK/nao-existe" STORAGE_BACKUP_ALLOW_FIXTURE="true"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log8")"
check "falha storage sai nao-zero" test "$code" != "0"
check "falha storage nomeia etapa" contains "$WORK/log8" "ERRO etapa=storage-coleta"
check "falha storage declara banco preservado" contains "$WORK/log8" "banco ja enviado e preservado"
check "dump do banco subiu antes da falha" contains "$WORK/rclone.log" ".dump.age"
check "nenhum storage subiu na falha" not_contains "$WORK/rclone.log" "matopiba-storage-"
unset STORAGE_BACKUP_FIXTURE_DIR STORAGE_BACKUP_ALLOW_FIXTURE STORAGE_BACKUP_ALLOW_FIXTURE

# 9) Habilitado sem config: falha do Storage, banco preservado.
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log9")"
check "habilitado sem SUPABASE_URL sai nao-zero" test "$code" != "0"
check "config ausente nomeada" contains "$WORK/log9" "storage-config-SUPABASE_URL-ausente"
check "banco subiu mesmo sem config storage" contains "$WORK/rclone.log" ".dump.age"

# 10) Fixture com chave de servico presente: recusada (producao nao coleta fixture).
export STORAGE_BACKUP_FIXTURE_DIR="$FX" STORAGE_BACKUP_ALLOW_FIXTURE="true" SUPABASE_SERVICE_KEY="chave-teste-nao-real"
code="$(run_backup "$WORK/log10")"
check "fixture com chave recusada" contains "$WORK/log10" "storage-fixture-com-chave-recusada"
check "fixture recusada sai nao-zero" test "$code" != "0"
unset STORAGE_BACKUP_FIXTURE_DIR STORAGE_BACKUP_ALLOW_FIXTURE

# 11) Segredo do Storage redigido do stderr da coleta.
cat > "$WORK/stub-storage.mjs" <<'EOF'
console.log("SENTINELA-STDOUT comprovantes/SENTINELA-doc.pdf");
console.error("falha simulada chave=" + process.env.SUPABASE_SERVICE_KEY
  + " SENTINELA-STDERR comprovantes/SENTINELA-doc.pdf");
process.exit(3);
EOF
export SUPABASE_URL="https://rjahjogidyndphdxevom.supabase.co" \
  STORAGE_BACKUP_SCRIPT="$WORK/stub-storage.mjs"
code="$(run_backup "$WORK/log11")"
check "falha coleta propaga codigo 3" test "$code" = "3"
check "chave storage redigida do log" not_contains "$WORK/log11" "chave-teste-nao-real"
check "stdout bruto storage nao vaza sentinela" not_contains "$WORK/log11" "SENTINELA-STDOUT"
check "stderr bruto storage nao vaza sentinela" not_contains "$WORK/log11" "SENTINELA-STDERR"
check "log sem caminho de objeto do stub" not_contains "$WORK/log11" "SENTINELA-doc.pdf"
check "stderr storage omitido declarado" contains "$WORK/log11" "omitido por seguranca"
unset STORAGE_BACKUP_ENABLED SUPABASE_URL SUPABASE_SERVICE_KEY STORAGE_BACKUP_SCRIPT


# 12) Retencao: preserva ultimas N, apaga so antigas estritas, nunca dump/outro.
# Stub de listagem hostil: devolve tambem dump e nomes fora do padrao.
AGORA="$(date -u +%Y%m%dT%H%M%SZ)"
cat > "$WORK/lsf.txt" <<EOF
matopiba-storage-${AGORA}.tar.age
matopiba-storage-${AGORA}.tar.age.sha256
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261231T000000Z.tar.age
matopiba-storage-20200102T000000Z.tar.age
matopiba-storage-20200102T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
matopiba-20200101T000000Z.dump.age
matopiba-storage-invalido.tar.age
outro-arquivo.tar.age
EOF
mkdir -p "$FX/comprovantes" "$FX/avatars"
export STORAGE_BACKUP_ENABLED="true" STORAGE_BACKUP_FIXTURE_DIR="$FX" \
  STORAGE_BACKUP_ALLOW_FIXTURE="true" STORAGE_RETENTION_KEEP="2" \
  RCLONE_LSF_FILE="$WORK/lsf.txt"
unset SUPABASE_URL SUPABASE_SERVICE_KEY SUPABASE_SERVICE_ROLE_KEY STORAGE_BACKUP_SCRIPT
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log12")"
check "retencao cenario conclui" test "$code" = "0"
check "retencao apaga antiga alem das N" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200102T000000Z.tar.age"
check "retencao apaga checksum da antiga" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101T000000Z.tar.age.sha256"
check "retencao nunca apaga dump do banco" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-20200101T000000Z.dump.age"
check "retencao nunca apaga nome fora do padrao" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-invalido"
check "retencao nunca apaga outro arquivo" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/outro-arquivo"
check "retencao preserva copia recente das N" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-${AGORA}"
check "retencao preserva 2a copia das N" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20261230"
check "retencao nao apaga par incompleto" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20261231"
unset RCLONE_LSF_FILE STORAGE_RETENTION_KEEP

# 13) Coleta vazia autorizada: wrapper nunca envia nem aciona retencao.
FXV="$WORK/fixture-vazia"; mkdir -p "$FXV"
export STORAGE_BACKUP_FIXTURE_DIR="$FXV" \
  MATOPIBA_BACKUP_ALLOW_EMPTY="true" \
  MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM="coleta-vazia-autorizada:fixture-sintetica"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log13")"
check "vazio autorizado sai nao-zero no wrapper" test "$code" != "0"
check "vazio nomeia etapa sem upload/retencao" contains "$WORK/log13" "storage-coleta-vazia-sem-upload-retencao"
check "vazio nao sobe storage" not_contains "$WORK/rclone.log" "matopiba-storage-"
check "vazio nao lista/apaga retencao storage" not_contains "$WORK/rclone.log" "lsf gdrive:Teste/backups/storage"
check "vazio preserva dump do banco" contains "$WORK/rclone.log" ".dump.age"
unset STORAGE_BACKUP_ENABLED STORAGE_BACKUP_FIXTURE_DIR STORAGE_BACKUP_ALLOW_FIXTURE \
  MATOPIBA_BACKUP_ALLOW_EMPTY MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM

echo "---"
if [ "$FAILURES" = "0" ]; then echo "todos os testes passaram"; else echo "$FAILURES teste(s) falharam"; exit 1; fi
