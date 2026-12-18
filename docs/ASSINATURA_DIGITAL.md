# Assinatura digital — auditoria, opções e arquitetura recomendada

Data: 2026-12-17. Estado: fundação de configuração; nenhum provedor contratado, nenhum dado real migrado, nenhuma assinatura externa emitida.

## Auditoria do fluxo atual

O Matopiba já possui assinatura eletrônica interna por código de e-mail (`interno_otp`) para o contrato comercial: reautenticação por senha, código de 6 dígitos com validade de 10 minutos e limite de tentativas, consentimento versionado, hashes do documento/assinatura/IP/user-agent, eventos encadeados por hash, PDF final e certificado em storage, status e timeline. Isso é uma base probatória razoável, não um fluxo descartável.

Problemas de experiência e escopo:

- O fluxo nasceu para contrato comercial da plataforma; não é uma central organizada para contratos de cliente, motorista, parceiro, aditivos, termos, ciência e comprovantes.
- A pessoa precisa sair do contexto, abrir e-mail, voltar e digitar código; faltam desenho mobile-first, progresso por signatário, lembretes, expiração clara, recusa com motivo, reenvio controlado e ajuda para quem tem baixa alfabetização digital.
- O PDF/certificado técnico é simples e parte dos textos ainda pede revisão jurídica/acentuação; a pré-assinatura institucional sem OTP precisa de política jurídica explícita para não parecer assinatura pessoal do representante.
- Não há campos visuais de assinatura/rubrica/data, ordem flexível de signatários/testemunhas, modelos reutilizáveis por tipo de contrato nem assinatura incorporada no app.
- A evidência guarda hashes de IP/dispositivo, mas a política de retenção, exportação probatória, carimbo de tempo confiável, verificação pública e resposta a contestação ainda precisam ser fechadas.
- Clicksign aparece como integração legada da plataforma; não deve ser caminho padrão sem decisão comercial.

## DocuSeal x OpenSign

### DocuSeal

- Site oficial: https://www.docuseal.com/
- Open source AGPL-3.0 com termos adicionais da seção 7(b); self-hosted gratuito, sem limite de documentos na edição aberta, com SMTP próprio. Cloud Basic gratuito tem limite mensal de e-mails; Pro é pago por usuário e API/embedding podem ter custo por documento concluído. Valores mudam e devem ser reconferidos antes de contratar.
- Pontos fortes: UX limpa, modelos/campos, múltiplos signatários, API REST, webhooks, incorporação web/mobile, auditoria e PDF assinado com certificado/chave própria e timestamp segundo o fornecedor.
- Limites: recursos como branding, lembretes, papéis/equipes, SSO, envio em lote, SMS e incorporação podem ficar no Pro; AGPL/termos adicionais exigem revisão antes de modificar/redistribuir ou esconder atribuição; self-host transfere backup, atualização, segurança, e-mail e disponibilidade para a Matopiba.
- Não é, por si só, ICP-Brasil nem Gov.br. ESIGN/UETA/eIDAS citados pelo fornecedor não substituem análise da Lei 14.063/2020, MP 2.200-2/2001 e do caso concreto brasileiro.

### OpenSign

- Repositório indicado: https://github.com/OpenSignLabs/OpenSign
- AGPL-3.0 para a maior parte do código, com diretório de rotas customizadas sob licença própria; self-hosted por Docker, React/Node/Parse/MongoDB/Caddy.
- Pontos fortes: stack próxima do Matopiba, templates, múltiplos signatários em ordem, OTP por e-mail, expiração/recusa, trilha com horário/IP, certificado de conclusão, API/webhooks e recursos de lote/kiosk nas versões atuais.
- Limites/riscos: operação mais pesada (MongoDB persistente obrigatório; padrão de instalação já foi apontado como não persistente e exige endurecimento), superfície maior de segurança, licença mista em parte do código e necessidade de homologar se API/webhooks/recursos desejados estão realmente na edição self-hosted da versão fixada.
- Também não vira assinatura qualificada ICP-Brasil nem avançada Gov.br apenas por desenhar assinatura no PDF.

