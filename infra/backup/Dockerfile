# Servico cron de backup (Railway): pg_dump + age + rclone. Sem servidor, sem porta.
FROM postgres:17-alpine
RUN apk add --no-cache age rclone curl ca-certificates
COPY backup.sh restore-test.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore-test.sh
CMD ["/usr/local/bin/backup.sh"]
