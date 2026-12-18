# Fiscal e Integrações de API

## Decisão de arquitetura

Todas as APIs ficam em **Configurações > Integrações de API**, separadas por escopo:

- **Conta da empresa:** fiscal de transporte, NFS-e, ERP, Asaas da empresa, WhatsApp da empresa, mapas/rotas, e-mail, assinatura e rastreamento.
- **Plataforma Matopiba:** Asaas que cobra o SaaS, Supabase, ViaCEP, SMTP/Resend da plataforma, Firebase/push, IA/voz e integrações personalizadas globais. Somente super-admin.

Credencial da empresa nunca é misturada com credencial da plataforma. Segredos por empresa são criptografados em repouso, não voltam para a tela e campo secreto em branco preserva o valor atual. Salvar/testar gera auditoria sem valor de segredo.

## Documentos fiscais não são equivalentes

- **NF-e:** mercadoria/produto e operações estaduais; no transporte pode acompanhar a carga, mas não é o documento do serviço de transporte.
- **CT-e:** serviço de transporte de cargas, emitido pela transportadora quando aplicável.
- **MDF-e:** manifesto que vincula documentos e a viagem/veículo/condutor quando exigido.
- **NFS-e:** serviço tributado pelo ISSQN no âmbito municipal/nacional; não substitui CT-e/MDF-e.

A emissão real depende do enquadramento da empresa, UF/município, regime tributário, certificado/procuração, credenciamento, série/numeração, contingência, cancelamento, carta de correção/eventos, guarda de XML e validação do contador/responsável fiscal. Esta fundação **não emite documento real** e não recebe arquivo `.pfx` ou senha do certificado.

## Modos previstos

1. **ERP da empresa:** Matopiba envia/recebe dados e o ERP emite na conta/CNPJ dela.
2. **Emissor/API contratado:** provedor emite para a empresa, com contrato, custo e suporte definidos.
3. **Direto com órgãos:** integração própria com SEFAZ/ambiente nacional quando tecnicamente e juridicamente viável, com certificado/procuração sob custódia segura.
4. **Manual/contingência:** registro e anexação do documento emitido fora, sem fingir automação.

O funcionário/setor fiscal responsável é campo da configuração. Permissão de configurações da empresa ou gestão tributária gerencia a fundação; emissão/cancelamento futuros devem ter permissão própria e trilha completa.

## Projeto open source pesquisado

Repositório exato: `gabrielbuzziv/emissor-nfse-nacional` (grafia com dois “s” em “emissor”). Licença MIT, TypeScript, Cloudflare Worker + container para assinatura XMLDSig/mTLS, D1, certificado e-CNPJ A1, ambiente restrito/produção do Sistema Nacional NFS-e, idempotência, cancelamento/substituição e DANFSe.

Limites relevantes: foco em Simples Nacional ME/EPP/MEI, serviço no próprio município, sem retenção no caso principal; MEI não testado em produção pelo autor; fora do Simples não atendido; IBS/CBS ainda não destacados. Repositório jovem, criado em novembro de 2026, sem release publicada na pesquisa; manutenção futura não é garantida.

Uso possível: referência ou componente isolado **somente para NFS-e**, preservando copyright e licença MIT se código for copiado/adaptado. Não resolve NF-e/CT-e/MDF-e de transporte. Antes de produção: auditoria de segurança do certificado/token, teste em produção restrita, município/regime reais, reforma tributária e plano de atualização.

## Migration

`backend/migrations/123_integracoes_api_empresa.sql` cria configuração e auditoria por empresa com RLS sem policies públicas e RPC transacional restrita a `service_role`. Aplicar uma única vez com pré/pós-checagem e registrar no livro-razão. Sem ela, a API responde `503 migration_123_pendente`.

## Fundação implantada — fila, adaptadores e espelho (migration 124)

Fluxo: solicitação idempotente → conferência do responsável fiscal → fila → adaptador → retorno/webhook → espelho com eventos. O registro oficial permanece no ERP da empresa quando ela tem ERP; sem ERP, fica no emissor contratado ou, futuramente, na integração direta autorizada. O Matopiba guarda payload sanitizado, hash, pendências, status, número/série/chave/protocolo, URLs ou caminho de XML/PDF e trilha append-only de eventos.