## Validade no Brasil — desenho por nível

- **Simples:** login/senha, aceite e código por e-mail identificam/associam dados ao signatário. Serve para ciência, termos internos e contratos privados de menor risco quando as partes aceitam o método, com evidência bem guardada.
- **Avançada:** precisa vincular o signatário de forma unívoca, sob controle exclusivo, e detectar alteração posterior; Gov.br prata/ouro é o caminho público conhecido. Plataforma com OTP + hash pode fortalecer prova, mas não se deve rotular automaticamente como avançada sem parecer jurídico e desenho de identidade.
- **Qualificada:** certificado ICP-Brasil (e-CPF/e-CNPJ A1/A3/nuvem), maior confiabilidade e presunção legal própria. Exigir quando lei, órgão, banco, junta, cliente ou valor/risco do contrato pedir.

Nenhuma ferramenta open source “dá validade” sozinha: validade nasce de identidade, vontade, integridade, consentimento, retenção e aceitação pelas partes/destinatário. Contrato trabalhista, prestação de serviço de motorista, parceria, financiamento, garantia e documentos perante órgãos podem ter exigências diferentes; revisão jurídica por modelo é gate.

## Arquitetura recomendada

1. **Matopiba continua dono do processo e da evidência.** Criar domínio próprio `documentos_assinatura` com empresa, tipo (cliente/motorista/parceiro/interno), modelo/versão, arquivo original e hash, signatários/papéis/ordem, nível exigido, método, status, prazos, lembretes, recusa, eventos e pacote probatório exportável. O provedor é adaptador substituível, nunca a única cópia.
2. **Piloto sem pagar DocuSign:** manter `interno_otp` melhorado para baixo risco e homologar **DocuSeal self-hosted isolado** como primeira opção pela UX/API mais simples; OpenSign fica como alternativa se a homologação mostrar vantagem real ou se a licença/Pro do DocuSeal bloquear o uso pretendido. Não embutir código AGPL no monorepo sem revisão; rodar como serviço separado, versão fixada, rede privada quando possível, backup/restore e atualização controlada.
3. **Experiência organizada:** central “Assinaturas” por empresa com fila (aguardando mim, aguardando outros, vencendo, concluídos, recusados), busca/filtros, modelo por tipo, prévia do PDF, signatários em ordem, envio por e-mail/WhatsApp/app, página mobile de assinatura com leitura guiada, consentimento separado, código, assinatura desenhada/digitada quando aplicável, confirmação e download. Motorista assina no app; cliente/parceiro por link seguro sem criar conta completa.
4. **Evidências mínimas:** hash SHA-256 do original e do final, versão do modelo/consentimento, identidade declarada e método de verificação, horário do servidor em UTC e fuso exibido, IP e dispositivo minimizados/hash quando possível, eventos de envio/abertura/leitura/código/assinatura/recusa/expiração, webhook assinado e idempotente, certificado de conclusão e verificação de integridade. Carimbo de tempo de ACT/TSA e assinatura PAdES com certificado da plataforma são evolução para risco maior.
5. **Níveis por documento:** ciência/termo interno = simples; contrato comercial/motorista/parceiro = simples reforçada ou avançada conforme risco e parecer; documento que exige ICP-Brasil = qualificada, com upload/validação do PDF assinado ou integração específica, nunca coletar senha do certificado.
6. **Integrações de API:** Configurações → Integrações de API → Assinatura digital guarda modo, nível padrão, verificação, retenção, provedor, ambiente, URL HTTPS, token e segredo de webhook criptografados/mascarados, responsável/setor, status/último teste e auditoria. Empresa só vê a própria configuração; plataforma separada para contrato SaaS.
7. **LGPD/segurança:** finalidade e base legal por modelo, minimização, retenção definida, acesso por perfil/escopo, criptografia em trânsito/repouso, segredos fora do banco em claro, logs sem documento/código/token, exportação e eliminação quando cabível sem apagar prova sob obrigação legal, subprocessadores e região de hospedagem registrados, plano de incidente e contestação.

