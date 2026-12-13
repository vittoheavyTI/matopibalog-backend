# Aquisição — matriz de fechamento (2026-12-13)

Frente de aquisição fechada em PRs pequenos e seguros, sem tocar preços,
Asaas produção nem WhatsApp. Cada item abaixo tem código + teste + CI verde
antes do merge. Validação visual em produção (tela real logada) continua
sendo o aceite final do dono — CI verde não substitui essa conferência.

## Itens entregues

| # | Item | PR | Evidência |
|---|---|---|---|
| 1 | P0 rollback autônomo órfão: falha após criar a empresa (Auth/usuarios/motoristas/exceção) desfaz a empresa recém-criada; fluxo convite nunca apaga empresa pré-existente | #593 | `authRegisterRollbackConvite.test.js` (409 e-mail, falha usuarios, CPF duplicado, sucesso sem delete) |
| 2 | Convite de empresa suspensa/cancelada bloqueado (antes só expirado/bloqueado); trial/ativo inalterados | #593 | idem (5 status bloqueados + trial aceita) |
| 3 | Super-admin cria conta v2: `commercial_flow_version='v2'`, trial não corre antes de existir admin (confirma e-mail + login + aceita termos) | #597 | `documentoChecksum.test.js` (insert v2, datas null) |
| 4 | Documento checksum no backend: dígito verificador CPF/CNPJ central em `criarEmpresaCompleta`, CPF do motorista e troca de documento do super-admin | #597 | `utils/documento.js` + testes unitários/rota |
| 5 | Esqueceu-senha genérico: sempre 200 com a mesma mensagem, detalhe só no log; e-mail normalizado (trim/caixa) no schema, envio e rate limit | #599 | `esqueceuSenhaGenerico.test.js` |
| 6 | Rate limit de e-mail público (esqueceu-senha + reenvio): 5/15min por IP+e-mail normalizado | #599 | idem (variantes de caixa dividem o balde) |
| 7 | Tipo do register validado: `proprietario`/`admin` eram aceitos e ignorados; schema só aceita `motorista`/ausência | #599 | idem (schema) |
| 8 | Gates de escrita `verificarPlano`: Estrutura Operacional, rede de parceiros, permissões (templates/overrides), PUT fiscal e POST /ai/chat | #601 | `gatesVerificarPlanoEscrita.test.js` |
| 9 | Cards: capacidade inclusa anunciada (fallback limite), preço do motorista extra visível, implantação `null` nunca vira "grátis" (vitrine + resumo do cadastro) | #604 | `planosCatalogo.test.ts` (vitest) |

## Gates — o que ficou sem `verificarPlano` e por quê

`verificarPlano` bloqueia escrita de conta suspensa/expirada/pré-ativação v2
e libera GET e super-admin. Rotas de escrita restantes sem o gate, por
desenho:

- **Super-admin** (`painel-admin`, `integracoes`, `admin/termos`,
  `admin/contrato-modelos`, `observabilidade`): o gate já libera super-admin;
  montar seria ruído.
- **Aquisição/ativação** (`contratacao`, `termos`, `auth`, `planos/validar-promocao`):
  precisam funcionar justamente para ativar/regularizar a conta; têm gates
  próprios do domínio comercial.
- **Regularização** (`pagamentos`): conta suspensa precisa pagar para voltar.
- **Read-only via POST** (fiscal simular/destaque, `routeIntelligence/estimate`,
  `impressoras/testar` desativada 410): cálculo/consulta, sem escrita.
- **Nível usuário** (`notificacoes` marcar lida, `push` tokens): suspender a
  empresa não pode impedir o usuário de limpar notificação/desregistrar push.
- **Portal do embarcador** (`shipperPortal`): autoridade é o token do portal,
  não a sessão da empresa; `verificarPlano` não se aplica a esse tenant.

## Asaas real — auditoria de evidências (sem cobrança/estorno novo)

Evidência existente no repositório, auditada em leitura:

- `docs/billing/asaas-production-first-payment-postmortem.md`: primeiro ciclo
  real validado ponta a ponta — customer real, 1 cobrança avulsa PIX de
  R$ 5,00 paga (`RECEIVED`), webhook `PAYMENT_RECEIVED` processado de forma
  idempotente (`attempts=1`), fatura local reconciliada para `pago` por
  `asaas_id`, `billing_outbox=0`, e **desarme final**
  (`ASAAS_PRODUCTION_PILOT_FULLY_DISARMED`, gate `PRODUCTION_DISABLED`,
  `ASAAS_API_KEY` removida, deployment de cutover `2ff32276` SUCCESS).
- O próprio postmortem delimita o que **não** foi validado: aquisição
  comercial completa, cobrança recorrente/`subscription`, runner/outbox em
  produção, conversão automática trial→pago e multiempresa real.
- `docs/BILLING_PRODUCTION_AUTHORITY_MAP.md` e `docs/RUNBOOK_GOLIVE_ASAAS.md`:
  motor production único é outbox/orquestrador/provider com gate cumulativo
  fail-closed; caminhos legados bloqueados em production; ativação real só no
  `FINAL_ASAAS_PRODUCTION_ACTIVATION_GATE` com autorização explícita.
- Conclusão: "Asaas real funcionando" está provado para o ciclo avulso
  controlado; recorrência/conversão automática seguem dependendo do gate
  final autorizado. Nenhuma cobrança, estorno ou escrita nova foi feita nesta
  auditoria.

## Princípios registrados (referência externa não confiável)

Material externo de templates (aitmpl) foi tratado apenas como referência
não confiável: **nenhum script foi executado, baixado ou instalado** a partir
dele. Os princípios úteis — já aplicados nesta frente por decisão própria —
ficam registrados:

1. PRs pequenos, um risco por PR, CI verde antes do merge.
2. Toda criação em etapas tem compensação/rollback explícito (nada órfão).
3. Gate comercial fail-closed na escrita; leitura e regularização liberadas.
4. Resposta pública de autenticação sempre genérica (sem enumeração).
5. Normalizar identificador (e-mail/documento/código) antes de validar,
   limitar e comparar.
6. Validar checksum na fronteira (backend), não só comprimento/formato.
7. Anunciar só preço definido: `null` é "não definido", nunca zero/grátis.
8. Trial começa no evento de ativação (termos aceitos), não na criação.
9. Matriz de fechamento com evidência por item; aceite final é a tela real.

## Fechamento da fila aprovada (2026-12-13, tarde)

| PR | Item | Merge |
|---|---|---|
| #608 | Escopo de unidade em lançamentos/dashboard + redação financeira em fretes (+ signed URL nos controllers) | `e5b177a` |
| #609 | Notificações por permissão efetiva | mergeado |
| #610 | Whitelist PII motoristas/usuários + erros/logs sem PII | `08c84e7` |
| #611 | Resolver confere empresa, default-deny sem template, portal relê revogação | `659e2f0` |
| #612 | Código de convite só com manage, push sem reassociação, magic bytes | mergeado |
| #613 | Comprovantes signed URL fase 1 + doc do gate de privatização | `626c352` |

Convite de empresa arquivada bloqueado neste fechamento. Gates que seguem
para decisão do dono: preços/diferenciais Growth/Scale, implantação,
multiusuário por tier, religar Asaas/recorrência, provedor WhatsApp/SMS
pago, template de confirmação pt-BR, onboarding visual, restore do backup
e flip de privatização do bucket `comprovantes`.
