# Planejamento — Importação em massa, OCR e Assistente de IA

> Registrado em 2026-12-11 a pedido de Jordão. **Não implementar agora**:
> este documento guarda a direção para quando a frente for aberta, sem
> perder o desenho nem misturar com as correções em andamento.
> Visão: o Matopiba Log não é só um TMS/ERP; é uma plataforma com
> integração total de IA ajudando o operador e o motorista no trabalho.

---

## 1. Importação em massa de dados (motoristas e demais cadastros)

Problema: empresa com 20, 50 ou mais motoristas (ou ativos, clientes,
fornecedores etc.) já tem os dados em planilha/arquivo. Inserir um a um
é inviável e afasta a adoção. O operador deve subir o arquivo e o
sistema reconhecer formato e dados, inserindo automaticamente após
conferência.

### Formatos previstos

- Planilhas: **CSV, XLSX** (e XLS legado se viável).
- Estruturados: **XML** (incl. padrões fiscais/transportes quando
  aplicável), JSON.
- Documentos: **PDF** (texto extraível e, depois, digitalizado via
  OCR — seção 2) e **Word (DOCX)** com tabelas.
- Modelo oficial para download (planilha-modelo por entidade) como
  caminho mais seguro, sem impedir arquivos livres da empresa.

### Fluxo obrigatório (nunca importar “no escuro”)

1. **Upload** com limite de tamanho/linhas, antivírus/validação de
   tipo real do arquivo e registro de quem enviou, quando e de qual
   tenant.
2. **Reconhecimento de formato** e leitura das colunas/campos.
3. **Mapeamento de colunas**: sistema sugere a correspondência
   (ex.: “Nome do motorista” → `nome`, “CPF” → `cpf`, “CNH” →
   `cnh_numero`) e o operador confirma/ajusta; mapeamento salvo por
   tenant para reusar no próximo arquivo igual.
4. **Prévia** linha a linha antes de gravar: o que será criado,
   atualizado, ignorado ou rejeitado, com destaque de campos
   faltantes e valores suspeitos.
5. **Validação**: obrigatórios, formato (CPF/CNPJ/CNH/placa/telefone/
   e-mail/datas), faixas de valor, referências existentes (empresa,
   unidade, categoria) e regras de negócio da entidade.
6. **Duplicidades**: detectar por chaves naturais (CPF, placa,
   código interno) contra o banco e dentro do próprio arquivo;
   operador escolhe por linha ou em lote: ignorar, atualizar ou
   criar mesmo assim quando permitido.
7. **Faltantes**: linha incompleta não derruba o lote inteiro;
   entra em relatório de pendências para completar depois, sem
   gravar registro inválido.
8. **Relatório de erros** exportável (planilha com linha, campo,
   motivo e valor original) para corrigir e reenviar só os rejeitados.
9. **Idempotência**: reenviar o mesmo arquivo (hash + tenant +
   entidade) não duplica registros; retry de lote interrompido
   retoma sem recriar o que já entrou. Cada linha importada guarda
   origem (arquivo, lote, linha) para rastreio.
10. **Auditoria**: lote, arquivo, mapeamento, decisões de
    duplicidade, quem aprovou e resultado por linha ficam registrados
    para relatório/auditoria; cancelar/desfazer lote somente com
    permissão elevada por perfil, mantendo a trilha (regra geral do
    sistema).
11. **Permissões**: importar exige permissão própria por entidade;
    dados sensíveis (documentos pessoais) com acesso restrito e
    retenção definida do arquivo original.

### Ordem sugerida de implantação

1. CSV/XLSX com modelo oficial + mapeamento + prévia (motoristas
   primeiro, depois ativos/frota e demais cadastros).
2. XML/JSON estruturados.
3. PDF/DOCX com tabela (texto extraível).
4. PDF digitalizado/foto via OCR (seção 2), sempre com conferência.

---

## 2. Captura por foto/documento com OCR (sem IA, quando possível)

Problema: nem sempre há nota/arquivo; às vezes o operador/motorista só
tem o papel na mão. Tirar uma foto e o sistema reconhecer os dados
evita digitação manual.

### O que dá para fazer sem IA generativa