Estados: `rascunho`, `aguardando_responsavel`, `na_fila`, `enviando`, `aguardando_retorno`, `autorizado`, `rejeitado`, `cancelamento_solicitado`, `cancelado`, `contingencia`, `erro_temporario`, `erro_definitivo` e `bloqueado`. Erro temporário agenda nova tentativa com backoff; timeout deve reconciliar/consultar antes de reenviar, nunca reemitir às cegas.

Adaptadores desta etapa:

- **REST genérico ERP/emissor:** POST HTTPS configurável em Integrações de API, `Idempotency-Key`, Bearer/chave/Basic, caminhos de emissão/cancelamento/consulta e webhook HMAC SHA-256 (`x-matopiba-signature`) com segredo da empresa.
- **Simulador Matopiba:** somente homologação, não chama ERP nem órgão; serve para validar fila, estados e tela.
- **Manual/contingência:** responsável registra retorno, número, chave, protocolo e XML/PDF emitidos fora.
- **Direto com órgãos:** bloqueado nesta etapa. Exige certificado A1/A3 ou procuração sob custódia segura, credenciamento por UF/município, assinatura XML, contingência e homologação com contador.

Gates de produção: `FISCAL_EMISSAO_REAL_ENABLED=true` na plataforma **e** `emissao_real_liberada=sim` na empresa após homologação. Sem os dois, documento de produção fica bloqueado. Nenhum certificado `.pfx` ou senha é recebido nesta fundação.

Pendências de dados são explícitas: o frete atual ainda não estrutura tomador, carga, UF origem/destino, itens NF-e e código de serviço NFS-e. Documento com pendência não enfileira. Permissões: leitura `finance.tax.view`; criar/enfileirar/processar/cancelar `finance.tax.manage` ou `company.settings.manage`; gestão tributária nas Integrações só alcança serviços fiscais.

Migration `124_fiscal_documentos_fila_eventos.sql`: aplicar uma única vez com pré/pós-checagem e registrar no livro-razão. Sem ela, rotas respondem `503 migration_124_pendente`.

## Possibilidades pesquisadas — ERP/TMS e emissores

- **Empresa já emite no ERP/TMS:** não emitir de novo. Sincronizar XML autorizado, eventos e PDF, começando por adaptador genérico XML/EDI/webhook e só depois APIs específicas. Senior, TOTVS Protheus/TSS e Sankhya têm APIs documentadas, mas emissão fiscal de transporte por API pública pronta não é o produto central deles; Benner, Praxio e ESL são TMS fortes, porém sem documentação pública de API localizada — adaptador tende a ser projeto comercial. Bsoft tem API fiscal programável, mas sem homologação pública localizada. TruckPad é CIOT/pagamento, não emissor fiscal.
- **Empresa sem ERP:** emissor fiscal via API atrás da porta fiscal do Matopiba. Focus NFe é a primeira candidata a prova de conceito por documentar NF-e, CT-e, MDF-e e NFS-e municipal/Nacional, sandbox, webhooks e cancelamento/encerramento. PlugNotas não emite CT-e na API, NFE.io não emite CT-e/MDF-e e eNotas não cobre transporte — não servem como emissor único. Nada foi contratado.
- **Direto com órgãos:** NF-e/CT-e/MDF-e exigem XML assinado, mTLS com certificado ICP-Brasil do emitente, credenciamento, contingência SVC/offline e polling disciplinado (consumo indevido 656 na distribuição). NFS-e Nacional usa DPS assinada e SEFIN/ADN; município pode ter caminho próprio. Procuração e-CAC não substitui e-CNPJ para assinar NF-e/CT-e/MDF-e. A1 viabiliza nuvem com custódia séria; A3 exige agente local de assinatura.
- **Regra de ouro:** um dono da emissão por empresa/filial/série. XML autorizado é o documento; PDF é derivado regenerável. Eventos — cancelamento, carta de correção, encerramento/inclusão no MDF-e, desacordo/comprovante no CT-e — são cidadãos de primeira classe, com prazo parametrizado por documento/UF/município.

## Página operacional fiscal (migration 126)

