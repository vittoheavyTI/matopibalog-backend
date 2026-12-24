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

1. Deploy da fase 1 e conferência em produção: criar lançamento com foto,
   listar no painel, baixar comprovante (signed URL), abrir lançamento antigo
   com URL pública legada (deve vir assinado).
2. Aplicar a migration 151 (gate de Jordão), rodar
   `migrar_avatars_legado.mjs` em dry-run, conferir contagens, rodar
   com `--apply` e validar avatar no painel/app (novo e legado).
3. Janela combinada: `UPDATE storage.buckets SET public = false WHERE id = 'comprovantes';`
   (ou painel do Supabase → Storage → comprovantes → Make private).
4. Conferir: URL pública antiga de comprovante responde 400/403; API segue
   entregando signed URL; upload novo funciona (service_role ignora RLS).
5. Rollback imediato se algo quebrar: `public = true` de volta — nenhum dado
   muda de lugar, a fase 1 funciona nos dois estados.

### Riscos residuais

- Signed URL de 1h em tela aberta por mais tempo: recarregar a lista renova.
- `foto_url` com path puro em relatórios/PDF gerados fora da API: quem lê o
  banco direto precisa assinar (hoje nenhum fluxo conhecido faz isso).
