# Planejamento — Documentos de ativos (Frota) e de motoristas (Usuários)

## Separação de frentes
- **Frota (macrofrente fechada em 2026-12-11):** documentos de ativos da empresa entregues e validados; abaixo fica só a evolução futura.
- **Usuários/motoristas (depois):** documentos pessoais exigidos na entrada do motorista. Não implementar nesta frente da Frota.

## Estado atual verificado no código — Frota
- Upload existe: painel Frota, aba “Adicionar documento”, selecionando ativo, tipo, nome, descrição, vencimento e arquivo.
- Backend: `POST /fleet/assets/:id/documents` (`fleet.manage`), multipart campo `documento`; lista `GET /fleet/assets/:id/documents` e pré-visualização por URL assinada `GET .../documents/:documentId/url` (`fleet.view`).
- Formatos aceitos na UI: PDF, XML, JPG, PNG e WEBP; middleware limita tamanho e MIME.
- Conferência existe: detalhe do ativo lista documentos, vencimento/status e botão de visualizar com modal de pré-visualização; vencidos/vencendo em até 30 dias entram em pendências/documentos em atenção.
- Idempotência parcial: backend deduplica por `client_request_id`, mas o painel gera ID novo a cada envio; duplo clique pode duplicar.
- **Limites (evolução futura):** não há edição de metadados, substituição versionada de arquivo, aprovação/conferência formal (quem conferiu, quando, aprovado/recusado), nem lista padrão de documentos exigidos por tipo de ativo. A pendência de documento vencido/vencendo já oferece “Substituir documento” com formulário pré-preenchido (PR #527), mas ainda sem vínculo de versão. Cancelar/arquivar registros da frota já exige a permissão elevada `fleet.delete` (PR #521, migration 089).

## Frota — evolução planejada
1. Editar metadados permitidos e substituir arquivo mantendo histórico/versões, motivo e auditoria; nunca sobrescrever silenciosamente.
2. Conferência formal: pendente, aprovado, recusado com motivo, conferente e data; permissão por perfil.
3. Cancelar/arquivar só com permissão elevada, mantendo registro auditável e relatório.
4. Lista padrão por tipo de ativo configurável pelo gestor, com pendência de documento obrigatório ausente/vencido.
5. ID de idempotência estável por tentativa e alerta de duplicidade por hash do arquivo.

## Usuários/motoristas — planejamento (frente posterior)
Dor: empresa precisa coletar documentos do motorista na entrada sem perseguir papel/WhatsApp.

1. **Configuração inicial pelo gestor:** lista padrão de documentos exigidos (ex.: CNH, CPF, comprovante de residência, exame toxicológico, foto), obrigatoriedade, validade/vencimento, frente/verso e formatos aceitos.
2. **Ajuste por motorista:** ao criar acesso de um ou vários motoristas, operador parte da lista padrão e inclui/remove itens para aquele motorista/lote, sem alterar o padrão da empresa.
3. **Primeiro acesso no app:** motorista vê checklist simples e guiado, envia foto/arquivo de cada documento, acompanha o que falta e reenvia recusados; experiência acessível, inclusive baixa alfabetização (linguagem simples, ícones, áudio/assistente futuro).
4. **Um ou vários:** mesmo fluxo para cadastro individual e em massa/importação, com convite/acesso disparado por motorista e acompanhamento por lote.
5. **Conferência da empresa:** fila de documentos pendentes, pré-visualização, aprovar/recusar com motivo, solicitar reenvio; nada é dado como válido sem conferência quando exigida.
5b. **Uso obrigatório e liberação (decisão registrada):** enviar os documentos obrigatórios é condição para usar o app; antes disso o motorista só acessa o checklist de documentos. A empresa escolhe na configuração inicial o modo de liberação: (a) **ao concluir o envio** de todos os obrigatórios — mais rápido, mas documento ilegível/vencido pode passar; ou (b) **após aprovação do operador** na conferência — **padrão recomendado**, pois garante documento válido antes de operar. O modo escolhido vale para a empresa e pode ser ajustado por motorista/lote pelo operador. **Exceção urgente:** operador com permissão pode liberar temporariamente antes da aprovação, com motivo obrigatório, prazo de validade da exceção e registro em auditoria (quem liberou, quando, por quê); vencido o prazo sem aprovação, o acesso volta a ficar restrito ao checklist.
6. **Vencimento e renovação:** alertas antes/depois do vencimento para motorista e gestor, histórico de versões e substituição auditada.
7. **Auditoria e privacidade:** quem enviou/conferiu/aprovou, quando, alterações e exclusões só com permissão elevada; acesso restrito por perfil/tenant, URL assinada e retenção definida.
8. **Aceite:** motorista conclui pelo celular sem ajuda; operador acompanha pendências em uma tela; documento recusado volta com motivo claro; lote de vários motoristas não mistura documentos.
