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
| `STORAGE_BACKUP_ENABLED` | **ausente/`false` = desligado (padrao)**; so `true` coleta o Storage |
| `SUPABASE_URL` | so com Storage habilitado: `https://<project-ref>.supabase.co` (referencia ao backend) |
| `SUPABASE_SERVICE_KEY` | so com Storage habilitado: referencia a variavel do backend, nunca copiar valor p/ repo/chat (script tambem aceita `SUPABASE_SERVICE_ROLE_KEY`) |
| `STORAGE_RCLONE_REMOTE` | opcional; padrao `${RCLONE_REMOTE}/storage` |
| `STORAGE_RETENTION_DAYS` | opcional; padrao `RETENTION_DAYS`, piso 7 |
| `STORAGE_BACKUP_TIMEOUT_SECONDS` | opcional; padrao 1800 (coleta) |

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

## Backup do Storage (preparado, DESLIGADO — ainda não executado)
Desde 2026-12-31 o mesmo serviço cron tem o backup do Storage **preparado e
desligado por padrão** (`STORAGE_BACKUP_ENABLED` ausente/`false`): merge/deploy
não coleta nada nem exige variável nova. O **backup real do Storage ainda não
foi executado**; habilitar e a primeira coleta são gate de Jordão.

Quando habilitado (`true`, após o backup do banco já enviado):
`storage-backup.mjs --apply` lista os buckets **vivos** da Storage API (sem
lista fixa; inclui o bucket `avatars` criado pela migration 151 e o prefixo
legado `comprovantes/avatars/`), baixa os bytes originais p/ diretório
temporário com manifesto v2 SHA-256, `--verify` confere 100% dos hashes e
detecta extras, depois tar + `age` com o mesmo `AGE_RECIPIENT` + `.sha256`
externo + upload rclone p/ subpasta própria (`${RCLONE_REMOTE}/storage` ou
`STORAGE_RCLONE_REMOTE`) como `matopiba-storage-<stamp>.tar.age`, com retenção
escopada só a esse prefixo. A confirmação exata amarrada ao project ref é
derivada internamente só neste ramo habilitado; o script recusa URL de outro
projeto e restore em produção. Falha do Storage não apaga nem invalida o
backup do banco já enviado, mas a saída final é não-zero com alerta próprio.
Restore continua fora do serviço: descriptografar fora, `--verify` e restore
só em projeto descartável separado (nunca produção).

## Limites honestos
- O dump cobre o banco PostgreSQL; arquivos do Storage só entram com
  `STORAGE_BACKUP_ENABLED=true` (acima). Enquanto desligado, o backup do
  Storage segue manual/pendente — ver `docs/backup_storage_env_vars.md`.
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

Testes com stubs/fixture (sem banco/Drive/rede): `sh infra/backup/test-backup.sh`,
`sh infra/backup/test-restore.sh` e `node infra/backup/test-storage-backup.mjs`
(19 casos sintéticos do script v2). CI: gate em
`backend/tests/backupStorageGate.test.js` dentro do Backend CI (nenhum
workflow cobre `infra/backup/**` e a integração GitHub atual não tem
permissão p/ criar workflow novo — 403 confirmado em 2026-12-31; ressalva:
o Backend CI filtra `paths: backend/**`, então PR futura só de
`infra/backup/**` não dispara o gate — incluir o gate/teste ou rodar local). O `backup.sh` valida o formato do
`AGE_RECIPIENT` (62 caracteres, logado por ser chave pública) e o TOC do dump
(`pg_restore --list`) antes de criptografar.
