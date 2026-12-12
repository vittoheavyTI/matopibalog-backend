# Backup Supabase -> Google Drive (Railway cron)

Preparado, **sem deploy** ate Jordao escolher o Drive/pasta.

## Como funciona
Servico cron no Railway (sem porta, roda e sai): `pg_dump` (formato custom)
do Supabase -> criptografia `age` (so a chave **publica** fica no Railway)
-> upload via `rclone` para o Google Drive escolhido -> checksum SHA-256
-> retencao (padrao 30 dias) -> alerta opcional por webhook.

## Variaveis no Railway (nunca no repo)
| Variavel | Valor |
|---|---|
| `PGHOST` | host do session pooler (não é segredo) |
| `PGPORT` | `5432` (session pooler) |
| `PGUSER` | `postgres.<project-ref>` no pooler (não é segredo) |
| `PGDATABASE` | `postgres` |
| `PGSSLMODE` | `require` |
| `PGPASSWORD` | senha do banco, colada sozinha (segredo; sem montar URI) |
| `DATABASE_URL` | alternativa legada: connection string completa (dispensável com as variáveis acima) |
| `AGE_RECIPIENT` | chave publica `age1...` (privada guardada fora, com Jordao) |
| `RCLONE_REMOTE` | ex. `gdrive:MatopibaLog/backups` |
| `RCLONE_CONFIG_GDRIVE_TYPE` | `drive` |
| `RCLONE_CONFIG_GDRIVE_SCOPE` | `drive.file` (so enxerga o que ele cria) |
| `RCLONE_CONFIG_GDRIVE_TOKEN` | token OAuth gerado no `rclone authorize` (segredo) |
| `RETENTION_DAYS` | opcional, padrao 30 |
| `ALERT_WEBHOOK_URL` | opcional (Discord/Slack/ntfy) |

## Deploy (quando o Drive for escolhido)
1. Gerar par age local: `age-keygen -o matopiba-backup.key` (privada fora do Railway/repo).
2. Autorizar rclone no Drive escolhido com escopo `drive.file`.
3. Novo servico no projeto Railway do Matopiba: root `infra/backup`, Dockerfile,
   cron diario (ex. `17 6 * * *` UTC = 03:17 -03), variaveis acima.
4. Rodar uma vez manualmente e conferir arquivo + `.sha256` no Drive.
5. **Teste de restauracao** (`restore-test.sh`) com a chave privada, fora do
   servico de backup; repetir mensalmente. Backup sem restauracao testada
   nao conta como backup.

## Limites honestos
- Cobre o banco PostgreSQL. Arquivos do Supabase Storage nao entram neste dump.
- Custo Railway: execucao curta diaria, dentro do uso incluido do Hobby na
  pratica; acompanhar na fatura.
- Ao assinar Supabase pago, manter este backup externo como segunda copia.

## Observabilidade, timeout e retry

Correcao do crash silencioso de 2026-12-12 03:19 -03 (pg_dump morreu sem
mensagem nos logs): o `backup.sh` agora loga cada etapa com timestamp UTC,
duracao e codigo de saida, captura o stderr de cada comando e o imprime
redigido (segredos conhecidos viram `***`) em caso de falha. Saida nao-zero
sempre vem com `ERRO etapa=<etapa> codigo=<n>`; codigos uteis: `124`=timeout,
`137`=SIGKILL/OOM, `143`=SIGTERM.

`pg_dump` e upload tem timeout e retry com backoff (idempotentes). Ajustaveis
por variavel, com padroes seguros: `PG_DUMP_TIMEOUT_SECONDS` (900),
`PG_DUMP_ATTEMPTS` (3), `UPLOAD_TIMEOUT_SECONDS` (600), `UPLOAD_ATTEMPTS` (3),
`BACKUP_RETRY_DELAY_SECONDS` (20), `PGCONNECT_TIMEOUT` (30).

Testes com stubs (sem banco/Drive): `sh infra/backup/test-backup.sh`
(rodam tambem no CI em `.github/workflows/backup-ci.yml`).
