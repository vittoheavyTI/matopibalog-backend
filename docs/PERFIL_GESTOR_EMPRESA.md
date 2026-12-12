# Perfil Gestor da Empresa — matriz de permissões

Decisão de Jordão (2026-12-11): a conta de gestor **não** é igual à de
super-administrador. O gestor tem **todas as permissões da empresa**, menos a
parte de super-admin.

## O que separa os dois

Super-administrador não é uma permissão do catálogo: é a flag de plataforma
`is_super_admin`, fora dos templates de permissão. Nenhum template a concede.
Por isso o perfil **Gestor da Empresa** (`stable_key = 'gestor'`) recebe todas
as chaves do tenant — o mesmo conjunto do Administrador — e mesmo assim não
alcança nada da plataforma.

| Capacidade | Gestor da Empresa | Super-admin |
| --- | --- | --- |
| Operação da empresa (fretes, frota, motoristas, documentos, lançamentos, campanhas, rede de parceiros) | Sim | Sim |
| Financeiro operacional e relatórios financeiros da empresa | Sim | Sim |
| Faturas SaaS da própria empresa (`finance.saas.view`) | Sim | Sim |
| Usuários e perfis/permissões da empresa (`users.manage`, `permissions.manage`) | Sim | Sim |
| Configurações da empresa, estrutura operacional, ERP e SSO (conforme plano) | Sim | Sim |
| Editar o painel (Dashboard) da empresa | Sim | Sim |
| Excluir/cancelar registros da frota (`fleet.delete`, permissão elevada) | Sim | Sim |
| Responder oferta como motorista (`campaign.dispatch_respond`) | **Não** — é ação do motorista | Não (idem) |
| Outras empresas / visão global da plataforma | **Não** | Sim |
| Áreas de plataforma (Sistema, Aparência global do login, billing/planos da plataforma) | **Não** | Sim |
| Conceder `is_super_admin` a alguém | **Não** | Somente pela plataforma |
| Atribuir perfil com mais acesso que o próprio | **Não** (contenção) | Break-glass, com empresa-alvo explícita |

## Regras que continuam valendo

- **Contenção de atribuição**: só quem já tem o conjunto completo
  (Administrador, Gestor ou super-admin) consegue atribuir o perfil Gestor.
  Um gerente com `users.manage` não se promove a gestor.
- **Entitlements do plano** continuam filtrando capacidades não contratadas
  (frota, campanhas, estrutura, ERP, SSO, rede de parceiros).
- **Último administrador**: a guarda de governança (usuário ativo com
  `users.manage` + `permissions.manage`) também é satisfeita pelo Gestor.
- O template é **editável pela empresa** depois de provisionado; a migration
  093 só insere o que falta e não sobrescreve edições.

## Implementação

- Catálogo: `backend/services/permissions/permissionRegistry.js`
  (`TEMPLATE_KEYS.GESTOR`, baseline = todas as chaves do tenant).
- Provisionamento: migration `093_perfil_gestor_empresa.sql` cria a RPC
  `ensure_gestor_template_for_empresa` e faz backfill das empresas
  existentes; `permissionProvisioning.js` chama a RPC ao provisionar empresa
  nova (tolerante enquanto a migration não é aplicada em produção).
- Gate do Dashboard editável: super-admin ou `company.settings.manage`
  (Administrador/Gestor), não mais `fleet.manage` sozinho.

## Estado em 2026-12-12

Código em produção; migration 093 aguardando aplicação pelo gate
(SQL Editor do Supabase) — passo exato em `FECHAMENTO_FRENTES_2026-12-12.md`.
