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

# Stubs: age copia entrada->saida; rclone registra chamadas. Para a
# verificacao de conteudo da retencao, o hash "remoto" de um par e o
# sha256 do proprio nome (deterministico): cat devolve esse hash no
# .sha256 e hashsum --download devolve o mesmo, salvo nomes listados em
# RCLONE_CORRUPT (hash divergente), RCLONE_HASH_ERROR (hashsum falha),
# RCLONE_CAT_ERROR (cat falha) ou RCLONE_CAT_GARBAGE (.sha256 invalido).
# RCLONE_LSF_ERROR/RCLONE_LSF_SHA_ERROR fazem a listagem falhar;
# RCLONE_DELETE_ERROR lista basenames cuja exclusao falha;
# RCLONE_LSF_COUNT_FILE + RCLONE_LSF_FAIL_FROM/RCLONE_LSF_FILE2 simulam
# falha/mudanca na reidentificacao (listagens 3+).
cat > "$BIN/age" <<'EOF'
#!/bin/sh
out=""; in=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -r) shift 2;; *) in="$1"; shift;; esac; done
cp "$in" "$out"
EOF
cat > "$BIN/rclone" <<'EOF'
#!/bin/sh
echo "rclone $*" >> "$RCLONE_LOG"
hash_de() { printf '%s' "$1" | sha256sum | awk '{print $1}'; }
case "$1" in
  lsf)
    [ -n "${RCLONE_LSF_ERROR:-}" ] && exit 1
    case "$4" in *sha256*) [ -n "${RCLONE_LSF_SHA_ERROR:-}" ] && exit 1 ;; esac
    arquivo="${RCLONE_LSF_FILE:-}"
    if [ -n "${RCLONE_LSF_COUNT_FILE:-}" ]; then
      n=$(cat "$RCLONE_LSF_COUNT_FILE" 2>/dev/null || echo 0); n=$((n+1))
      echo "$n" > "$RCLONE_LSF_COUNT_FILE"
      if [ -n "${RCLONE_LSF_FAIL_FROM:-}" ] && [ "$n" -ge "$RCLONE_LSF_FAIL_FROM" ]; then exit 1; fi
      if [ -n "${RCLONE_LSF_FILE2:-}" ] && [ "$n" -ge 3 ]; then arquivo="$RCLONE_LSF_FILE2"; fi
    fi
    if [ -n "$arquivo" ] && [ -f "$arquivo" ]; then
      while IFS= read -r linha; do
        case "$linha" in $4) echo "$linha";; esac
      done < "$arquivo"
    fi
    ;;
  deletefile)
    base="$(basename "$2")"
    case " ${RCLONE_DELETE_ERROR:-} " in *" $base "*) exit 1 ;; esac
    ;;
  cat)
    base="$(basename "$2" .sha256)"
    case " ${RCLONE_CAT_ERROR:-} " in *" $base "*) exit 1 ;; esac
    case " ${RCLONE_CAT_GARBAGE:-} " in *" $base "*) echo "conteudo-invalido"; exit 0 ;; esac
    echo "$(hash_de "$base")  $base"
    ;;
  hashsum)
    base="$(basename "$4")"
    case " ${RCLONE_HASH_ERROR:-} " in *" $base "*) exit 1 ;; esac
    case " ${RCLONE_CORRUPT:-} " in
      *" $base "*) echo "$(hash_de "corrompido-$base")  $base" ;;
      *) echo "$(hash_de "$base")  $base" ;;
    esac
    ;;
