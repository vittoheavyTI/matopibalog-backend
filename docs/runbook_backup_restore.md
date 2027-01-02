# Runbook de Backup e Restore — Matopiba Log

> **Revisão:** 2026-12-31
> **Versão:** 1.3
> **Status:** existe uma evidência **histórica** de restore do banco, executada em
> 2026-06-29 numa instância PostgreSQL 18 temporária. O restore do estado atual,
> Supabase Auth, Storage e configurações **não está certificado**. Backup do banco
> é descrito como automatizado localmente; Storage e env vars seguem manuais.

---

## 1. Objetivo

Este runbook documenta os procedimentos manuais de backup e restauração do Matopiba Log
para garantir continuidade operacional antes e durante o primeiro cliente real.

**Foco em procedimentos manuais.** Desde 2026-06-29 já existe **automação local** do backup
do **banco** (tarefa agendada do Windows + `pg_dump`) — ver seção 10. As demais automações
(backup do Storage, cron/GitHub Action, export de env vars) seguem para fase posterior. Os
passos manuais abaixo continuam válidos como referência de restore e para os itens ainda
não automatizados.

> ⚠️ **Cache não substitui backup.** O cache (CDN/HTTP, cache offline do app,
> respostas em memória) apenas **acelera leitura** — ele NÃO é cópia de segurança
> e some/expira sem aviso. A **fonte de verdade** é sempre o **banco (Supabase)**
> e o **Storage (buckets)**. Um restore completo precisa recuperar **banco +
> arquivos do Storage + variáveis de ambiente** — nenhum cache reconstrói esses dados.

---

## 2. O que precisa ser protegido

### 2.1 Banco de dados (crítico)

| Item | Localização | Risco se perdido |
|------|-------------|------------------|
| Tabelas de negócio | Supabase (PostgreSQL) | Perda total de fretes, despesas, abastecimentos, vales, motoristas, empresas |
| Usuários e autenticação | Supabase (Auth + public.usuarios) | Perda de acesso de todos os usuários |
| Faturas e cobranças | Supabase (public.faturas) | Perda de controle de billing |
| Configurações | Supabase (public.configuracoes + empresas.config_empresa) | Perda de personalização e integrações |
| Termos LGPD | Supabase (public.termos, public.termos_aceites) | Perda de aceites legais |

### 2.2 Storage (crítico)

| Bucket | Conteúdo | Risco se perdido |
|--------|----------|------------------|
| `comprovantes` (público legado) | Fotos de despesas e abastecimentos; fotos de perfil ficam no prefixo `avatars/` deste mesmo bucket | Evidências financeiras e referências públicas ficam quebradas. |
| `fretes-documentos` (privado) | Documentos fiscais e documentos da frota | Documentos operacionais ficam indisponíveis. |
| `fretes-evidencias` (privado) | Evidências de ePOD e ocorrências | Comprovação de entrega e evidências operacionais ficam indisponíveis. |
| `fretes-odometro` (privado) | Fotos inicial/final do odômetro | Evidência de KM e ativação/finalização ficam incompletas. |
| `contratos-comerciais` | Contratos comerciais/assinaturas | Contratos e assinaturas ficam indisponíveis. |
| `support-tickets` (privado) | Anexos de tickets de suporte | Anexos de suporte ficam indisponíveis. |

O inventário acima foi confirmado no código em 2026-12-17 (seis buckets;
`contratos-comerciais` e `support-tickets` entraram depois da revisão de
2026-10-16). `avatars` é um **prefixo** dentro de `comprovantes`, não um bucket
separado no contrato atual. Confirmar a lista viva no Dashboard antes de coletar.

### 2.3 Configuração (crítico)

| Item | Local | Risco se perdido |
|------|-------|------------------|
| SUPABASE_URL | Railway env vars | Backend não conecta ao banco |
| SUPABASE_SERVICE_KEY | Railway env vars | Backend sem acesso ao banco |
| JWT_SECRET | Railway env vars | Tokens existentes invalidados |
| ASAAS_API_KEY | Config global (banco) + Railway fallback | Cobranças param de funcionar |
| ASAAS_WEBHOOK_TOKEN | Railway env vars | Webhook rejeitado |
| FRONTEND_URL | Railway env vars | CORS quebra |

