# Homologação DocuSeal self-hosted (isolada, sem custo) — 2026-12-17

## Veredito

**Gate parado por falta de Docker nesta VM — nada foi exposto, contratado ou
alterado no Matopiba.** `docker`, `podman`, `nerdctl` e `ruby` não existem
neste ambiente (Ubuntu 24.04 x86_64, 4 vCPU), e instalar Docker + baixar a
imagem (~248 MB comprimidos) foge do escopo "sem coleção enorme/gasto" sem
autorização. O pacote abaixo está pronto para subir em qualquer máquina com
Docker em minutos, só em localhost, com dados fictícios.

O que foi efetivamente testado aqui: receptor de webhook local (HMAC válido
→ 200, reentrega duplicada → ignorada, assinatura errada → 401) e sintaxe do
compose. Template/submissão/export/backup reais **não** foram exercitados —
dependem da instância no ar (runbook abaixo).

## Versão fixada (fontes oficiais, 2026-12-17)

- Release mais recente: **3.4.3** (2026-12-14, "bug fixes, performance,
  security hardening") — github.com/docusealco/docuseal/releases/tag/3.4.3
- Imagem: `docuseal/docuseal:3.4.3@sha256:c6c0c3de772b43d11399316b67cfe64c240ac4ca48a84f1e2caf50a833f1beb3`
  (Docker Hub, amd64 247.6 MB / arm64 244.5 MB comprimidos; `latest` = mesmo digest)
- Postgres do compose oficial é `postgres:18`; aqui fixado também por digest.
- **Nunca usar `latest` nem o compose upstream cru**: ele publica 3000, sobe
  Caddy em 80/443 e traz senha de exemplo. O `docker-compose.homologacao.yml`
  deste pacote prende a porta em `127.0.0.1`, não publica o Postgres, exige
  segredos via `.env` e limita CPU/RAM.

## Licença AGPL — o que importa para o Matopiba

- AGPLv3 + termos adicionais da Seção 7(b): **manter a atribuição original
  "DocuSeal" nas interfaces interativas** (arquivos em `evidencias/`).
  White-label/remover marca é recurso **Pro**, não um ajuste do OSS.
- Uso interno sem modificar o código: sem custo de licença, assinaturas
  ilimitadas no self-hosted gratuito ("Free Forever without any limitations",
  página on-premises oficial).
- Se um dia modificarem o DocuSeal e o oferecerem via rede a clientes do
  Matopiba, a AGPL exige disponibilizar o código modificado sob AGPL.
  Integração via API HTTP, com o DocuSeal como serviço separado e sem
  alteração, é o desenho de menor risco — mas **confirmar com jurídico**
  antes de vender isso como parte do produto. Isto não é parecer jurídico.
- Assinatura eletrônica do DocuSeal (PDF assinado PKCS#7 + audit log) **não é
  ICP-Brasil**. Para contratos que exijam certificado ICP-Brasil/qualificado,
  validar juridicamente o tipo de assinatura aceito (simples/avançada) por
  documento — decisão do dono/jurídico, não técnica.

## Recursos / dimensionamento (tabela oficial on-premises)

Calculado para 10.000 documentos assinados armazenados:

| Cenário (template reutilizado, 1 signatário) | vCPU | RAM | Disco |
|---|---|---|---|
| Doc médio 500 KB | 1 | 1 GB | 6 GB |
| Doc médio 5 MB | 1 | 2 GB | 60 GB |
| Doc médio 100 MB | 2 | 4 GB | 1.100 GB |

Template de uso único e/ou vários signatários multiplica o disco (até
4.500 GB no pior caso tabelado). Para o Matopiba (contrato padrão
reutilizado, PDF pequeno): **1 vCPU / 2 GB RAM / disco conforme retenção**
é o ponto de partida honesto. Banco: PostgreSQL é o recomendado oficial;
SQLite/MySQL têm compatibilidade parcial (SQLite só para <1.000 docs/ano).
Arquivos em disco local ou S3/GCS/Azure via variáveis oficiais.

## API: o que é grátis (OSS) × o que é Pro — ponto crítico

Conferido nas rotas do código 3.4.3 (`config/routes.rb`), não só no marketing:

**No OSS (grátis):**
- `GET/POST /api/submissions`, `GET/PUT/DELETE /api/submissions/{id}`,
  `GET /api/submissions/{id}/documents` (PDF final; URL expira ~40 min)
- `GET/PUT /api/submitters/{id}` (incl. pré-preencher valores e reenviar)
- `GET/PUT/DELETE /api/templates/{id}`, `POST /api/templates/{id}/clone`,
  `POST /api/templates/{id}/submissions`
- Autenticação por header `X-Auth-Token` (chave em Settings > API);
  `send_email:false` cria sem disparar e-mail; `external_id` por signatário
  serve de chave de correlação/idempotência do lado Matopiba.
- Webhooks e audit log (abaixo).

**Só Pro (não estão nas rotas OSS):**
- Criar template/submissão a partir de PDF/DOCX/HTML via API
  (`/templates/pdf|docx|html`, `/submissions/pdf|docx|html`, merge)
- White-label/logo, papéis de usuário, lembretes automáticos, SMS/2FA por
  telefone, campos condicionais/fórmulas, bulk send CSV/XLSX, SSO/SAML,
  formulário/builder embutidos (embedding).

**Consequência de desenho:** o caminho gratuito é *template fixo criado uma
vez na UI + submissões via API pré-preenchendo campos*. Gerar um PDF
dinâmico diferente por frete/contrato e mandar assinar via API é Pro — ou
exige redesenhar o documento como template com campos. Decidir isso antes
de prometer automação total.

## Webhook: assinatura e idempotência

- Eventos: `form.viewed|started|completed|declined`,
  `submission.created|completed|expired|archived`,
  `template.created|updated|archived`.
- Assinatura HMAC-SHA256: header `X-Docuseal-Signature: <timestamp>.<hex>`,
  hex sobre `<timestamp>.<raw_body>`, segredo `whsec_...` (Security > HMAC
  na página do webhook); rejeitar timestamp com >300 s de desvio; verificar
  sobre os **bytes crus**, nunca JSON re-serializado. Há ainda um header
  secreto configurável (Security > Secret) — usar os dois.
- Retries oficiais: falhas 4xx/5xx são reenviadas por até 48 h (6 dias para
  `form.completed`), com backoff exponencial. **Logo, o receptor do
  Matopiba tem que ser idempotente**: deduplicar por
  (evento + id do objeto + timestamp) e atualizar o estado por
  `external_id`, nunca por ordem de chegada. `scripts/webhook-receiver.py`
  implementa e foi testado localmente (200 / duplicado ignorado / 401).
- Em homologação local, a doc oficial aceita `localhost`, `127.0.0.1` e
  `host.docker.internal` como destino. Em produção, HTTPS obrigatório na
  prática (o código só bloqueia HTTP/localhost no modo multitenant/cloud —
  não confiar nisso no self-hosted).

## PDF assinado e audit trail

- Submission concluída gera PDF com assinatura digital automática
  (verificável na plataforma; certificado próprio pode ser configurado) e
  `audit_log_url` na API: eventos com timestamp, IP e user-agent de cada
  signatário. Baixar e arquivar **os dois** no Matopiba (as URLs expiram,
  padrão 40 min para `/file`), com hash SHA-256 registrado — o DocuSeal não
  deve ser o único arquivo probatório.
- Exportação: download de documentos/combined PDF e event log por submission
  na UI; exportação de submissões por template na UI; via API,
  `documents` + `audit_log_url`. Não foi encontrada nas fontes oficiais uma
  exportação/restauração de instância inteira em um clique — backup é
  responsabilidade nossa (abaixo).

## SMTP

Variáveis oficiais: `SMTP_ADDRESS`, `SMTP_PORT`, `SMTP_USERNAME`,
`SMTP_PASSWORD`, `SMTP_DOMAIN`, `SMTP_AUTHENTICATION` (`plain`|`login`),
`SMTP_FROM`, `SMTP_ENABLE_STARTTLS` (ligado por padrão), `SMTP_SSL_VERIFY`
(ligado por padrão — não desligar). Alternativa: Settings > Email na UI.
Produção exige domínio com SPF/DKIM/DMARC alinhados ao `SMTP_FROM`, senão
convite de assinatura cai em spam. Homologação: sem SMTP real — usar
`send_email:false` ou coletor local.

## Backup / restore (desenho, a testar na homologação)

Backup válido = **três peças juntas**: dump do Postgres + diretório de
arquivos (`./data`, inclui `docuseal.env`) + `.env`/`SECRET_KEY_BASE`
(cifra configurações e chave de assinatura; restore sem ele não lê o banco).
`scripts/backup.sh` gera os três com SHA256. Restore: subir stack vazia com
o mesmo `.env`, restaurar arquivos, `psql < dump`, conferir login, template,
submission concluída e download do PDF/audit log. **Backup sem restore
testado não conta** — é item obrigatório do runbook. Cópia fora da máquina,
cifrada, com retenção definida.

## Custos estimados (ordem de grandeza, conferir no gate)

| Item | Custo |
|---|---|
| DocuSeal OSS self-hosted | R$ 0 de licença |
| Infra homologação local | R$ 0 (máquina existente com Docker) |
| Infra produção (1 vCPU/2 GB + disco + backup) | VPS/serviço equivalente de pequeno porte; se for no Railway atual, estimar pelo consumo contínuo de ~1–2 GB RAM + volume e conferir a tabela vigente antes de aprovar |
| SMTP transacional | conforme provedor/volume; pode reusar o atual se houver |
| Pro on-premises (se precisar dos recursos Pro) | **US$ 240/usuário/ano + US$ 0,20/documento assinado via API ou embedding** (oficial) |
| Pro cloud (alternativa sem operar servidor) | US$ 20/usuário/mês (US$ 200/ano) + US$ 0,20/documento via API/embedding |

Nenhum gasto foi feito nem deve ser feito sem aprovação do dono.

## Runbook de homologação (máquina com Docker, ~30 min)

1. `cp .env.example .env && chmod 600 .env`; gerar `SECRET_KEY_BASE`
   (`openssl rand -hex 64`) e `POSTGRES_PASSWORD` (`openssl rand -hex 24`).
2. `mkdir -p data pg_data backups`
3. `docker compose -f docker-compose.homologacao.yml up -d`
   e `docker compose -f docker-compose.homologacao.yml logs -f app`
   até responder em `http://127.0.0.1:3000` (health: `/up`).
4. **Criar o admin imediatamente** (antes disso, quem alcança a página cria
   a conta — por isso só loopback). Ativar MFA no perfil.
5. Criar template de teste: PDF fictício de 1 página, campos Signature +
   Date + Text, papel "Signatario". Salvar.
6. Settings > API: copiar a chave. Rodar
   `DOCUSEAL_API_KEY=... TEMPLATE_ID=<id> ./scripts/teste-api.sh`
   (cria submission com `send_email:false`, e-mail fictício `.invalid`).
7. Subir `DOCUSEAL_WEBHOOK_SECRET=whsec_... python3 scripts/webhook-receiver.py`,
   cadastrar webhook para `http://host.docker.internal:8799/webhook`
   (eventos `form.*` e `submission.*`), copiar o segredo HMAC da UI.
8. Abrir o link de assinatura, assinar com dados fictícios; conferir
   webhook recebido uma vez, status `completed` na API, baixar PDF assinado
   e `audit_log_url`, verificar a assinatura do PDF na UI (verify).
9. `./scripts/backup.sh`; depois **restore completo em pasta limpa** e
   repetir a conferência do item 8. Registrar tempos e tamanhos.
10. Derrubar: `docker compose -f docker-compose.homologacao.yml down`
    (sem `-v` se quiser preservar; apagar `data/`, `pg_data/`, `.env` ao fim).

Critérios de aceite: itens 6–9 verdes, nenhum acesso fora de loopback,
nenhum e-mail real enviado, PDF + audit log arquivados com hash.

## Gate para produção (decisões do dono)

1. Onde roda (serviço novo no Railway × VPS) e custo mensal aprovado.
2. Domínio/HTTPS públicos para o signatário (obrigatório para uso real) +
   SMTP com SPF/DKIM/DMARC.
3. OSS basta (template fixo + API) ou precisa Pro (PDF dinâmico via API,
   lembretes, white-label)? Se Pro: aprovar US$ 240/usuário/ano + US$ 0,20/doc.
4. Validade jurídica do tipo de assinatura por documento (× ICP-Brasil).
5. Retenção/backup externo e quem opera atualizações (versão fixada,
   upgrade com backup prévio e teste de restore).

## Fontes oficiais consultadas (2026-12-17)

- github.com/docusealco/docuseal (README, LICENSE, LICENSE_ADDITIONAL_TERMS,
  docker-compose.yml, Dockerfile, config/routes.rb, lib/send_webhook_request.rb
  na tag 3.4.3 — cópias em `evidencias/`)
- docuseal.com/docs/api (+ create-a-submission), /resources/use-webhooks,
  /docs/configuring-docuseal-via-environment-variables,
  /docs/on-premises-server-requirements, /on-premises, /pricing
- Docker Hub: docuseal/docuseal tags/digests; library/postgres:18 digest
