# Bucket `comprovantes` público → privado (Frente B, 2026-12-13)

## Auditoria

O bucket `comprovantes` (Supabase Storage) é público e guarda duas coisas
muito diferentes:

1. **Comprovantes de lançamento** (despesa/abastecimento/vale):
   `<motorista_id>/<tipo>/<timestamp>-<arquivo>`. A URL pública era gravada em
   `foto_url` e devolvida pela API. Quem tem a URL lê o comprovante sem
   autenticação — documento financeiro de cliente exposto por link.
2. **Avatar** (`avatars/<uid>/profile_<timestamp>.<ext>`), gravado em
   `usuarios.foto_url` e consumido direto por painel/app em várias telas.

Buckets novos (documentos de frete, ePOD, odômetro) já nasceram privados com
signed URL; só este legado ficou público.

## Fase 1 — feita em código (sem quebrar URL existente)

- Upload de lançamento grava só o **path** em `foto_url` (nunca URL pública).
- Leitura (lista/detalhe/criação/idempotente/edição) devolve **signed URL**
  (TTL 1h, `createSignedUrls` em lote) — inclusive para URL pública legada já
  gravada: o path é extraído dela e assinado (`services/comprovanteAssinado.js`).
- URL externa (outro host) passa intacta. Falha ao assinar devolve como está.
- Painel/app não mudam: continuam recebendo uma URL utilizável em `foto_url`.

## Fase 2 — avatar em bucket próprio (preparada, NÃO aplicada)

PR de preparação (2026-12-24, sem aplicar produção): migration
`151_bucket_avatars_publico.sql` cria bucket público `avatars`
(10 MiB, JPEG/PNG/WebP — mesmos limites do middleware de upload, sem
policy de escrita p/ anon/authenticated; backend grava via
service_role), `uploadFotoPerfil` passa a gravar em
`avatars/<uid>/profile_<ts>.<ext>` (extensão pelo MIME validado) e
`backend/scripts/migrar_avatars_legado.mjs` copia o legado
`comprovantes/avatars/*` e regrava `usuarios.foto_url` (dry-run por
padrão; `--apply` só na janela aprovada; não apaga o legado). Se o
código subir antes da 151, o upload cai no caminho legado com log de
alerta — foto nunca quebra. Painel/app não mudam (URL pública estável).

## Gate — tornar o bucket privado (NÃO executado; decisão do dono)

Não executei o flip porque, hoje, ele quebraria:

- **Avatar**: `usuarios.foto_url` pública é lida direto por painel/app
  (cache de imagem inclusive). Privatizar sem migrar avatar para bucket
  público próprio (ou assinar em todos os consumidores) apaga foto de perfil
  de todo mundo.
- **Links públicos já compartilhados** de comprovante (WhatsApp/e-mail/PDF
  antigo) param de abrir. Pela API, nada quebra (signed URL); fora dela, sim.

### Passos seguros, nesta ordem

1. Inventário somente leitura, backup Storage conferido e varredura de
   outras tabelas/campos por URLs legadas. Conferir também a fase 1 em
   produção: lançamento com foto, signed URL e lançamento antigo assinado.
2. Merge/deploy do código da PR #912 (gate futuro) **antes** da migration
   151. Sem o bucket, o fallback evidenciado mantém o upload legado sem
   quebrar a foto. Confirmar propagação, health e que nenhuma instância
   antiga continua escrevendo avatar em `comprovantes/avatars/`.
3. Aplicar a migration 151 (gate de Jordão) e validar bucket/configuração.
   A partir daí, o código novo grava avatar em `avatars/`; aguardar drenar
   uploads em andamento e qualquer instância antiga antes de migrar.
4. Rodar `migrar_avatars_legado.mjs` em dry-run; só com
   `seguro_para_execucao`, rodar `--apply` em gate próprio. Depois, dry-run
   de reconciliação com 0 cópias/0 atualizações pendentes e validar avatar
   legado e novo no painel/app.
5. Definir `AVATAR_BUCKET_MIGRADO=true`, reiniciar/reimplantar o backend e
   validar novo upload. Isso desliga o fallback **antes** do flip.
6. Janela separada: `UPDATE storage.buckets SET public = false WHERE id = 'comprovantes';`
   (ou painel do Supabase → Storage → comprovantes → Make private).
7. Conferir: URL pública antiga de comprovante responde 400/403; API segue
   entregando signed URL; avatar e upload novo funcionam.
8. Rollback imediato se algo quebrar: `public = true` de volta — nenhum dado
   muda de lugar, a fase 1 funciona nos dois estados.

Se a 151 for aplicada antes do deploy por contingência, o dry-run/`--apply`
precisa ser repetido depois que o código novo estiver propagado e as
instâncias antigas tiverem drenado; caso contrário, upload do código antigo
pode criar referência legada depois da migração.

### Riscos residuais