### 2.4 Migrations (importante)

> ⚠️ **Os SQLs versionados ajudam, mas NÃO são a fonte da verdade.** O estado real
> do schema vive **no banco de produção (Supabase)**, não nos arquivos do repositório.

Os SQLs versionados estão **distribuídos em mais de uma pasta**, e **não** formam uma
sequência contínua:

| Local | Conteúdo |
|-------|----------|
| `database/migrations/` | Migrations antigas (ex.: criação de tabelas, RLS inicial, colunas adicionais, configurações). |
| `backend/migrations/` | Migrations mais recentes (ex.: notificações, termos/LGPD, RLS de tabelas críticas, `client_request_id`). |
| `backend/sql/` | SQLs auxiliares (ex.: setup inicial, seed de planos, faturas). Não são "migrations" numeradas. |

**Lacunas históricas na numeração:** a sequência **não é contínua** — há números
ausentes (por exemplo 005, 006 e 010 não existem como arquivo). Isso é esperado:
algumas mudanças foram aplicadas direto no banco sem versionar. **Não tente "preencher"
as lacunas inventando migrations** — elas não existem e o banco real pode já refletir
essas mudanças.

| Item | Situação |
|------|----------|
| Aplicação | Há histórico rastreado no Supabase e SQLs versionados, mas a restauração deve comparar os dois antes de qualquer reaplicação. |
| Sincronização repo × produção | Não presumir. Em leitura de 2026-10-16, as migrations 085, 086 e 087 estavam registradas; isto não substitui um inventário completo no momento do restore. |

**No restore, NÃO confie na lista de arquivos.** Depois de restaurar o dump, valide o
schema **contra o banco real** rodando as queries/checks do próprio runbook
(seções 5.4 e 6.2), confirmando pelo menos:

- **Colunas críticas** (ex.: `despesas.client_request_id`, `faturas.created_at`)
- **Índices** (ex.: índice parcial "1 termo ativo por tipo")
- **RLS habilitado** nas tabelas críticas (`pg_tables.rowsecurity`)
- **Policies** corretas (`pg_policies` — ex.: `faturas_superadmin_all`, `faturas_empresa_select`)
- **Funções auxiliares** de RLS (`pg_proc` — ex.: `rls_is_super_admin`)
- **`client_request_id`** presente nas tabelas de lançamentos (migration 018)
- **Faturas** com RLS aplicado (migration 017)
- **Termos/LGPD** (`termos`, `termos_aceites`) presentes (migration 014)

Se um desses checks falhar, a migration correspondente pode não estar no dump — aplique-a
manualmente a partir do arquivo versionado, confirmando antes se o objeto já não existe.

### 2.5 Deploy (importante)

| Item | Localização |
|------|-------------|
| Backend | Railway — deploy automático via push na main |
| Frontend | GitHub Pages — deploy via GitHub Actions |
| Domínio | matopibalog.com.br — DNS na Hostinger |

---

## 3. O que NÃO deve ser commitado

**Nenhum destes valores pode aparecer em commits, docs versionados ou logs:**

| O quê | Onde vaza com mais frequência |
|------|-------------------------------|
| SUPABASE_SERVICE_KEY | Código, scripts de diagnóstico, `.env` comitado |
| JWT_SECRET | Exemplos, `AGENTS.md`, `docs/` |
| ASAAS_API_KEY / ASAAS_WEBHOOK_TOKEN | Exemplos de requisição, logs |
| Token Netlify/GitHub | Scripts de deploy, CI logs |
| Dumps reais do banco | Backup em local público |
| Senha admin temporária | Scripts de setup |