esac
exit 0
EOF
cat > "$BIN/pg_restore" <<'EOF'
#!/bin/sh
out=""; while [ $# -gt 0 ]; do case "$1" in -f) out="$2"; shift 2;; *) shift;; esac; done
printf '1; 1259 1 TABLE public empresas postgres\n' > "$out"
EOF
cat > "$BIN/curl" <<'EOF2'
#!/bin/sh
echo "curl $*" >> "$ALERT_LOG"
exit "${CURL_EXIT:-0}"
EOF2
chmod +x "$BIN/age" "$BIN/rclone" "$BIN/pg_restore" "$BIN/curl"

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
check "storage fixture listagem vazia: parcial codigo 4" test "$code" = "4"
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
check "storage parcial logado" contains "$WORK/log7" "storage backup parcial"
check "parcial sem encerrado-sem-concluir do trap" not_contains "$WORK/log7" "encerrado sem concluir"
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
check "retencao par incompleto presente: parcial codigo 4" test "$code" = "4"
check "retencao apaga antiga alem das N" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200102T000000Z.tar.age"
check "retencao apaga checksum da antiga" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101T000000Z.tar.age.sha256"
check "retencao nunca apaga dump do banco" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-20200101T000000Z.dump.age"
check "retencao nunca apaga nome fora do padrao" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-invalido"
check "retencao nunca apaga outro arquivo" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/outro-arquivo"
check "retencao preserva copia recente das N" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-${AGORA}"
check "retencao preserva 2a copia das N" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20261230"
check "retencao nao apaga par incompleto" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20261231"
check "retencao verifica conteudo remoto com hashsum --download" contains "$WORK/rclone.log" "hashsum sha256 --download gdrive:Teste/backups/storage/matopiba-storage-${AGORA}.tar.age"
check "retencao le checksum remoto com cat" contains "$WORK/rclone.log" "cat gdrive:Teste/backups/storage/matopiba-storage-${AGORA}.tar.age.sha256"
check "retencao conta so verificadas" contains "$WORK/log12" "verificadas=2 nao_verificadas=0"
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

# 14) Remoto corrompido/divergente: par nao conta, antigas intactas, zero
# exclusoes (fail-closed). Sob a regra antiga (so existir o par), a copia
# de 2020 seria apagada como alem das ultimas 2.
cat > "$WORK/lsf14.txt" <<'EOF'
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261229T000000Z.tar.age
matopiba-storage-20261229T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
matopiba-20200101T000000Z.dump.age
EOF
export STORAGE_BACKUP_ENABLED="true" STORAGE_BACKUP_FIXTURE_DIR="$FX" \
  STORAGE_BACKUP_ALLOW_FIXTURE="true" STORAGE_RETENTION_KEEP="2" \
  RCLONE_LSF_FILE="$WORK/lsf14.txt" \
  RCLONE_CORRUPT="matopiba-storage-20261230T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log14")"
check "corrompido: estado parcial codigo 4 (enviado, retencao pendente)" test "$code" = "4"
check "corrompido: par divergente nao conta, antiga verificada completa piso" contains "$WORK/log14" "verificadas=2 nao_verificadas=1"
check "corrompido: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
check "corrompido: copia antiga intacta" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101"
check "corrompido: dump do banco intocado e enviado" contains "$WORK/rclone.log" ".dump.age"
check "corrompido: dump nunca apagado" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-20200101T000000Z.dump.age"
# 14b) Corrompido tambem na antiga: verificadas abaixo do piso =>
# fail-closed, zero exclusoes mesmo havendo par vencido.
export RCLONE_CORRUPT="matopiba-storage-20261230T000000Z.tar.age matopiba-storage-20200101T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log14b")"
check "log14b: parcial codigo 4" test "$code" = "4"
check "corrompido abaixo do piso: par divergente nao conta" contains "$WORK/log14b" "verificadas=1 nao_verificadas=2"
check "corrompido abaixo do piso: fail-closed logado" contains "$WORK/log14b" "nada apagado (fail-closed)"
check "corrompido abaixo do piso: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_CORRUPT

# 15) Corrompido nao conta, mas verificadas mais velhas completam o piso:
# so a vencida alem das verificadas e apagada; corrompido e preservado.
# Datas relativas: a 3a copia precisa estar dentro da retencao (30d)
# em qualquer data de execucao do CI.
D1="$(date -u -d "@$(( $(date +%s) - 86400 ))" +%Y%m%dT%H%M%SZ)"
D2="$(date -u -d "@$(( $(date +%s) - 2 * 86400 ))" +%Y%m%dT%H%M%SZ)"
D3="$(date -u -d "@$(( $(date +%s) - 3 * 86400 ))" +%Y%m%dT%H%M%SZ)"
cat > "$WORK/lsf15.txt" <<EOF
matopiba-storage-${D1}.tar.age
matopiba-storage-${D1}.tar.age.sha256
matopiba-storage-${D2}.tar.age
matopiba-storage-${D2}.tar.age.sha256
matopiba-storage-${D3}.tar.age
matopiba-storage-${D3}.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
EOF
export RCLONE_LSF_FILE="$WORK/lsf15.txt" \
  RCLONE_CORRUPT="matopiba-storage-${D1}.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log15")"
check "corrompido com piso verificado: parcial codigo 4" test "$code" = "4"
check "corrompido com piso: verificadas completam N" contains "$WORK/log15" "verificadas=2 nao_verificadas=1"
check "corrompido com piso: apaga so vencida alem das verificadas" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101T000000Z.tar.age"
check "corrompido com piso: par corrompido preservado" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-${D1}"
check "corrompido com piso: verificada mais velha preservada" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-${D3}"
unset RCLONE_CORRUPT

