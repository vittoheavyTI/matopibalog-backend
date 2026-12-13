# Fechamento das frentes atuais — 2026-12-12

> **Errata 2026-12-13 (Frente D):** os gates abaixo foram destravados depois
> deste fechamento — migration 093 aplicada (Gestor/Comercial nas 43
> empresas), backup no Drive com upload+checksum confirmados e layout do
> Dashboard no backend resolvido (pessoal + modelo da empresa, PR #567).
> Estado vigente e fila ordenada: `docs/PLANEJAMENTO_COMPLETO.md`. Este
> documento fica como registro histórico do fechamento.

Auditoria de encerramento pedida por Jordão ("fechar aberto"). Estado por item:

## Fechado em produção
- Interface personalizável (temas, cores por área/sidebar, Glass opcional,
  submenus recolhíveis, alto-relevo, hover, arredondamento, fonte/cor de
  títulos) e configurações independentes por aparelho com herança.
- Aparência do login repaginada, prévia fiel por aparelho/setor, logomarca
  no card inteiro, sem título/subtítulo redundante, splash nas cores do tema.
- Dashboard editável fácil (biblioteca por tipo com prévias, arrastar,
  redimensionar, seletor de cor padrão + borda) com contador relógio
  (ponteiro contando a métrica), velocímetro com escala/zonas e relógios de
  hora apenas opcionais. Editor otimizado (prévias/widgets memoizados).
- Card "Operação / Empresa" do topo removido quando não há escolha real
  (sem grupo e com no máximo uma unidade); continua aparecendo quando há
  grupo corporativo ou mais de uma unidade para selecionar.
- Perfil Gestor da Empresa no código (todas as permissões da empresa, menos
  super-admin) — ver `PERFIL_GESTOR_EMPRESA.md`.

## Gate pendente (ação única, preparada)
- **Migration 093** (`backend/migrations/093_perfil_gestor_empresa.sql`):
  idempotente, não toca `is_super_admin`, só insere o que falta. Aplicar no
  SQL Editor do Supabase de produção (projeto do Matopiba) colando o arquivo
  inteiro e executando; depois conferir:
  `select stable_key, count(*) from permission_templates where stable_key='gestor' group by 1;`
  e que cada template tem as permissões do tenant. Até aplicar, empresas
  existentes podem não exibir o perfil Gestor (provisionamento de empresa
  nova já chama a RPC de forma tolerante).

## Depende de Jordão (segredos/decisão) — não inventar
- **Backup Drive**: falta gravar no Railway `RCLONE_CONFIG_GDRIVE_CLIENT_ID`,
  `RCLONE_CONFIG_GDRIVE_CLIENT_SECRET` e o token rclone gerado com esse
  client na conta de backups; depois rodar, confirmar `.dump.age` + `.sha256`
  no Drive, cron 03:17 -03, guardar a chave privada age fora do workspace e
  testar restauração. Sem isso o backup NÃO está ativo.
- **Layout do Dashboard no backend**: decisão pendente de Jordão (pessoal +
  modelo da empresa / só pessoal / só navegador). Não implementar sem a
  escolha; hoje salva neste navegador por usuário+empresa.
- **Veredito visual logado** de Jordão sobre o conjunto (Glass aceitável,
  segundo ele em 2026-12-12) e validação em aparelho físico do app.

## Próxima macrofrente (ordem combinada)
Páginas por perfil (`MACROFRENTE_PAGINAS_POR_PERFIL.md`): habilitar perfis →
Comercial/Mesa de Frete + Rota Inteligente na criação do frete → portal do
Embarcador no novo padrão → Estrutura Operacional → transbordo para
parceiros → fiscal → auditoria final páginas × perfis.
