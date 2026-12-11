# Planejamento — Alertas padrão de vencimento e pendências

> Status: planejamento aprovado para implementação futura. Já entregue na Frota (2026-12-11): pendências de documento vencido/vencendo e demais pendências clicáveis na página, com ação direta de resolução (PR #527). O motor de alertas (janelas, canais, escalonamento) segue como implementação futura.
> Origem: definição de Jordão em 2026-12-11 — alertas de vencimento são padrão do sistema, não recurso opcional escondido.

## 1. Princípio

O Matopiba Log deve avisar **antes** de o problema acontecer e continuar cobrando, com escalonamento, enquanto a pendência existir. Nenhum documento essencial deve vencer em silêncio, e nenhum alerta deve virar spam que o operador aprende a ignorar.

Vale para documentos de **ativos** (Frota), documentos de **motoristas/usuários** (página Usuários e app) e, pelo mesmo motor, demais vencimentos operacionais.

## 2. Eventos que geram alerta (padrão)

### Documentos (ativos e motoristas)
- **Próximo a vencer** — entrou na janela configurada.
- **Vence hoje**.
- **Vencido** — e continua vencido (repetição espaçada, ver §6).
- **Faltante** — documento obrigatório ainda não enviado.
- **Enviado aguardando conferência** — para o responsável pela aprovação.
- **Recusado** — com motivo, para quem deve reenviar.
- **Aprovado** — confirmação a quem enviou (sem repetição).
- **Substituído/renovado** — encerra alertas do documento anterior.

### Operacionais relacionados
- Manutenção preventiva próxima (por data e/ou odômetro), vencida e ordem de serviço aberta há muito tempo.
- Ativo sem composição ou sem motorista; composição sem motorista.
- Pneu em condição/idade que exija atenção, quando houver regra definida.
- Outros vencimentos futuros (contrato, plano, certificado) reusam o mesmo motor, sem criar sistemas paralelos de alerta.

## 3. Janelas configuráveis

- Padrão sugerido: **30, 15, 7 e 1 dia** antes, no dia e após vencido.
- Configurável por empresa (tenant), por tipo de documento e, quando necessário, por documento.
- Documento crítico pode ter janela maior; documento simples, menor.
- A configuração inicial do sistema apresenta o padrão pronto; o gestor só ajusta se quiser.
- Fuso horário da empresa define "hoje"; vencimento nunca depende do fuso do aparelho do motorista.

## 4. Quem recebe (responsável)

- Cada alerta tem **responsável** definido: quem pode resolver.
  - Documento de motorista: o próprio motorista (app) + operador/gestor (painel).
  - Documento de ativo: gestor de frota/operador responsável.
  - Conferência pendente: quem tem permissão de aprovar.
- Respeitar permissões e escopo operacional: ninguém recebe alerta de filial/empresa que não enxerga.
- Sem responsável configurado, cai para o perfil gestor da empresa — nunca fica órfão.

## 5. Canais

- **Painel**: pendências na página (ex.: Frota), contador/ícone de notificações e lista de alertas com ação direta (abrir documento, enviar, aprovar).
- **App do motorista**: tela inicial/checklist, notificação push e aviso ao abrir o app; linguagem simples, com ação guiada de envio.
- **Notificação externa** (e-mail e, futuramente, outros canais): apenas para severidade alta ou escalonamento, conforme configuração da empresa.
- Todo alerta leva direto ao item que resolve a pendência — nada de aviso genérico sem destino.

## 6. Escalonamento e anti-spam

- Severidade crescente: informativo → atenção → urgente → crítico (vencido/faltante bloqueante).
- Sem resolução, escalona: responsável → gestor → administrador da empresa, nos prazos configurados.
- **Sem spam**: um alerta por evento/janela; agrupar vários documentos do mesmo ativo/motorista em um resumo; não repetir no mesmo dia o mesmo aviso; respeitar horário silencioso para push/e-mail (painel continua registrando).
- **Ciência/resolução**: marcar como visto não resolve; só a ação real (envio, aprovação, renovação, cancelamento auditado) encerra. Adiar ("lembrar depois") é permitido com prazo e registro, sem apagar a pendência.
- Documento obrigatório vencido/faltante pode **bloquear uso** conforme regra da empresa (ex.: liberação do motorista só após aprovação), com exceção urgente apenas por permissão elevada e auditada.

## 7. Auditoria

Registrar, para relatório e auditoria: alerta criado, canal, destinatário, entrega/leitura quando disponível, adiamento, escalonamento, resolução e quem resolveu. Cancelar/excluir documento ou alerta somente com permissão elevada por perfil, mantendo o histórico.

## 8. Critérios de aceite da implementação futura

1. Documento a 30/15/7/1 dia, vencendo hoje e vencido gera alerta nas janelas configuradas, uma única vez por janela.
2. Documento faltante/recusado alerta quem deve enviar; aguardando conferência alerta quem aprova.
3. Painel e app mostram a pendência com ação direta; push/e-mail só nas severidades configuradas.
4. Escalonamento ocorre sem resolução e para imediatamente após resolução.
5. Nenhum alerta duplicado por reprocessamento (idempotência por documento + janela + destinatário).
6. Teste operador em produção com documento vencendo, vencido e faltante, conferindo painel, app e ausência de spam.

## 9. Relação com outros planejamentos

- Documentos do motorista no primeiro acesso: `docs/PLANEJAMENTO_USUARIOS_DOCUMENTOS_MOTORISTAS.md`.
- Importação em massa, OCR e assistente de IA (que também poderá avisar e guiar a resolução): `docs/PLANEJAMENTO_IMPORTACAO_OCR_IA.md`.
- Regras de entrega por página (pt-BR, auditoria em produção, 100% funcional, teste operador): `docs/agents/AGENTS.md`.
