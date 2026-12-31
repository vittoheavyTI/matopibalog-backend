# Servico cron de backup (Railway): pg_dump + age + rclone (+ Node p/ o
# backup do Storage, DESLIGADO por padrao via STORAGE_BACKUP_ENABLED).
# Sem servidor, sem porta.
FROM postgres:17-alpine
RUN apk add --no-cache age rclone curl ca-certificates nodejs
COPY backup.sh restore-test.sh storage-backup.mjs /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore-test.sh /usr/local/bin/storage-backup.mjs
CMD ["/usr/local/bin/backup.sh"]
