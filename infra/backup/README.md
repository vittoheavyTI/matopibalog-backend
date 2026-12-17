# Backup Supabase -> Google Drive (Railway cron)

Em produção desde 2026-12-12: pares `.dump.age` + `.sha256` diários no Drive
conferidos em 2026-12-17 (6 pares, 12–17/12, início ~06:19 UTC = 03:19 -03;
expressão exata do cron vive no dashboard do Railway, não neste repo).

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
5. **Teste de restauração** (`restore-test.sh`) com a chave privada, fora do
   serviço de backup; repetir mensalmente. Backup sem restauração testada
   não conta como backup. Em 2026-12-17 o checksum do par mais recente foi
   conferido e um drill sintético descartável (dump→age→restore→integridade)
   passou, mas o restore da cópia real segue pendente da chave privada, que
   fica fora do Railway/repo com o Jordão — sem ela, ninguém descriptografa.

## Limites honestos
- Cobre o banco PostgreSQL. Arquivos do Supabase Storage não entram neste dump
  (6 buckets no código: `comprovantes` c/ prefixo `avatars/`, `fretes-documentos`,
  `fretes-evidencias`, `fretes-odometro`, `contratos-comerciais`, `support-tickets`;
  backup de Storage ainda manual/pendente — ver `docs/backup_storage_env_vars.md`).
- Retenção: `RETENTION_DAYS` padrão 30, piso 7 no script; a limpeza só roda após
  upload com sucesso, então falha prolongada preserva a última cópia boa. Não há
  camadas semanal/mensal nem verificação pós-upload no Drive.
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

Testes com stubs (sem banco/Drive): `sh infra/backup/test-backup.sh` e
`sh infra/backup/test-restore.sh`. O `backup.sh` valida o formato do
`AGE_RECIPIENT` (62 caracteres, logado por ser chave pública) e o TOC do dump
(`pg_restore --list`) antes de criptografar.
