#!/bin/sh
# Testes do restore-test.sh com stubs (sem Drive, sem banco, sem segredos).
# Uso: sh infra/backup/test-restore.sh
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"; mkdir -p "$BIN"
FAILURES=0
check() { desc="$1"; shift; if "$@"; then echo "ok - $desc"; else echo "FALHOU - $desc"; FAILURES=$((FAILURES+1)); fi; }
contains() { grep -q "$2" "$1"; }
not_contains() { ! grep -q "$2" "$1"; }

# rclone stub: remoto falso com 2 dumps; o mais novo NAO tem .sha256.
REMOTE="$WORK/remote"; mkdir -p "$REMOTE"
printf 'dump-velho' > "$REMOTE/matopiba-20261216T000000Z.dump.age"
( cd "$REMOTE" && sha256sum matopiba-20261216T000000Z.dump.age \
    > matopiba-20261216T000000Z.dump.age.sha256 )
printf 'dump-novo-incompleto' > "$REMOTE/matopiba-20261217T000000Z.dump.age"
cat > "$BIN/rclone" <<'EOF'
#!/bin/sh
case "$1" in
  lsf) # rclone lsf REMOTE --include PADRAO
    for f in "$FAKE_REMOTE"/*; do
      case "$(basename "$f")" in $4) basename "$f";; esac
    done ;;
  copy) cp "$FAKE_REMOTE/$(basename "$2")" "$3/" ;;
esac
EOF
cat > "$BIN/age" <<'EOF'
#!/bin/sh
out=""; in=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -i) shift 2;; -d) shift;; *) in="$1"; shift;; esac; done
cp "$in" "$out"
EOF
cat > "$BIN/pg_restore" <<'EOF'
#!/bin/sh
case " $* " in
  *" --list "*) echo "1; 1259 1 TABLE public empresas postgres" ;;
  *) echo "pg_restore: error: schema \"extensions\" already exists" >&2
     [ -n "${PG_RESTORE_UNEXPECTED:-}" ] && echo "pg_restore: error: relation \"x\" does not exist" >&2
     exit 1 ;;
esac
EOF
cat > "$BIN/psql" <<'EOF'
#!/bin/sh
case " $* " in *"count(*) from information_schema"*) echo 8;; *) echo "tabelas_public=8";; esac
EOF
chmod +x "$BIN"/*
printf 'AGE-SECRET-KEY-TESTE\n' > "$WORK/key.txt"; chmod 600 "$WORK/key.txt"

run_restore() { # run_restore <log>; env extra ja exportado
  PATH="$BIN:$PATH" FAKE_REMOTE="$REMOTE" RCLONE_REMOTE="gdrive:Teste/backups" \
  AGE_IDENTITY_FILE="$WORK/key.txt" sh "$DIR/restore-test.sh" > "$1" 2>&1
  echo $?
}

# 1) Par incompleto mais novo e pulado; checksum+decrypt+list ok; avisos claros.
code="$(run_restore "$WORK/log1")"
check "fallback p/ par completo conclui" test "$code" = "0"
check "avisa par incompleto pulado" contains "$WORK/log1" "par incompleto"
check "testa o par completo" contains "$WORK/log1" "testando matopiba-20261216T000000Z.dump.age"
check "avisa restore real nao exercitado" contains "$WORK/log1" "restore real NAO exercitado"
check "avisa storage nao exercitado" contains "$WORK/log1" "Storage NAO exercitado"
check "cronometra total" contains "$WORK/log1" "duracao_total="

# 2) Destino igual a producao e recusado; host Supabase exige confirmacao.
code="$(TEST_DATABASE_URL="postgres://u:p@host/db" DATABASE_URL="postgres://u:p@host/db" run_restore "$WORK/log2")"
check "TEST igual DATABASE recusado" test "$code" != "0"
check "recusa nomeia o motivo" contains "$WORK/log2" "igual a DATABASE_URL"
code="$(TEST_DATABASE_URL="postgres://u:p@db.exemplo.supabase.co/db" run_restore "$WORK/log3")"
check "host Supabase sem confirmacao recusado" test "$code" != "0"
check "recusa pede CONFIRM_DISPOSABLE" contains "$WORK/log3" "CONFIRM_DISPOSABLE=1"

# 3) Restore com erro esperado (extensions) + integridade ok = sucesso.
code="$(TEST_DATABASE_URL="postgres://u:p@localhost:55442/descartavel" run_restore "$WORK/log4")"
check "erro esperado nao reprova restore" test "$code" = "0"
check "classifica erros esperados" contains "$WORK/log4" "esperados=1"

# 4) Erro inesperado reprova mesmo com tabelas presentes.
code="$(PG_RESTORE_UNEXPECTED=1 TEST_DATABASE_URL="postgres://u:p@localhost:55442/descartavel" run_restore "$WORK/log5")"
check "erro inesperado reprova" test "$code" != "0"
check "reprovacao nomeia o motivo" contains "$WORK/log5" "erros nao esperados"

# 5) Manifesto de storage confere.
mkdir -p "$WORK/storage/comprovantes/avatars"
printf 'foto' > "$WORK/storage/comprovantes/avatars/u1.jpg"
( cd "$WORK/storage" && sha256sum comprovantes/avatars/u1.jpg > "$WORK/manifest.sha256" )
code="$(STORAGE_BACKUP_DIR="$WORK/storage" STORAGE_MANIFEST="$WORK/manifest.sha256" run_restore "$WORK/log6")"
check "manifesto storage ok" test "$code" = "0"
check "conta objetos storage" contains "$WORK/log6" "objetos storage conferidos: 1"


check "manifesto legado sem caminho de objeto no log" not_contains "$WORK/log6" "u1.jpg"

# 6) Manifesto v2 (storage-backup.mjs) via --verify, sem STORAGE_MANIFEST.
FXR="$WORK/fixture-v2"; mkdir -p "$FXR/comprovantes"
printf 'conteudo-sintetico' > "$FXR/comprovantes/SENTINELA-doc.pdf"
node "$DIR/storage-backup.mjs" --fixture "$FXR" --apply --dest "$WORK/backup-v2" >/dev/null
code="$(STORAGE_BACKUP_DIR="$WORK/backup-v2" run_restore "$WORK/log7")"
check "manifesto v2 confere via verify" test "$code" = "0"
check "manifesto v2 conta objetos" contains "$WORK/log7" "objetos storage conferidos: 1"
check "manifesto v2 sem nome de objeto no log" not_contains "$WORK/log7" "SENTINELA-doc"
printf 'adulterado-mesmo-tam' > "$WORK/backup-v2/objetos/comprovantes/SENTINELA-doc.pdf"
code="$(STORAGE_BACKUP_DIR="$WORK/backup-v2" run_restore "$WORK/log8")"
check "manifesto v2 adulterado reprova" test "$code" != "0"
check "reprovacao v2 sem nome de objeto no log" not_contains "$WORK/log8" "SENTINELA-doc"

echo "---"
if [ "$FAILURES" = "0" ]; then echo "todos os testes passaram"; else echo "$FAILURES teste(s) falharam"; exit 1; fi