Financeiro → Fiscal operacional (`/financeiro/fiscal`): fretes recentes, resumo por estado, filtro de fila e, por frete, formulário de dados fiscais — tomador, destinatário, carga (descrição/peso/valor), origem/destino (município/UF/IBGE), itens NF-e (descrição/NCM/quantidade/valor), impostos (ICMS/ISS/isenção), código de serviço NFS-e e responsável fiscal. Pendências são calculadas por tipo (NF-e/CT-e/MDF-e/NFS-e) com CPF/CNPJ validado; documento com pendência não enfileira. Criar documento a partir do frete é idempotente; ações: revalidar, enfileirar, processar (simulador em homologação ou adaptador configurado), reenfileirar, contingência, solicitar cancelamento, XML/PDF e eventos. Notificação vai a quem tem `finance.tax.view` na empresa, excluindo o autor.

Migration `126_fiscal_operacional_frete.sql` cria `frete_fiscal_dados` + eventos append-only (RLS fechada, RPC `salvar_frete_fiscal_dados` só `service_role`). Aplicar uma única vez com pré/pós-checagem e registrar no livro-razão. Sem ela, rotas operacionais respondem `503 migration_126_pendente`. Produção continua bloqueada pelos gates da fundação; adaptador de ERP específico e emissor contratado seguem dependendo de homologação/contratação.

Pacote ao motorista: ao autorizar, todos os documentos autorizados do frete vão de uma vez ao app do motorista (push + inbox em Notificações, com leitura e confirmação de ciência), sem baixar/enviar um por um. Página fiscal envia/reenvia manualmente e mostra status de entrega por canal; e-mail opcional usa o e-mail do motorista quando configurado, WhatsApp opcional fica registrado como `pendente_conector_whatsapp_empresa` até o conector da empresa estar homologado — nunca como enviado sem envio real. Tabela `fiscal_pacotes_motorista` (migration 126) guarda documentos, canais, entrega, leitura, ciência e reenvios.

## Reconciliação 123/126 — migration 128 (proposta, não aplicada)

Auditoria de 2026-12-17 (tarefas A/B): o repositório é internamente consistente (`servico`/`config`/`status`; RPC fiscal com `p_dados jsonb`), mas o banco descrito tem colunas `provedor`/`ambiente`/`rotulo`/`escopo`/`segredo_hash` e RPC por parâmetros — ou seja, o aplicado pode não ser o arquivo do repo. **Não reaplicar 123 nem 126**: `CREATE TABLE IF NOT EXISTS` não adiciona coluna e `CREATE OR REPLACE` com assinatura diferente só cria overload.

`backend/migrations/128_reconciliacao_integracoes_fiscal_operacional.sql` é a correção aditiva proposta, compatível com os dois formatos: adiciona as colunas do contrato que faltarem, backfill só com mapa exato `provedor = servico` do catálogo e campos públicos `provedor`/`ambiente` em `config`, uniques do upsert (duplicidade pré-existente aborta para decisão manual), grants explícitos de `service_role`, RLS fechada e as RPCs do contrato como overload, com escrita dupla temporária em `provedor`/`ambiente`/`escopo` enquanto essas colunas existirem. Sem DROP de coluna/tabela/função e sem apagar dado. Segredo gravado só como hash é irreversível: fica preservado fora de `config`, a linha ganha status `requer_reentrada_segredo` e o segredo utilizável só volta com reentrada pela tela.

Antes de aplicar: confirmar o número livre (125 não existe no repo; 127 já foi usado em outra frente), introspecção somente-leitura do schema real (sem selecionar valor de segredo), backup, teste em banco descartável reproduzindo o formato legado, pré/pós-checagem e registro no livro-razão só depois de aplicada. Nada disso foi executado nesta proposta.

Erro honesto no código (`backend/utils/schemaErro.js`): tabela ausente continua `503 migration_123_pendente`/`migration_126_pendente`; coluna ausente ou assinatura de RPC divergente responde `503 schema_integracoes_divergente`/`schema_fiscal_operacional_divergente` apontando a reconciliação, sem mascarar erro comum cuja mensagem apenas cita a tabela. Leituras de configuração fiscal, webhook e dados fiscais do frete não engolem mais erro de schema; linha legada é lida de forma tolerante (provedor/ambiente viram config pública) e webhook com segredo só-hash responde `503 segredo_integracao_requer_reentrada` em vez de 401 enganoso.
