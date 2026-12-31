# Backup de Storage e Variáveis de Ambiente — Matopiba Log

> Rotina **manual recorrente** para os itens que **não** entram no backup automático do banco.
> **Atualização 2026-12-31:** o backup automatizado do Storage foi **preparado e
> está desligado por padrão** (`STORAGE_BACKUP_ENABLED` no serviço cron
> `infra/backup`); o **backup real ainda não foi executado** — habilitar e a
> primeira coleta são gate de Jordão. Até lá, esta rotina manual continua valendo.
> Comandos detalhados e procedimento completo: ver [runbook_backup_restore.md](runbook_backup_restore.md)
> (seções 4.2, 4.3 e 5.3). Log dos backups (só metadados): ver [registro_backups.md](registro_backups.md).

---

## 1. Por que este documento existe

O backup automático diário cobre **apenas o banco** (Supabase PostgreSQL — ver runbook §10.1).
Dois itens críticos ficam **de fora** e dependem de rotina manual:

- **Arquivos do Storage** (seis buckets no código em 2026-12-17: `comprovantes`,
  `fretes-documentos`, `fretes-evidencias`, `fretes-odometro`,
  `contratos-comerciais` e `support-tickets`; em 2026-12-27 a migration 151
  criou o bucket `avatars` separado, e fotos legadas seguem no prefixo
  `avatars/` dentro de `comprovantes` — a coleta automatizada lista os buckets
  vivos da API, nunca uma lista fixa).
- **Variáveis de ambiente** do Railway (configuração de produção).

> ⚠️ **O dump do banco NÃO inclui os arquivos do Storage.** O banco guarda apenas as
> **referências/caminhos** (ex.: a coluna `foto_url`), não os bytes das imagens. Se os buckets
> forem perdidos, restaurar o banco **não** traz as fotos de volta — os links apontarão para
> arquivos inexistentes. Por isso o Storage precisa de backup próprio.

---

## 2. Regras de segurança (valem para todo este fluxo)

- ❌ **Nunca versionar:** arquivos do Storage, export de variáveis, `.env`, `pgpass.conf`, dumps, zips.
- ❌ **Nunca colocar no Git:** valores reais de variáveis, service role key, JWT secret, tokens,
  senhas ou connection strings.
- ✅ No repositório, registrar **apenas metadados** (nome, data, tamanho, quantidade) em
  [registro_backups.md](registro_backups.md).
- ✅ Conteúdo real vai para **cofre seguro** (Bitwarden/1Password) ou pasta local **fora do repo**.

---

## 3. Rotina manual — Storage

Frequência recomendada: **semanal** (retenção ~90 dias) — ver runbook §7.

- [ ] Conferir quais buckets existem hoje (`supabase storage list` — runbook, apêndice A).
- [ ] Baixar **todos os buckets vivos** (confirmar a lista real no Dashboard/API
      antes da coleta — o código pode ganhar bucket novo; inclui `avatars`)
      para pastas datadas fora do repo.
- [ ] Confirmar que o prefixo legado **`comprovantes/avatars/`** foi incluído.
- [ ] Conferir que a pasta baixada **não está vazia** (quantidade de arquivos > 0, tamanho coerente).
- [ ] Registrar em [registro_backups.md](registro_backups.md) **apenas**: data, bucket, quantidade
      de arquivos e tamanho aproximado — **nunca** nomes de cliente ou conteúdo dos arquivos.
- [ ] Confirmar que nada do Storage entrou no Git (`git status` limpo).

---

## 4. Rotina manual — Variáveis de ambiente (Railway)

Frequência recomendada: **a cada alteração** (manter sempre a última versão) — ver runbook §7.

- [ ] Exportar as variáveis pelo Railway Dashboard → Project → Variables → Export (runbook §4.3).
- [ ] Salvar o export em **cofre seguro** (Bitwarden/1Password), **nunca** no repositório.
- [ ] Conferir que a lista de variáveis obrigatórias está completa (runbook §4.3 / §2.3).
- [ ] Registrar em [registro_backups.md](registro_backups.md) **apenas metadados**: data,
      "env vars Railway exportadas", quantidade de variáveis e referência genérica ao cofre.
      **Sem valores.**
- [ ] Confirmar que nenhum valor real foi colado em arquivo versionado.

> 🔑 **Rotação de senha do banco:** ao trocar a senha do Supabase, atualizar o `pgpass.conf`
> (fora do repo) para a automação do banco voltar a autenticar — ver runbook §10.1. A senha
> **não** deve aparecer em nenhuma variável versionada nem no repositório.

---

## 5. Verificação mensal (rotina recorrente)

Uma vez por mês, confirmar que todas as frentes estão protegidas:

- [ ] **Banco:** existe par `.dump.age` + `.sha256` recente no Drive (cron diário
      ~03:19 -03, runbook §10.2) e o checksum do mais recente confere.
- [ ] **Storage:** existe backup recente de todos os buckets vivos, com manifesto
      de paths, tamanhos e checksums (automatizado só após habilitar; até
      2026-12-31 preparado/desligado, backup real não executado).
- [ ] **Env vars:** o cofre tem a versão **atual** das variáveis do Railway.
- [ ] **Teste de restore:** restore foi exercitado **periodicamente** (banco já validado em
      2026-06-29 — runbook §8.1). Repetir de tempos em tempos, incluindo Storage quando possível,
      em projeto separado / instância descartável e **só com contas de teste** (Alfa, Bravo, autônomos).
- [ ] **Higiene:** repositório sem segredos/dumps (`git status` limpo).

---

## 6. Riscos específicos

| Risco | Impacto | Mitigação |
|-------|---------|-----------|
| Dump do banco não inclui Storage | Restaurar o banco não traz as fotos; `foto_url` aponta para arquivos inexistentes | Backup próprio dos buckets (seção 3) |
| Env vars vivem fora do repo | Se o cofre/Railway se perder sem cópia, o backend não sobe (faltam `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`/`JWT_SECRET`) | Exportar a cada alteração para o cofre (seção 4) |
| Rotação de senha do banco | Automação do backup deixa de autenticar | Atualizar `pgpass.conf` após a troca (runbook §10.1) |
| Coleta com lista fixa de buckets | Bucket novo (ex.: `avatars`, migration 151) fica fora do backup real | Listar buckets vivos da API e incluir o prefixo legado `comprovantes/avatars/` |
| Buckets privados restaurados como públicos | Exposição de documentos/evidências | Validar anon-deny e signed URLs após restore |

---

Relacionados: [runbook_backup_restore.md](runbook_backup_restore.md) · [registro_backups.md](registro_backups.md)