- Signed URL de 1h em tela aberta por mais tempo: recarregar a lista renova.
- `foto_url` com path puro em relatórios/PDF gerados fora da API: quem lê o
  banco direto precisa assinar (hoje nenhum fluxo conhecido faz isso).

## PR #912 endurecida — procedimento operacional (ainda NÃO executado)

Matriz resumida: paginação completa (raiz/pastas/referências) · validação
origem→cópia→destino por tamanho+SHA-256+MIME magic bytes antes de
`foto_url`, com o SHA-256 calculado dos bytes **transformados** (ver
EXIF abaixo) · destino idêntico pula, diferente é conflito sem sobrescrita
(`upsert:false`) · MIME nunca assumido · URL via parser (query/fragmento/
percent-encoding/host) · soltos/vazias/sem-referência/sem-objeto/inválidos
reportados sem PII · dry-run padrão sem escrita · `--apply` exige
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `MATOPIBA_SUPABASE_PROJECT_REF`
conferindo o host, bucket destino com a configuração exata da 151 e leitura
de referências · update condicional `id + foto_url antiga` afetando
exatamente 1 linha · retomada reconcilia destino idêntico e referências já
migradas, sem rollback destrutivo e sem apagar o legado.

Sequência: (1) inventário somente leitura, backup Storage conferido e
varredura de outras tabelas/campos; (2) merge/deploy do código (gate
futuro) antes da 151, usando o fallback evidenciado enquanto o bucket não
existe, e confirmação de propagação/sem instância antiga escrevendo legado;
(3) gate e aplicação da 151 — se `avatars` já existir divergente ou houver
policy permissiva de escrita (INSERT/UPDATE/DELETE/ALL) para
anon/authenticated/PUBLIC (incl. role custom herdada por eles; RLS desligado em `storage.objects` também aborta) cuja espinha AND não nomeie
outro bucket em igualdade exata `(bucket_id = '<outro-bucket>'::text)`
(conjunções adicionais como `auth.uid() IS NOT NULL` só estreitam e são
aceitas; OR/NOT/IN no topo abortam), a migration aborta para inventário
(buscar `bucket_id` no texto não prova restrição);
(4) aguardar drenar uploads/instâncias antigas, dry-run e relatório
`seguro_para_execucao` (qualquer bloqueio = parar); (5) gate `--apply`;
(6) dry-run de reconciliação (0 cópias/0 atualizações pendentes, exceções
zeradas ou decididas) e validar avatar legado e novo painel/app;
(7) `AVATAR_BUCKET_MIGRADO=true` + reinício/redeploy e novo upload validado;
(8) só então janela separada do flip de `comprovantes`, com verificação URL
antiga 400/403 + signed URL + avatar/upload e rollback `public=true`.
Falha parcial: preservar origem/destino, corrigir causa e reexecutar — a
idempotência retoma sem duplicar nem sobrescrever. Se a 151 anteceder o
deploy, repetir dry-run/`--apply` após propagação e drenagem.

Escopo/resíduos declarados: a reconciliação cobre objetos em
`comprovantes/avatars/` e referências em `usuarios.foto_url`; antes do flip
é obrigatório varrer outras tabelas/campos por URLs legadas. Avatares
antigos/órfãos seguem públicos até etapa de retenção própria — não
declarar revogação.

EXIF/metadados (Sharp, decisão de Jordão em 2026-12-27): upload novo e
cópia legada publicam só bytes sanitizados por
`backend/services/avatarImagem.js` (orientação EXIF aplicada aos pixels,
EXIF/GPS/XMP/IPTC/ICC removidos, recodificação no mesmo formato —
JPEG/WebP q90, PNG lossless, **resize p/ no máximo 1024 px no maior
lado, sem ampliação**; 1 decodificação por vez, fila de espera máx. 8
com timeout de 30 s — excedente falha fechado, 503 no upload); os
originais nunca são alterados. **O resize altera os bytes publicados e
o SHA-256 esperado: a decisão de Jordão sobre o tamanho (1024 px) tem
de anteceder a cópia legada** — mudar o tamanho depois de copiado
transforma destinos já copiados em conflito reportado (sem
sobrescrita), exigindo decisão manual. Na cópia,
o critério de destino-idêntico é o SHA-256 dos bytes transformados;
destino pré-existente divergente (inclusive cópia antiga byte a byte com
EXIF) é conflito reportado, sem sobrescrita. A versão do Sharp é fixada
exata no `package.json` porque trocar a versão muda os bytes esperados.
Resíduo: os originais em `comprovantes/avatars/*` seguem públicos com
EXIF até o flip para privado. Após 151, migração reconciliada
e validação painel/app — e **antes** do flip — definir
`AVATAR_BUCKET_MIGRADO=true` no backend para desligar o fallback legado;
upload só grava `foto_url` após HEAD público 200 na URL final.