## Decisões antes de implantar provedor

- Escolher piloto: DocuSeal self-hosted (recomendado para testar UX) ou OpenSign self-hosted (stack JS, operação Mongo).
- Definir onde roda: VPS/serviço separado com custo e backup; não colocar no backend principal sem isolamento.
- Revisão jurídica dos modelos e do nível por tipo de contrato; política da pré-assinatura institucional.
- Definir retenção, responsável por assinaturas em cada empresa e quem pode enviar/cancelar/reenviar.
- Homologar com documentos de teste: criação por API, webhook, PDF final, auditoria, expiração, recusa, restauração de backup e saída/exportação sem ficar preso ao provedor.

## Central operacional implantada no código (2026-12-17)

- Rota da empresa: **Assinaturas** (`/assinaturas`), permissão `documents.view` para ver e `documents.manage`/`company.settings.manage` para gerenciar; super-admin vê envelopes e precisa selecionar empresa para criar.
- Modelos versionados por empresa, envelopes idempotentes, signatários/testemunhas em ordem obrigatória, fila por status, busca, lembrete com rotação do link, cancelamento, processamento de prazos/expiração, detalhe com timeline e hash encadeado.
- Link público responsivo `/assinar/:token`: leitura guiada, consentimento separado e versionado, código de 6 dígitos por e-mail (10 minutos, limite de tentativas), nome digitado como assinatura, recusa com motivo e código, PDF com documento + certificado/timeline e exportação JSON do pacote probatório.
- Documento de teste descartável cria signatário + testemunha em homologação. Se o e-mail estiver desligado, o código de teste aparece somente nesse ambiente; produção nunca expõe código.
- Migration **125** cria modelos/envelopes/signatários/eventos com RLS fechada e acesso apenas `service_role`. Sem ela, a API responde `503 migration_125_pendente`.
- DocuSeal: adaptador por template existente (`provider_template_id` no modelo), `send_email:false`, `external_id` do envelope, webhook HMAC-SHA256 com tolerância de 300 segundos e idempotência por evento. Homologação isolada preparada sem custo; esta VM não tinha Docker/Podman/Ruby, então instância real, template/submissão, export e restore ainda dependem de máquina com Docker. Produção exige decisão de infra/domínio HTTPS/SMTP, OSS × Pro, validade jurídica e backup/restore testado.
- Limite jurídico permanece: OTP é assinatura eletrônica simples; não é Gov.br avançada nem ICP-Brasil qualificada.

## OTP sem falso sucesso (2026-12-17)

- O envio de código/convite/lembrete propaga `enviado` e `motivo` do canal de e-mail até a tela. Em produção, código não enviado responde 502 com `enviado:false`; em homologação, o código de teste só aparece com `enviado:false` explícito. Resposta 2xx do Resend sem `id` (ou com `error`) é tratada como não enviada.
- Canal de assinaturas, em ordem: Resend do ambiente (`EMAIL_ENVIO_HABILITADO=true` + `RESEND_API_KEY` + `EMAIL_REMETENTE`), Resend salvo em Configurações → Integrações de API → E-mail transacional da empresa, ou SMTP da plataforma já salvo em Integrações. O SMTP salvo só é reutilizado por convites/OTP de assinaturas; não liga automaticamente os demais e-mails. Sem canal completo, nada é enviado e a tela diz isso.
- Conferência sem expor segredo: `GET /assinaturas/email-status` (permissão de gestão) devolve booleanos e `canal` (`resend`, `smtp` ou `null`). Nunca registrar valores de credenciais em documento, log ou chat. Aceite do provedor não prova chegada: validar na caixa de entrada.