# 16) Erro de verificacao (hashsum falha): nao conta e nada e apagado.
export RCLONE_LSF_FILE="$WORK/lsf14.txt" \
  RCLONE_HASH_ERROR="matopiba-storage-20261229T000000Z.tar.age matopiba-storage-20200101T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log16")"
check "erro verificacao: parcial codigo 4" test "$code" = "4"
check "erro verificacao: par nao conta" contains "$WORK/log16" "verificadas=1 nao_verificadas=2"
check "erro verificacao: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_HASH_ERROR

# 17) .sha256 remoto invalido ou ilegivel: nao conta e nada e apagado.
export RCLONE_CAT_GARBAGE="matopiba-storage-20261230T000000Z.tar.age matopiba-storage-20200101T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log17")"
check "log17: parcial codigo 4" test "$code" = "4"
check "checksum invalido: par nao conta" contains "$WORK/log17" "verificadas=1 nao_verificadas=2"
check "checksum invalido: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_CAT_GARBAGE
export RCLONE_CAT_ERROR="matopiba-storage-20261230T000000Z.tar.age matopiba-storage-20200101T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log17b")"
check "log17b: parcial codigo 4" test "$code" = "4"
check "checksum ilegivel: par nao conta" contains "$WORK/log17b" "verificadas=1 nao_verificadas=2"
check "checksum ilegivel: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_CAT_ERROR

# 18) Dois objetos remotos com o mesmo nome (Drive permite): identificacao
# por nome ambigua interrompe a retencao sem verificar nem apagar nada,
# mesmo havendo candidato vencido que a logica de dedupe apagaria.
cat > "$WORK/lsf18.txt" <<'EOF'
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20200102T000000Z.tar.age
matopiba-storage-20200102T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
EOF
export RCLONE_LSF_FILE="$WORK/lsf18.txt" ALERT_WEBHOOK_URL="https://webhook.invalid/teste" ALERT_LOG="$WORK/alert.log"
: > "$WORK/alert.log"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log18")"
check "duplicado: parcial codigo 4, nao sucesso completo" test "$code" = "4"
check "duplicado: ERRO parcial logado" contains "$WORK/log18" "ERRO etapa=storage-retencao codigo=4 estado=parcial"
check "duplicado: backup enviado nao invalidado" contains "$WORK/log18" "backup parcial"
check "duplicado: alerta STORAGE PARCIAL enviado" contains "$WORK/alert.log" "STORAGE PARCIAL"
check "duplicado: retencao interrompida logada" contains "$WORK/log18" "nomes duplicados no remoto"
check "duplicado: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
check "duplicado: nenhuma verificacao por nome ambiguo" not_contains "$WORK/rclone.log" "hashsum"
check "duplicado: nenhum cat por nome ambiguo" not_contains "$WORK/rclone.log" "rclone cat"
# 18b) Duplicidade so no .sha256 tambem interrompe sem apagar.
cat > "$WORK/lsf18b.txt" <<'EOF'
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261229T000000Z.tar.age
matopiba-storage-20261229T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
EOF
export RCLONE_LSF_FILE="$WORK/lsf18b.txt"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log18b")"
check "log18b: parcial codigo 4" test "$code" = "4"
check "duplicado checksum: retencao interrompida logada" contains "$WORK/log18b" "nomes duplicados no remoto"
check "duplicado checksum: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"

# 18c) Retencao parcial SEM webhook: exit 4 mesmo assim (estado parcial
# nao depende do webhook p/ existir nem vira sucesso completo).
export RCLONE_LSF_FILE="$WORK/lsf18.txt"
unset ALERT_WEBHOOK_URL
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log18c")"
check "parcial sem webhook: codigo 4" test "$code" = "4"
check "parcial sem webhook: ERRO parcial logado" contains "$WORK/log18c" "ERRO etapa=storage-retencao codigo=4 estado=parcial"
check "parcial sem webhook: sem STORAGE OK" not_contains "$WORK/log18c" "STORAGE OK"
check "parcial sem webhook: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
# 18d) Retencao parcial com webhook configurado mas FALHANDO (curl -f com
# HTTP erro sai 22; conexao recusada sairia 7): exit 4 preservado, falha
# do alerta nao mascara a retencao como sucesso.
export ALERT_WEBHOOK_URL="https://webhook.invalid/teste" ALERT_LOG="$WORK/alert.log" CURL_EXIT=22
: > "$WORK/alert.log"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log18d")"
check "parcial webhook falhando: codigo 4" test "$code" = "4"
check "parcial webhook falhando: alerta tentado" contains "$WORK/alert.log" "STORAGE PARCIAL"
check "parcial webhook falhando: ERRO parcial logado" contains "$WORK/log18d" "ERRO etapa=storage-retencao codigo=4 estado=parcial"
check "parcial webhook falhando: sem STORAGE OK" not_contains "$WORK/log18d" "STORAGE OK"
check "parcial webhook falhando: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset CURL_EXIT ALERT_WEBHOOK_URL

