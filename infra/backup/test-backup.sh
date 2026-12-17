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

echo "---"
if [ "$FAILURES" = "0" ]; then echo "todos os testes passaram"; else echo "$FAILURES teste(s) falharam"; exit 1; fi
