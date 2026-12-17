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
