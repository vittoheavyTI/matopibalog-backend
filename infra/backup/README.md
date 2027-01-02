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
| `STORAGE_RETENTION_KEEP` | opcional; padrao 7 — ultimas copias boas do Storage sempre preservadas |
| `MATOPIBA_BACKUP_MIN_OBJECTS` / `MATOPIBA_BACKUP_MIN_BYTES` | opcionais; piso absoluto anti-parcial da coleta |
| `MATOPIBA_BACKUP_PREVIOUS_MANIFEST` | opcional; manifesto anterior p/ recusar queda brusca (ver runbook) |
| `MATOPIBA_BACKUP_MAX_DROP_PERCENT` | opcional; padrao 50 (com manifesto anterior) |
| `MATOPIBA_BACKUP_ALLOW_EMPTY` + `MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM` | dupla autorizacao de coleta vazia; mesmo assim o wrapper nao envia vazio nem aciona retencao |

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
lista fixa), baixa os bytes originais p/ diretório temporário, **relista e
reconcilia o inventário ao fim** (conjunto, tamanho, `etag`, `updated_at` e
config de bucket; divergência ou metadado ausente aborta sem manifesto —
a API não oferece snapshot transacional, então isto detecta mudança entre
as duas listagens, não garante atomicidade), gera manifesto v2 SHA-256,
`--verify` confere 100% dos hashes e detecta extras/duplicados/adulteração,
depois tar + `age` com o mesmo `AGE_RECIPIENT` + `.sha256` externo + upload
rclone p/ subpasta própria (`${RCLONE_REMOTE}/storage` ou
`STORAGE_RCLONE_REMOTE`) como `matopiba-storage-<stamp>.tar.age`.

Proteções: coleta vazia nunca é enviada nem aciona retenção (escape do script
exige duas autorizações independentes e mesmo assim o wrapper barra o envio);
piso absoluto opcional e recusa de queda brusca vs manifesto anterior quando
configurados (sem manifesto anterior nem piso, queda brusca não é detectável
— limite explícito); retenção só apaga nomes estritos
`matopiba-storage-<stamp>.tar.age(+.sha256)` na subpasta própria, mais velhos
que `STORAGE_RETENTION_DAYS` **e** além das últimas `STORAGE_RETENTION_KEEP`
cópias boas **verificadas no conteúdo remoto** — nunca dumps do banco nem
outros nomes. Existir o par no Drive não basta: antes de contar como boa,
cada cópia (da mais nova p/ a mais velha, até completar o piso, incluindo a
recém-enviada) tem o `.sha256` remoto lido (`rclone cat`, formato e nome
validados) e o `.tar.age` remoto baixado e hasheado localmente
(`rclone hashsum sha256 --download` — sem `--download` o hash viria de
metadado do provedor, que no Drive pode não existir e não prova o conteúdo
atual; sucesso do `rclone copy` também não prova). Divergência ou erro de
verificação: o par não conta, é preservado p/ inspeção e, se as verificadas
ficarem abaixo do piso, **nada é apagado** (fail-closed). Todo candidato à
exclusão (vencido e além do piso) também é verificado antes de apagar:
atingir o piso não torna seguro apagar par não verificado — candidato
corrompido/ilegível é preservado, conta como falha da retenção (alerta) e
volta a ser baixado a cada execução até inspeção manual. Como o Drive
permite dois objetos com o mesmo nome e a identificação é por nome
(`cat`/`hashsum`/`deletefile` seriam ambíguos), nome estrito duplicado
(arquivo ou `.sha256`) interrompe a retenção sem verificar nem apagar
nada; antes de excluir, a listagem é refeita e tem de ser idêntica à
inicial (duplicidade/sumiço/aparição ou falha de listagem = nada
apagado). Falha ao excluir o arquivo preserva o par inteiro (checksum
nem é tentado); falha ao excluir o checksum após o arquivo é logada
(checksum órfão), nunca silenciosa. Custo: baixar até
`STORAGE_RETENTION_KEEP` arquivos do piso + cada candidato vencido por
execução. Limites: arquivo e `.sha256` substituídos de forma consistente
no Drive não são detectáveis sem âncora externa; conteúdo trocado sob o
mesmo nome entre verificar e apagar (TOCTOU) também não — quem tem
escrita na pasta poderia apagar o piso diretamente, esse é o limite do
modelo. Logs (stdout/stderr)
nunca contêm nome de bucket/caminho/objeto: só contagens e IDs técnicos
`obj_<hex>` com sal aleatório por execução; stdout/stderr bruto das etapas
do Storage não é impresso pelo wrapper. A confirmação exata amarrada ao
project ref é derivada internamente só neste ramo habilitado; o script recusa
URL de outro projeto e restore em produção. Falha do Storage não apaga nem
invalida o backup do banco já enviado, mas a saída final é não-zero com
alerta próprio.

Restore continua fora do serviço: descriptografar fora, `--verify` e restore
só em projeto descartável separado (nunca produção), em bucket-alvo
**privado já existente**, de forma idempotente (já presente e íntegro é
mantido; divergente aborta sem sobrescrever). O restore automatizado sobe
os bytes sob prefixo do bucket de origem e re-baixa conferindo hash; recriar
buckets com nome/privacidade/limites originais, policies/RLS, metadados
(MIME/cache/created_at), Auth/usuários e env vars é **manual** — ver
`docs/runbook_backup_restore.md` §10.3. `restore-test.sh` aceita o backup v2
(`manifest.json`+`manifest.sha256` via `--verify`) e o manifesto legado
formato `sha256sum`; o manifesto v2 **não** é formato `sha256sum`.

