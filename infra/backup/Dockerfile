# Servico cron de backup (Railway): pg_dump + age + rclone (+ Node p/ o
# backup do Storage, DESLIGADO por padrao via STORAGE_BACKUP_ENABLED).
# Sem servidor, sem porta.
#
# Pins (auditoria 2027-01-02): base pinada por digest e pacotes apk
# DIRETOS pinados na versao exata; dependencias transitivas ainda
# resolvem do indice vivo (sem reprodutibilidade integral). A versao
# Alpine declarada e a constante abaixo (fonte unica p/ o gate, que
# confere /etc/alpine-release dentro da imagem — pin de pacote nao
# comprova a versao da distribuicao). O indice Alpine substitui a versao em security update: quando uma versao
# pinada sair do indice,
# o build FALHA alto (nunca drift silencioso de pacote) e exige bump
# consciente aqui + gate verde no CI antes de qualquer rebuild no
# Railway. Bump: atualizar digest/versoes, rodar o gate
# (backend/tests/backupStorageGate.test.js confere as versoes dentro da
# imagem contra estes pins e roda as suites funcionais na imagem).
FROM postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325
ARG ALPINE_VERSION=3.25
RUN test "$(cut -d. -f1,2 /etc/alpine-release)" = "$ALPINE_VERSION"
RUN apk add --no-cache age=1.4.0-r0 rclone=1.76.0-r0 curl=8.24.0-r0 ca-certificates=20261020-r0 nodejs=26.15.1-r0
COPY backup.sh restore-test.sh storage-backup.mjs /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore-test.sh /usr/local/bin/storage-backup.mjs
CMD ["/usr/local/bin/backup.sh"]