# 19) Par antigo CORROMPIDO alem das 7 verificadas: candidato e verificado
# antes de apagar e, divergente, e preservado (zero exclusao dele); o
# candidato antigo integro verificado e apagado. Piso padrao (7).
cat > "$WORK/lsf19.txt" <<'EOF'
matopiba-storage-20261231T000000Z.tar.age
matopiba-storage-20261231T000000Z.tar.age.sha256
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261229T000000Z.tar.age
matopiba-storage-20261229T000000Z.tar.age.sha256
matopiba-storage-20261228T000000Z.tar.age
matopiba-storage-20261228T000000Z.tar.age.sha256
matopiba-storage-20261227T000000Z.tar.age
matopiba-storage-20261227T000000Z.tar.age.sha256
matopiba-storage-20261226T000000Z.tar.age
matopiba-storage-20261226T000000Z.tar.age.sha256
matopiba-storage-20261225T000000Z.tar.age
matopiba-storage-20261225T000000Z.tar.age.sha256
matopiba-storage-20200102T000000Z.tar.age
matopiba-storage-20200102T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
EOF
unset STORAGE_RETENTION_KEEP ALERT_WEBHOOK_URL
export RCLONE_LSF_FILE="$WORK/lsf19.txt" \
  RCLONE_CORRUPT="matopiba-storage-20200101T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log19")"
check "antigo corrompido apos 7: parcial codigo 4" test "$code" = "4"
check "antigo corrompido apos 7: piso de 7 verificadas" contains "$WORK/log19" "verificadas=7"
check "antigo corrompido apos 7: candidato verificado antes de decidir" contains "$WORK/rclone.log" "hashsum sha256 --download gdrive:Teste/backups/storage/matopiba-storage-20200101T000000Z.tar.age"
check "antigo corrompido apos 7: preservado, zero exclusao dele" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101"
check "antigo corrompido apos 7: candidato integro verificado apagado" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200102T000000Z.tar.age"
check "antigo corrompido apos 7: verificacao precede exclusao" sh -c "awk '/hashsum.*20200102/{h=NR} /deletefile.*20200102/{d=NR} END{exit !(h && d && h<d)}' '$WORK/rclone.log'"
check "antigo corrompido apos 7: preservacao logada" contains "$WORK/log19" "candidato stamp=20200101T000000Z nao verificado"
check "antigo corrompido apos 7: contadores" contains "$WORK/log19" "apagadas=1 candidatos_preservados=1 falhas=1"
unset RCLONE_CORRUPT

# 20) Par antigo ILEGIVEL alem das 7 verificadas (cat do .sha256 falha):
# preservado, zero exclusoes.
export RCLONE_CAT_ERROR="matopiba-storage-20200101T000000Z.tar.age matopiba-storage-20200102T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log20")"
check "log20: parcial codigo 4" test "$code" = "4"
check "antigo ilegivel apos 7: piso de 7 verificadas" contains "$WORK/log20" "verificadas=7"
check "antigo ilegivel apos 7: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
check "antigo ilegivel apos 7: candidatos preservados logados" contains "$WORK/log20" "candidatos_preservados=2"
unset RCLONE_CAT_ERROR
# 20b) Ilegivel no download (hashsum falha) alem das 7: idem.
export RCLONE_HASH_ERROR="matopiba-storage-20200101T000000Z.tar.age matopiba-storage-20200102T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log20b")"
check "log20b: parcial codigo 4" test "$code" = "4"
check "antigo sem download apos 7: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
check "antigo sem download apos 7: candidatos preservados" contains "$WORK/log20b" "candidatos_preservados=2"
unset RCLONE_HASH_ERROR