**Regra:** qualquer arquivo comitado que contenha `supabaseKey`, `supabase_service_key`,
`jwt_secret` ou similar deve usar `SEU_SUPABASE_KEY_AQUI` ou `{{placeholder}}`.

---

## 4. Backup manual

### 4.1 Banco de dados

**Opção A — Supabase Dashboard:**

1. Acessar o Supabase Dashboard → Projeto → Database → Database Functions → "Database Dump"
2. Selecionar formato `SQL` (não `Directory`)
3. Marcar "Include data" (não apenas schema)
4. Salvar arquivo em local seguro (ex.: storage externo, não no mesmo provedor)

**Opção B — pg_dump via CLI:**

> Requer `pg_dump` instalado localmente.

```bash
pg_dump \
  --host=<SUPABASE_DB_HOST> \
  --port=5432 \
  --username=postgres \
  --dbname=postgres \
  --format=plain \
  --no-owner \
  --no-acl \
  --file=backup_$(date +%Y-%m-%d).sql
```

- `--no-owner` / `--no-acl` evita erros de permissão no restore (usuários diferentes).
- Proteger o arquivo gerado: contém dados reais.

**Opção C — Supabase CLI (recomendado para automação futura):**

```bash
supabase db dump --linked > backup_$(date +%Y-%m-%d).sql
```

**Opção D — automação local (em uso desde 2026-06-29):**

Script PowerShell (`backup_matopiba.ps1`, fora do repo) + tarefa agendada do Windows que rodam
`pg_dump` periodicamente. Detalhes na seção 10.

> **Como foi feito o backup validado de 2026-06-29:** conexão pelo **Session pooler** do Supabase
> (porta 5432), com `pg_dump` **18.4** contra o servidor **PostgreSQL 17.6**. Importante: o
> `pg_dump` precisa ser **igual ou mais novo** que a versão do servidor (17.x) — usar um `pg_dump`
> mais antigo (ex.: 16) falha com *server version mismatch*. Foram gerados três artefatos:
> `*_schema_*.sql` (estrutura), `*_data_*.sql` (dados) e `*_full_*.dump` (formato **custom**,
> usado no restore). A senha do banco fica em `pgpass.conf` (fora do repo), **nunca** no script.

### 4.2 Storage

> 📋 **Rotina manual recorrente (checklist) + verificação mensal:** ver
> [backup_storage_env_vars.md](backup_storage_env_vars.md). Os comandos detalhados ficam abaixo.

Exportar separadamente os seis buckets do inventário: `comprovantes`,
`fretes-documentos`, `fretes-evidencias`, `fretes-odometro`,
`contratos-comerciais` e `support-tickets`. Preservar o caminho
completo de cada objeto, MIME, tamanho e um checksum/manifesto fora do repositório.

Use o Dashboard ou uma ferramenta cuja sintaxe tenha sido confirmada com
`supabase storage --help` na versão instalada. Não usar `upsert` durante a coleta.
O prefixo `avatars/` é incluído no backup de `comprovantes`.

### 4.3 Variáveis de ambiente

> 📋 **Rotina manual recorrente (checklist):** ver
> [backup_storage_env_vars.md](backup_storage_env_vars.md) (seção 4).

Lista **(sem valores)** das variáveis que devem estar configuradas:

| Variável | Obrigatória | Origem |
|----------|-------------|--------|
| `SUPABASE_URL` | Sim | Supabase Dashboard → Settings → API |
| `SUPABASE_SERVICE_KEY` | Sim | Supabase Dashboard → Settings → API (service_key, **não** anon_key) |
| `JWT_SECRET` | Sim | Gerado localmente, configurado no Railway |
| `FRONTEND_URL` | Sim | URL de produção do frontend |
| `ASAAS_WEBHOOK_TOKEN` | Condicional | Configurado manualmente |
| `NODE_ENV` | Sim | `production` em prod |

**Exportar do Railway:**

```bash
# Railway Dashboard → Project → Variables → Export
```

Manter o arquivo exportado em cofre de senhas (Bitwarden, 1Password, etc.),
**nunca** no repositório.