## Limites honestos
- O dump cobre o banco PostgreSQL; arquivos do Storage só entram com
  `STORAGE_BACKUP_ENABLED=true` (acima). Enquanto desligado, o backup do
  Storage segue manual/pendente — ver `docs/backup_storage_env_vars.md`.
- Retenção do banco: `RETENTION_DAYS` padrão 30, piso 7 no script; a limpeza só
  roda após upload com sucesso, então falha prolongada preserva a última cópia
  boa. Retenção do Storage preserva sempre as últimas `STORAGE_RETENTION_KEEP`
  cópias boas verificadas no conteúdo remoto (acima), o que também verifica
  o upload recém-feito. Não há camadas semanal/mensal; a retenção do banco
  não tem verificação de conteúdo equivalente.
- Build da imagem (`infra/backup/Dockerfile`, root `infra/backup` no Railway):
  base pinada por digest e **pacotes apk diretos** pinados na versão exata
  (Alpine 3.25 estável: quando uma versão sair do índice o build falha
  alto e exige bump consciente no Dockerfile + gate verde — nunca drift
  silencioso dos diretos; o digest também congela a base até bump
  manual). **Não é reprodutibilidade integral:** as dependências
  transitivas dos cinco pacotes ainda resolvem do índice vivo do Alpine
  a cada build. Estado da prova: o CI verde do head `26fbbedd`
  (2027-01-02) provou o gate **anterior** (build sem pins, sintaxe e
  versões na imagem); pins e suítes-na-imagem só provam no CI do
  próximo head após push autorizado. O gate
  `backend/tests/backupStorageGate.test.js` executa `docker build`,
  confere as versões dentro da imagem contra os pins e roda as três suítes
  funcionais (fixture/stubs) **dentro da imagem**, com o Node e o `/bin/sh`
  dela — não só `node --check`. Em CI,
  Docker indisponível é **falha**, nunca skip; fora do CI, sem Docker o
  teste pula declarando que o build não foi provado naquele ambiente. No ambiente local de 2027-01-01 o
  runtime de container estava bloqueado (`setns: operation not permitted`
  no runc; apt sem rede), então o `docker build` em si **não** foi executado
  ali; em compensação cada instrução do Dockerfile foi executada no rootfs
  exato de `postgres:17-alpine` (Alpine 3.25.1): `apk add` dos pacotes
  oficiais assinados (age 1.4.0, rclone 1.76.0, curl, ca-certificates,
  nodejs 26.15.1), COPY/chmod e as três suítes verdes dentro desse rootfs.
  Atenção: no Alpine atual `nodejs` puxa `oils-for-unix-binsh` e `/bin/sh`
  é OSH (não BusyBox ash) — as suítes foram provadas sob ele; e o `timeout`
  do BusyBox sai 143 no limite (normalizado p/ 124 no wrapper).
- Custo Railway: execucao curta diaria, dentro do uso incluido do Hobby na
  pratica; acompanhar na fatura.
- Ao assinar Supabase pago, manter este backup externo como segunda copia.

## Observabilidade, timeout e retry

Correcao do crash silencioso de 2026-12-12 03:19 -03 (pg_dump morreu sem
mensagem nos logs): o `backup.sh` agora loga cada etapa com timestamp UTC,
duracao e codigo de saida, captura o stderr de cada comando e o imprime
redigido (segredos conhecidos viram `***`) em caso de falha. Saida nao-zero
sempre vem com `ERRO etapa=<etapa> codigo=<n>`; codigos uteis: `124`=timeout,
`137`=SIGKILL/OOM, `143`=SIGTERM, `4`=parcial (banco + Storage enviados,
retenção do Storage falhou/pendente de inspeção — duplicidade, par não
verificado preservado, listagem divergente ou falha de exclusão; alerta
`STORAGE PARCIAL` distinto, backup enviado não invalidado).

`pg_dump` e upload tem timeout e retry com backoff (idempotentes). Ajustaveis
por variavel, com padroes seguros: `PG_DUMP_TIMEOUT_SECONDS` (900),
`PG_DUMP_ATTEMPTS` (3), `UPLOAD_TIMEOUT_SECONDS` (600), `UPLOAD_ATTEMPTS` (3),
`BACKUP_RETRY_DELAY_SECONDS` (20), `PGCONNECT_TIMEOUT` (30).

Testes com stubs/fixture (sem banco/Drive/rede): `sh infra/backup/test-backup.sh`,
`sh infra/backup/test-restore.sh` e `node infra/backup/test-storage-backup.mjs`
(casos sintéticos do script v2: logs sem nome/caminho, reconciliação, pisos, restore privado/idempotente). CI: gate em
`backend/tests/backupStorageGate.test.js` dentro do Backend CI (nenhum
workflow próprio cobre `infra/backup/**` e a integração GitHub atual não tem
permissão p/ criar workflow novo — 403 confirmado em 2026-12-31; o Backend CI
inclui `infra/backup/**` nos `paths` de PR e push, então alteração só de
backup dispara o gate; teste estático no próprio gate trava regressão disso). O `backup.sh` valida o formato do
`AGE_RECIPIENT` (62 caracteres, logado por ser chave pública) e o TOC do dump
(`pg_restore --list`) antes de criptografar.