# 21) Falha ao identificar objeto remoto (listagem falha): nada apagado.
export RCLONE_LSF_ERROR="1"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log21")"
check "listagem falhou: parcial codigo 4" test "$code" = "4"
check "listagem falhou: logado sem apagar" contains "$WORK/log21" "listagem falhou; nada apagado"
check "listagem falhou: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_LSF_ERROR
export RCLONE_LSF_SHA_ERROR="1"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log21b")"
check "log21b: parcial codigo 4" test "$code" = "4"
check "listagem checksum falhou: logado sem apagar" contains "$WORK/log21b" "listagem de checksums falhou; nada apagado"
check "listagem checksum falhou: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_LSF_SHA_ERROR

# 22) Reidentificacao antes de apagar diverge (duplicidade aparece ou
# listagem falha na 2a leitura): zero exclusoes mesmo com candidatos
# ja verificados.
export STORAGE_RETENTION_KEEP="2" RCLONE_LSF_FILE="$WORK/lsf15.txt"
# 2a listagem = 1a + uma linha duplicada (objeto homonimo apareceu).
{ cat "$WORK/lsf15.txt"; head -n 1 "$WORK/lsf15.txt"; } > "$WORK/lsf22.txt"
echo 0 > "$WORK/lsf-count"
export RCLONE_LSF_COUNT_FILE="$WORK/lsf-count" RCLONE_LSF_FILE2="$WORK/lsf22.txt"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log22")"
check "log22: parcial codigo 4" test "$code" = "4"
check "reidentificacao divergiu: logado" contains "$WORK/log22" "reidentificacao divergiu"
check "reidentificacao divergiu: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
echo 0 > "$WORK/lsf-count"
unset RCLONE_LSF_FILE2
export RCLONE_LSF_FAIL_FROM="3"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log22b")"
check "log22b: parcial codigo 4" test "$code" = "4"
check "reidentificacao falhou: logado" contains "$WORK/log22b" "reidentificacao divergiu"
check "reidentificacao falhou: zero exclusoes" not_contains "$WORK/rclone.log" "deletefile"
unset RCLONE_LSF_FAIL_FROM RCLONE_LSF_COUNT_FILE

# 23) Falha ao excluir objeto remoto: par fica integro (checksum nao
# tentado), falha logada; outro candidato verificado e apagado.
cat > "$WORK/lsf23.txt" <<'EOF'
matopiba-storage-20261230T000000Z.tar.age
matopiba-storage-20261230T000000Z.tar.age.sha256
matopiba-storage-20261229T000000Z.tar.age
matopiba-storage-20261229T000000Z.tar.age.sha256
matopiba-storage-20200102T000000Z.tar.age
matopiba-storage-20200102T000000Z.tar.age.sha256
matopiba-storage-20200101T000000Z.tar.age
matopiba-storage-20200101T000000Z.tar.age.sha256
EOF
export RCLONE_LSF_FILE="$WORK/lsf23.txt" \
  RCLONE_DELETE_ERROR="matopiba-storage-20200102T000000Z.tar.age"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log23")"
check "exclusao falhou: parcial codigo 4" test "$code" = "4"
check "exclusao falhou: logado par preservado" contains "$WORK/log23" "exclusao do arquivo falhou; par preservado"
check "exclusao falhou: checksum do par nao tentado" not_contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200102T000000Z.tar.age.sha256"
check "exclusao falhou: outro candidato verificado apagado" contains "$WORK/rclone.log" "deletefile gdrive:Teste/backups/storage/matopiba-storage-20200101T000000Z.tar.age"
check "exclusao falhou: contadores" contains "$WORK/log23" "apagadas=1 candidatos_preservados=0 falhas=1"
# 23b) Arquivo apagado mas checksum nao: falha logada, nunca silenciosa.
export RCLONE_DELETE_ERROR="matopiba-storage-20200101T000000Z.tar.age.sha256"
: > "$WORK/rclone.log"
code="$(run_backup "$WORK/log23b")"
check "log23b: parcial codigo 4" test "$code" = "4"
check "exclusao checksum falhou: logado orfao" contains "$WORK/log23b" "exclusao do checksum falhou"
check "exclusao checksum falhou: contadores" contains "$WORK/log23b" "apagadas=1 candidatos_preservados=0 falhas=1"
unset RCLONE_DELETE_ERROR RCLONE_LSF_FILE STORAGE_RETENTION_KEEP \
  STORAGE_BACKUP_ENABLED STORAGE_BACKUP_FIXTURE_DIR STORAGE_BACKUP_ALLOW_FIXTURE

echo "---"
if [ "$FAILURES" = "0" ]; then echo "todos os testes passaram"; else echo "$FAILURES teste(s) falharam"; exit 1; fi
