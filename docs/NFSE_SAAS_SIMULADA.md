# NFS-e do SaaS Matopiba — fundação simulada (homologação)

> **HOMOLOGAÇÃO — nenhum documento fiscal é emitido.** Sem migration, sem
> rota, sem rede, sem certificado, sem provedor contratado. Produção é
> bloqueada no código desta fundação, mesmo com flag de emissão real ligada.

## Por que existe

Inventário PR-E/F (2026-12-17): a NFS-e do SaaS (E1 — Matopiba prestadora,
sobre a assinatura do cliente) estava em 0% de implementação, só desenho V9
(D-036..D-041, FISC-001..020, NFSE-0..5). A NFS-e que já aparece na tela é a
do frete do cliente (E2, empresa cliente prestadora, PRs #750/#755/#758) —
domínio, prestador, tomador, trigger e documento diferentes. Esta fundação
implementa NFSE-1..3 em modo simulado, sem tocar E2 e sem acoplar a receita
SaaS na fila fiscal do frete.

## O que foi implementado (domínio puro)

`backend/services/fiscalSaas/nfseSaasSimulada.js` — sem banco, sem rede:

| Peça (FISC) | Implementação simulada |
|---|---|
| Entidade jurídica + perfil fiscal versionado (001/002/020) | `normalizarPerfilFiscal`: entidade, CNPJ com dígito, município IBGE, regime, código/descrição de serviço, alíquota ISS, política de trigger e versão. Nada hard-coded: campo ausente vira pendência nomeada. |
| Política de trigger (003) | `pagamento_confirmado` (só fatura paga), `vencimento` ou `competencia` — a escolha continua decisão do dono/contador; sem escolha, pendência `politica_trigger`. |
| Elegibilidade billing → nota (016) | `avaliarElegibilidade`: origem só `assinatura_saas` (frete é rejeitado), fatura/empresa/competência, valor positivo em centavos, tomadora com CPF/CNPJ válido. |
| Snapshot fiscal imutável | `montarSolicitacao`: prestadora, perfil+versão, tomadora e receita congelados (`Object.freeze` profundo), segredos descartados, hash canônico SHA-256. ISS é só estimativa rotulada "sem valor fiscal". |
| Outbox + idempotência (007) | `criarOutboxMemoria`: dedupe por `nfse-saas:{entidade}:{fatura}:{competencia}`, lease e backoff. Em memória de propósito — persistência é migration futura atrás de gate. |
| DPS builder (006) | `montarDpsSimulada`: rascunho conferível, `assinada:false`, `transmitida:false`. Não é o leiaute oficial validado. |
| Provider abstraction + simulador (004/005) | Só `simulador_matopiba_saas` em `homologacao`: número/protocolo `SIM` determinísticos do hash, série `SIM`, chave/XML/DANFSe sempre `null`. Provedor real retorna `bloqueado`. |
| Estados | `rascunho → na_fila → enviando_simulacao → autorizado_simulado` (+ `aguardando_dados`, `rejeitado_simulado`, cancelamento/substituição simulados, `bloqueado`, erros). Nunca existe status "autorizado" puro. |
| Reconciliação (008) | `reconciliar`: nota ausente/duplicada e divergência de valor/competência/tomadora viram pendência nomeada, sem ajuste silencioso. |
| Cancelamento/substituição (012) | Simulados, exigem motivo, preservam histórico; substituição vincula `substitui_chave` e ganha chave própria no outbox. |

## Gates — explicitamente fechados

- `gateSimulacao` bloqueia qualquer ambiente ≠ `homologacao` e qualquer
  provedor ≠ simulador, **mesmo com** `FISCAL_EMISSAO_REAL_ENABLED=true` ou
  `NFSE_SAAS_EMISSAO_REAL_ENABLED=true` (testado). Destravar exige código
  novo, não configuração.
- Emissão real continua atrás de `FISCAL_LEGAL_ENTITY_GATE` (CNAE/regime +
  alinhamento contábil) e `COMMERCIAL_PAID_GO_LIVE_GATE` (V9, NFSE-4/5).
- Decisões pendentes do dono + contador antes de qualquer passo real:
  entidade emissora/CNAE/regime, política de trigger, código de serviço
  municipal/nacional, provedor (emissor contratado × NFS-e Nacional direto ×
  nota via Asaas — não avaliado), certificado (DEFERRED) e custo/infra.

## Esquema futuro (desenho — NÃO aplicar)

Nenhuma DDL acompanha esta fundação. Quando os gates abrirem, o desenho
previsto (migration aditiva própria, com backup e livro-razão) é:
`fiscal_legal_entities`, `fiscal_profiles` (versionado), `saas_fiscal_outbox`
(idempotência única por entidade+fatura+competência, lease/backoff),
`saas_nfse_documentos` (snapshot imutável + hash, estados acima) e eventos
append-only, com RLS fechada e RPCs `service_role`, no padrão da migration
124 (E2) sem compartilhar tabelas com ela.

## Testes

`backend/tests/nfseSaasSimulada.test.js` — 10 testes (`node --test`):
perfil/pendências, elegibilidade (paga × aberta × frete × tomadora inválida),
snapshot imutável/idempotente/sem segredos, gate fixo com env ligada,
simulador determinístico sem chave/XML/DANFSe, estados, outbox
dedupe/lease/backoff, reconciliação, cancelamento/substituição e ausência de
rede/banco/DDL no fonte.