- **OCR clássico** (ex.: Tesseract ou OCR do aparelho via ML Kit,
  já usado no scanner do app) lê texto impresso de documentos,
  notas e etiquetas e extrai campos por padrões (datas, valores,
  CNPJ/CPF, placa, número do documento).
- **Códigos**: QR Code e código de barras (chave de NF-e/CT-e etc.)
  são leitura determinística, sem IA, e devem ser o caminho
  preferido quando existirem.
- **Pré-processamento**: enquadramento, correção de perspectiva,
  contraste e recorte guiado na câmera melhoram muito a leitura.

### Limites honestos do OCR sem IA

- Letra manuscrita, papel amassado/molhado, foto tremida ou com
  reflexo derrubam a precisão.
- OCR lê caracteres, mas não “entende” o documento: campo fora do
  padrão esperado pode ser associado errado.
- Por isso: **conferência humana obrigatória** — tela de revisão com
  foto ao lado dos campos extraídos, confiança por campo destacada,
  correção fácil e aprovação explícita antes de gravar.
- Quando o OCR clássico não bastar, a camada de IA (seção 3) pode
  interpretar o documento — sempre com a mesma conferência/aprovação
  e registro de origem.

### Fluxo previsto

Foto/scan → OCR/código → campos sugeridos com confiança → conferência
e correção → aprovação → gravação com imagem anexada e trilha de
auditoria (quem capturou, quando, onde quando autorizado).

---

## 3. Assistente de IA integrado (frente futura)

Visão de Jordão: plataforma com integração total de IA, não apenas
TMS/ERP. O assistente acompanha o operador e o motorista do início ao
fim de cada fluxo, inclusive quem tem pouca ou nenhuma alfabetização.

### Capacidades planejadas

- **Onboarding guiado**: desde a primeira configuração do sistema,
  ensina onde inserir cada dado, na ordem certa, conferindo cada
  etapa antes de avançar.
- **Dúvidas imediatas**: responde dentro do contexto da tela/fluxo
  (“o que coloco aqui?”, “por que deu erro?”), em linguagem simples.
- **Acessibilidade real**: interação por **voz e toque**, leitura em
  voz alta, botões grandes, frases curtas e confirmação falada —
  motorista com baixa alfabetização consegue operar com um toque
  chamando o assistente.
- **Inserção assistida**: o assistente preenche a partir de conversa,
  foto ou arquivo (seções 1 e 2), entrega a **conferência** do que
  entendeu e só grava após **aprovação** do usuário.
- **Câmera guiada**: quando precisa de documento, abre a câmera já
  enquadrada, orienta (“aproxime”, “evite reflexo”), captura, mostra
  o resultado e pede confirmação.
- **Fluxo completo**: inicia, conduz durante e finaliza cada
  processo (ex.: iniciar viagem, abastecer, entregar, encerrar),
  sem o usuário precisar saber em qual tela cada passo mora.
- **Monitoramento preventivo**: observa dados e prazos (documento
  vencendo, manutenção próxima, pendência acumulando, padrão de
  erro) e orienta **antes** do problema acontecer, além de alertar
  durante e resumir na finalização.
- **Registro e auditoria**: tudo que o assistente sugerir, preencher
  ou executar fica registrado (quem aprovou, o que foi alterado,
  origem do dado); ações destrutivas/cancelamentos seguem a regra
  de permissão elevada, nunca decisão autônoma da IA sobre regra
  crítica de negócio.
- **Segurança e limites**: IA atua por ferramentas com permissão do
  usuário/tenant, sem acesso cruzado entre empresas; custo de API
  controlado por limites e modelos econômicos por tarefa; quando
  não tiver certeza, pergunta em vez de inventar.

### Relação com as outras frentes

Importação em massa (1) e OCR (2) são os “braços” de entrada de
dados; o assistente (3) é a camada que guia o uso dos dois e do
restante do sistema. Implantar nessa ordem reduz risco: primeiro
entrada de dados confiável e auditável, depois a inteligência que
conduz o operador.

---

## 4. Regra de documentação ao fechar macrofrente

Ver `docs/agents/AGENTS.md` §11: ao final de cada macrofrente,
atualizar todos os documentos e o documento de estrutura do sistema,
removendo do planejamento o que foi concluído — para nunca repetir o
cenário de documentação desatualizada encontrada na auditoria inicial.
