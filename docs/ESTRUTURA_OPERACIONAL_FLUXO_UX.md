# Estrutura Operacional — fluxo de criação (UX)

Ordem recomendada, também exibida na tela com âncoras:

1. **Grupo empresarial (opcional)** — reúne empresas com CNPJ próprio da mesma família. Empresa única pula esta etapa.
2. **Filiais/unidades** — matriz, filial (com ou sem CNPJ próprio), base. CEP primeiro, com preenchimento automático pela integração nativa do sistema (`CampoCepEndereco`, a mesma de Usuários/Motoristas; rua/bairro/cidade/UF editáveis). Código interno opcional: usar o da empresa ou gerar. Responsável buscado entre os usuários do sistema. **Unidade padrão** é a pré-selecionada ao entrar; as demais existem normalmente, só não vêm selecionadas.
3. **Regiões** — depois das filiais, apenas agrupam filiais existentes. Nome + código opcional + vínculo são suficientes para começar.
4. **Centros de custo** — ligados a uma unidade ou à empresa inteira; código gerável, código ERP opcional.
5. **Responsabilidades de acesso** — buscar a pessoa por nome/e-mail (sem ID manual) e conceder escopo de unidade, região ou todas.
6. **Ativar controle por escopo (passo final)** — só depois das concessões; a partir daí o sistema restringe cada pessoa ao que foi concedido. A tela pede confirmação explicando o efeito.

Validação em produção (2026-12-13): empresa isolada TESTE-PERFIS-20261212 recebeu 3 filiais de teste (LEM, Barreiras e base LEM), totalizando 4 unidades com a filial de validação anterior; setup 3/5 (região e escopos pendentes de propósito).