---

## 5. Restore manual

### Visão geral

```
1. Incidente → banco perdido ou corrompido
2. Criar novo projeto Supabase (mesma região, plano equivalente)
3. Restaurar dump SQL
4. Restaurar Storage
5. Atualizar env vars no Railway
6. Testar backend
7. Testar painel web
8. Testar app Android
```

### Passo a passo

#### 5.1 Criar novo projeto Supabase

1. Acessar [supabase.com](https://supabase.com) → New project
2. Selecionar a **mesma região** do projeto original (evitar latência extra)
3. Escolher plano equivalente ao original (confirmar no contrato)
4. Anotar a nova `SUPABASE_URL` e `SUPABASE_SERVICE_KEY`

#### 5.2 Restaurar banco

```bash
psql \
  --host=<NOVO_SUPABASE_DB_HOST> \
  --port=5432 \
  --username=postgres \
  --dbname=postgres \
  --file=backup_<DATA>.sql
```

Para o dump **custom** (`*_full_*.dump`), restaurar com `pg_restore` em vez de `psql`:

```bash
pg_restore \
  --host=<NOVO_SUPABASE_DB_HOST> --port=5432 --username=postgres \
  --dbname=postgres --no-owner --no-privileges \
  backup_<DATA>.dump
```

Erros comuns:
- `role "postgres" does not exist` → usar `--no-owner` no dump
- `permission denied` → criar o schema antes se o dump não incluir

> ⚠️ **Gotcha confirmado no teste de 2026-06-29 (Postgres comum, fora do Supabase):**
> algumas tabelas usam `DEFAULT extensions.uuid_generate_v4()`. Se o schema `extensions` e a
> extensão não existirem **antes** do restore, tabelas como `empresas` e `planos` **não são
> criadas** (e seus dados ficam de fora, silenciosamente). Num Postgres comum, rodar antes:
>
> ```sql
> CREATE SCHEMA IF NOT EXISTS extensions;
> CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions;
> CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
> ```
>
> Num **novo projeto Supabase**, esse schema já existe — o ajuste é necessário sobretudo ao
> restaurar fora do Supabase (teste local). Erros residuais sobre o schema `auth` ou o papel
> `authenticated` são **esperados** num Postgres comum (objetos internos do Supabase) e não
> afetam a integridade dos dados de aplicação.

#### 5.3 Restaurar Storage

Restaurar cada bucket com o **mesmo nome, privacidade e caminho de objeto**. Antes
de enviar arquivos, recriar/verificar buckets, limites e policies em ambiente
isolado. Confirmar a sintaxe da CLI instalada com `supabase storage --help` ou
usar o Dashboard.

**Verificar:** referências públicas de `comprovantes`; signed URLs dos três
buckets privados; MIME, tamanho e checksum de uma amostra sintética; negação de
acesso anônimo aos buckets privados. Um arquivo presente com ACL errada não conta
como restore válido.

#### 5.4 Aplicar migrations pendentes

Não reaplicar uma lista fixa de migrations. Comparar o histórico do ambiente de
origem, o histórico restaurado e os arquivos versionados. Em 2026-10-16 foi
confirmado por leitura que 085, 086 e 087 estavam registradas em produção; essa
fotografia envelhece e deve ser coletada novamente no incidente.

Para verificar se uma migration já foi aplicada:

```sql
-- Exemplo: ver se helpers da 015 existem
SELECT * FROM pg_proc WHERE proname = 'rls_is_super_admin';
-- Exemplo: ver se coluna da 018 existe
SELECT column_name FROM information_schema.columns
WHERE table_name='despesas' AND column_name='client_request_id';
```

#### 5.5 Configurar env vars no Railway

1. Railway Dashboard → Project → Variables
2. Substituir:
   - `SUPABASE_URL` → URL do novo projeto
   - `SUPABASE_SERVICE_KEY` → service key do novo projeto
   - Demais variáveis mantêm os mesmos valores
3. Redeploy automático (ou manual em Deployments → Redeploy)

#### 5.6 Testar backend

Após o deploy do Railway:

```bash
curl https://matopibalog-backend-production.up.railway.app/health
# Esperado: {"status":"UP","timestamp":"..."}
```

#### 5.7 Testar painel web

1. Acessar https://matopibalog.com.br
2. Fazer login com admin conhecido
3. Verificar: Dashboard → fretes carregam? Despesas aparecem?
4. Verificar: Gerenciamento → fretes ativos
5. Verificar: Relatórios → PDF gera?

#### 5.8 Testar app Android

1. Abrir app → login
2. Verificar: fretes carregam na Home
3. Verificar: despesas/abastecimentos carregam
4. Verificar: comprovantes aparecem (imagens do Storage)

---

## 6. Checklist pós-restore

### 6.1 Infraestrutura

| Item | Como verificar |
|------|----------------|
| Backend rodando | `curl /health → 200` |
| Frontend servindo | HTTP status 200 no domínio |
| CORS funcionando | Login pelo painel |
| Env vars corretas | Railway Dashboard → Variables |

### 6.2 Banco

| Item | Como verificar |
|------|----------------|
| Dados restaurados | `SELECT count(*) FROM fretes;` |
| RLS ativo nas tabelas críticas | `SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public'` |
| Helpers RLS existem | `SELECT * FROM pg_proc WHERE proname LIKE 'rls_%'` |
| Policies corretas | `SELECT policyname, tablename FROM pg_policies WHERE schemaname='public'` |
| Faturas com RLS | Confirmar `faturas_superadmin_all` + `faturas_empresa_select` existem |
| `client_request_id` presente | `SELECT column_name FROM information_schema.columns WHERE table_name='despesas' AND column_name='client_request_id'` |
| Migrations críticas rastreadas | Comparar o histórico restaurado com o inventário coletado na origem; conferir pelo menos 085, 086 e 087 no snapshot de 2026-10-16 |

### 6.3 Storage

| Item | Como verificar |
|------|----------------|
| Seis buckets existem | `comprovantes`, `fretes-documentos`, `fretes-evidencias`, `fretes-odometro`, `contratos-comerciais`, `support-tickets` no Dashboard/API administrativa |
| Evidência pública acessível | URL de fixture sintética em `comprovantes` → 200 |
| Buckets privados protegidos | acesso anônimo negado; signed URL autenticada e curta funciona |
| Integridade dos objetos | manifesto de paths, tamanhos e checksums confere com a origem sintética |

### 6.4 Funcional

| Item | Como verificar |
|------|----------------|
| Login admin | Autenticar no painel |
| Fretes listados | GET /fretes retorna dados |
| Despesas com comprovante | GET /despesas → foto_url não nula |
| Abastecimentos listados | GET /abastecimentos retorna dados |
| Vales listados | GET /vales retorna dados |
| Criação de despesa | POST /despesas → 201 |
| Idempotência ativa | POST /despesas repetido com mesmo `client_request_id` → não duplica |
| Relatório PDF | Gerar PDF no painel |
| Webhook Asaas | POST /pagamentos/webhook/asaas → 401 sem token (esperado; rota confirmada em backend/routes/pagamentos.js) |

---

## 7. Frequência recomendada

| Tipo | Frequência | Retenção |
|------|-----------|----------|
| Backup completo do banco | Diário | 30 dias |
| Backup do Storage | Semanal | 90 dias |
| Exportação de env vars | A cada alteração | Sempre a última versão |
| Teste de restore | Mensal | — |

**Nota:** hoje só o banco é diário/automatizado (Drive, §10.2); Storage segue
manual semanal e sem cópia evidenciada em 2026-12-17 — não presumir cobertura.

---

## 8. Plano de teste de restore

Para validar que o backup funciona **antes** de precisar dele:

1. Criar projeto Supabase **separado** (gratuito ou PRO por 1 mês)
2. Restaurar o dump SQL mais recente
3. Restaurar o Storage mais recente
4. Rodar o checklist pós-restore (seção 6)
5. Se tudo passar, descartar o projeto separado

**Não usar dados reais de clientes no teste.**
Usar apenas as contas de teste (Alfa, Bravo, autônomos).

### 8.1 Teste de restore realizado — 2026-06-29 (banco)

Primeira validação real do restore do **banco**, feita numa instância **PostgreSQL 18
temporária e descartável** (criada com `initdb`/`pg_ctl`, sem tocar em produção e sem custo).

**Integridade do dump custom** (`pg_restore --list`):

| Campo | Valor |
|-------|-------|
| Formato | CUSTOM |
| Compressão | gzip |
| TOC Entries | 513 |
| Versão do servidor de origem | 17.6 |
| Versão do `pg_dump` | 18.4 |

**Resultado:** **17 tabelas** de `public` recuperadas com dados íntegros (ex.: `despesas` 77,
`fretes` 37, `abastecimentos` 37, `vales` 18, `empresas` 13, `usuarios` 13, `motoristas` 5).

**Ressalvas técnicas confirmadas:**
- Foi necessário criar o schema `extensions` + `uuid-ossp`/`pgcrypto` **antes** do restore
  (ver seção 5.2), senão `empresas` e `planos` não restauravam.
- Erros residuais sobre `auth`/`authenticated` (objetos internos do Supabase) são esperados
  num Postgres comum e não comprometem os dados de aplicação.

**Ainda não exercitado neste teste:** estado atual do banco, Storage
(`comprovantes`, `fretes-documentos`, `fretes-evidencias`, `fretes-odometro`),
policies/ACLs atuais e restauração de `auth.users` — ver riscos na seção 9.

---

## 9. Riscos conhecidos

| Risco | Mitigação |
|-------|-----------|
| Dump SQL não inclui usuários do Auth (auth.users) | O dump padrão do Supabase NÃO inclui a tabela `auth.users`. Se for necessário recriar identidades, exportar `auth.users` separadamente. Isto significa que senhas não são restauradas — todos os usuários precisarão resetar senha via "Esqueceu senha". |
| Buckets podem voltar com privacidade/policies diferentes | Validar anon-deny e signed URLs nos buckets privados; validar acesso público somente no legado `comprovantes`. |
| Service role key do novo projeto é diferente | Atualizar no Railway. |
| Domínios/CORS podem precisar de reconfiguração | Verificar configuração de autenticação no novo projeto Supabase. |
| Migrations podem ter sido aplicadas parcialmente | Sempre verificar colunas/funções/policies antes de reaplicar. |

---

## 10. Automação de backup

### 10.1 Já implementado — backup local do banco (2026-06-29)

- **Script:** `backup_matopiba.ps1` (PowerShell, mantido **fora do repositório**).
- **O que faz:** roda `pg_dump` (formato custom) com nome por timestamp, grava log e aplica
  **retenção de 30 dias** (remove backups antigos automaticamente).
- **Credencial:** lida de `pgpass.conf` (perfil do usuário, fora do repo) — **sem senha no script**.
- **Agendamento:** tarefa do Windows `Backup MatopibaLog`, diária às 02:00, com
  `StartWhenAvailable` (recupera a execução se a máquina estava desligada no horário).
- **Cobertura:** apenas o **banco**. Storage e env vars do Railway continuam manuais.
- **Operação:** após rotação da senha do Supabase, atualizar o `pgpass.conf` e a automação volta
  a funcionar; o backend (`/health`) respondeu `status: UP` após a troca da senha. Nenhuma
  connection string com senha fica exposta nas env vars do Railway.

### 10.2 Implementado — backup do banco para o Drive (Railway cron + age)

- **Serviço:** `infra/backup/` (Dockerfile `postgres:17-alpine` + `age` + `rclone`),
  cron diário no Railway (expressão no dashboard; evidência no Drive: início
  ~06:19 UTC = 03:19 -03, duração ~1min45 até o upload completo).
- **Fluxo:** `pg_dump` custom → validação do TOC (`pg_restore --list`) → criptografia
  `age` (só a chave **pública** no Railway) → upload `.dump.age` + `.sha256` →
  retenção (padrão 30 dias, piso 7; limpeza só após sucesso) → alerta opcional.
- **Evidência 2026-12-17:** 6 pares completos (12–17/12), tamanhos 1,9→3,4 MB;
  checksum SHA-256 do par mais recente conferido após download. **Restore da
  cópia real ainda não exercitado**: exige a chave privada age, guardada fora do
  Railway/repo com o Jordão. Drill sintético descartável (sem dado real) passou
  em 2026-12-17: dump→age→sha256→decrypt→restore→integridade em ~2 s, incluindo
  o erro esperado `schema "extensions" already exists` sem perda de tabelas.
- **Não cobre:** Storage enquanto desligado (ver 10.3), `auth.users`/senhas, env vars.

### 10.3 Backup do Storage — preparado, DESLIGADO (2026-12-31)

- Mesmo serviço cron (`infra/backup`): `storage-backup.mjs` (v2, manifesto
  SHA-256, buckets vivos da API, travas de project ref/confirmação, `--verify`
  com detecção de extras/duplicados/adulteração, reconciliação final do
  inventário) + tar + `age` com o mesmo destinatário + checksum + rclone p/
  subpasta própria, retenção escopada ao prefixo do Storage preservando as
  últimas N cópias boas (`STORAGE_RETENTION_KEEP`, padrão 7) **verificadas
  no conteúdo remoto**: `.sha256` remoto lido e validado + `.tar.age`
  remoto baixado e hasheado localmente (`rclone hashsum sha256 --download`;
  metadado do Drive e sucesso do upload não provam conteúdo). Par
  divergente/com erro de verificação não conta, é preservado, e sem N
  verificadas nada é apagado (fail-closed). Todo candidato à exclusão
  também é verificado antes de apagar: vencido corrompido/ilegível além
  das N verificadas é preservado p/ inspeção (nunca apagado sem
  verificação). Nome duplicado no Drive interrompe a retenção sem
  apagar nada (identificação por nome seria ambígua) e a listagem é
  refeita idêntica antes de excluir; falha de listagem/exclusão é
  logada e preserva o par.
- **Desligado por padrão** (`STORAGE_BACKUP_ENABLED` ausente/`false`): merge/
  deploy não coleta nada. **Backup real do Storage ainda não executado**;
  habilitar (variáveis por referência no Railway: `SUPABASE_URL`,
  `SUPABASE_SERVICE_KEY`) e a primeira coleta são gate de Jordão. Antes de
  habilitar: conferir o build Docker da imagem no CI (gate em
  `backend/tests/backupStorageGate.test.js` — em CI, Docker
  indisponível é falha, nunca skip). **Estado da prova:** o head
  `26fbbedd` (CI verde em 2027-01-02) provou a versão **anterior** do
  gate — build da imagem sem pins e verificações de sintaxe/versões
  dentro dela. Os pins (base por digest + pacotes apk diretos em versão
  exata; dependências transitivas ainda resolvem do índice vivo, sem
  reprodutibilidade integral) e as suítes funcionais rodando dentro da
  imagem **ainda não foram provados**: só o CI do próximo head, após
  push autorizado, prova isso. Não atualizar esta afirmação antes
  desse CI. Conferido isso, e
  rodar dry-run conferindo contagens e campos `sem_etag`/`sem_updated_at`
  (metadado ausente aborta a coleta na reconciliação, fail-closed).
- Coleta vazia nunca é enviada nem aciona retenção, mesmo com a dupla
  autorização de vazio do script. Piso absoluto
  (`MATOPIBA_BACKUP_MIN_OBJECTS`/`_MIN_BYTES`) e queda brusca vs manifesto
  anterior (`MATOPIBA_BACKUP_PREVIOUS_MANIFEST`, padrão de queda máxima 50%)
  são opcionais; sem eles, parcial/queda não é detectável — limite explícito.
  A Storage API não oferece snapshot transacional: a reconciliação detecta
  mudança entre listagem inicial e final, não garante atomicidade.
- Logs nunca contêm nome de bucket/caminho/objeto (só contagens e IDs
  técnicos com sal por execução); nomes reais vivem só no manifesto dentro
  do arquivo criptografado com `age`.
- Falha do Storage não invalida o backup do banco já enviado; saída final
  não-zero e alerta próprio. Evidência até aqui: testes sintéticos isolados
  (fixture/stubs), sem rede. Não declarar backup do Storage fechado antes da
  primeira coleta real verificada e do restore descartável.

**Restore do Storage — automatizado × manual:**

| Etapa | Automatizado (`storage-backup.mjs --restore`) | Manual (operador) |
|---|---|---|
| Verificar backup local | `--verify`: manifesto, hashes, extras, duplicados, totais | Descriptografar `.tar.age` fora do serviço, com a chave privada |
| Projeto-alvo | Recusa produção (qualquer bucket), exige ref descartável + confirmação exata | Criar projeto Supabase descartável separado |
| Bucket-alvo | Exige bucket **privado já existente**; recusa público/inexistente/nome da origem | Criar bucket privado descartável |
| Objetos | Sobe bytes sob prefixo do bucket de origem, re-baixa e confere SHA-256; idempotente (íntegro mantido, divergente aborta sem sobrescrever) | — |
| Buckets originais | Não recria | Recriar com nome, privacidade, limites e MIME do manifesto |
| Policies/RLS do Storage | Não reaplica | Reaplicar das migrations e validar anon-deny/signed URLs |
| Metadados | Registra MIME/cache/etag/datas no manifesto; restore usa o MIME | Conferir cache-control, `created_at`/`updated_at` (não restauráveis via API) e referências no banco |
| Auth/usuários/env vars | Não cobre | Restore do banco + Auth + env vars (seções 5 e 9) |

`restore-test.sh` é compatível com o backup v2 (`STORAGE_BACKUP_DIR` com
`manifest.json`+`manifest.sha256`, conferido via `--verify`) e com o
manifesto legado formato `sha256sum` (`STORAGE_MANIFEST`); o manifesto v2
não deve ser passado como `STORAGE_MANIFEST` (formatos incompatíveis entre
si, ambos aceitos pelo script de teste).

### 10.4 O que ainda fica para automação futura

| Item | Prioridade |
|------|-----------|
| Habilitar + primeira coleta real do backup de **Storage** (gate) | Alta |
| Restore mensal da cópia real do Drive (com a chave privada, ambiente descartável) | Alta |
| GitHub Action mensal de restore test | Média |
| Migration runner automatizado | Média |
| Export automático de env vars | Baixa |
| Monitoramento com alerta de falha de backup | Baixa |
| Backup para storage externo (S3/Backblaze/GCS) | Baixa |

---

## Apêndices

### A. Comandos úteis

```bash
# Verificar RLS ativo
psql -h <host> -U postgres -d postgres -c "
SELECT tablename, rowsecurity FROM pg_tables
WHERE schemaname = 'public' AND rowsecurity = true;
"

# Verificar políticas
psql -h <host> -U postgres -d postgres -c "
SELECT tablename, policyname FROM pg_policies
WHERE schemaname = 'public' ORDER BY tablename;
"

# Contagem rápida de linhas (aproximada)
psql -h <host> -U postgres -d postgres -c "
SELECT relname AS tabela, n_live_tup AS linhas
FROM pg_stat_user_tables
ORDER BY n_live_tup DESC;
"

# Listar buckets Storage
supabase storage list
```

### B. Contatos de emergência

| Serviço | Contato |
|----------|---------|
| Supabase Support | https://supabase.com/support |
| Railway Support | https://railway.app/support |
| GitHub Support | https://support.github.com |
