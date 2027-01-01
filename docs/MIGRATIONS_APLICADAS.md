# Livro-razão de migrations aplicadas — Matopiba Log

Fonte viva de rastreabilidade das migrations em `backend/migrations/`.

## Por que este livro existe

As migrations do repo são SQLs de aplicação manual no SQL Editor do
Supabase. Aplicação manual **não** registra linha no histórico padrão
`supabase_migrations.schema_migrations` (alimentado pela CLI/API de
migrations). Por isso objetos podem existir no banco com o histórico
padrão parado em `092_operator_audit_global` — isso é o sintoma esperado
do procedimento, **não** prova de que uma migration posterior não foi
aplicada, nem autorização para reaplicá-la às cegas.

Regras:

1. Antes de aplicar qualquer migration, pré-checar os objetos que ela
   cria/altera e os da migration anterior da qual ela depende.
2. Aplicar uma única vez, com o SQL exato da `main`, e pós-checar objetos,
   RLS/policies, índices, privilégios e comportamento.
3. Registrar aqui número, método, data e evidência no mesmo ciclo.
4. **Não** inserir linhas retroativas em `supabase_migrations` sem decisão
   explícita e baseline consciente (SQL exato + verificação objeto a
   objeto, com backup): forjar histórico cria falsa prova e pode quebrar
   `db diff`/`db push` futuros.
5. Linha "evidência não registrada aqui" significa: conferir os objetos no
   banco antes de qualquer reaplicação; nunca reaplicar só pelo histórico.

Projeto Supabase: `rjahjogidyndphdxevom` (`vittoheavyTI's Project`),
região `sa-east-1`.

## Estado conhecido (2026-12-24)

| Migration | Estado | Método | Evidência |
|---|---|---|---|
| 084–091 | Aplicadas (histórico padrão alcança a 092) | Anterior a este livro | Objetos em produção; 090 registrada em `supabase_migrations` em 2026-12-11 com pós-checagem de RLS/policies/índices |
| 092 `operator_audit_global` | Aplicada; última no histórico padrão | Anterior a este livro | Histórico padrão consultado em 2026-12-16 termina nela |
| 093 `perfil_gestor_empresa` | Aplicada, fora do histórico padrão | SQL Editor manual | Perfil Gestor em produção (2026-12-12) |
| 094 `perfil_comercial_mesa_frete` | Aplicada, fora do histórico padrão | SQL Editor manual | Perfil Comercial/Mesa em produção (2026-12-12) |
| 095 `dashboard_layouts` | Aplicada, fora do histórico padrão | SQL Editor manual | Layouts do Dashboard em produção |
| 096 `reforma_tributaria_preparo` | Aplicada/reparada pela 099, fora do histórico padrão | SQL Editor manual | Reparo de baselines conferido em 2026-12-12 |
| 097 `portal_embarcador_permissoes_provisionamento` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-12) | Funções ensure e tabelas fiscais com RLS conferidas |
| 098 | **Não existe arquivo** | — | Absorvida/substituída pela 099; não procurar nem reaplicar |
| 099 `reparo_096_baselines` | Aplicada, fora do histórico padrão | SQL Editor manual em blocos (2026-12-12) | Baselines reparados e conferidos |
| 100 `motoristas_cpf_opcional` | Aplicada, fora do histórico padrão | SQL Editor manual | Evidência detalhada não registrada aqui; conferir objetos antes de reaplicar |
| 101 `estrutura_operacional_filial_centro_custo` | Aplicada, fora do histórico padrão | SQL Editor manual | Estrutura Operacional validada em produção |
| 102 `observabilidade_incidentes` | Aplicada, fora do histórico padrão | SQL Editor manual | Saúde da Operação/incidentes em produção |
| 103 `fretes_rota_estimativa` | Aplicada, fora do histórico padrão | SQL Editor manual | Evidência detalhada não registrada aqui; conferir objetos antes de reaplicar |
| 104 `motoristas_paga_comissao` | Aplicada, fora do histórico padrão | SQL Editor manual | Coluna conferida (31 true, 0 false, 0 null) |
| 105 `gerentes_paridade_operacional` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-14, sequência 105→109) | Pré/pós-checagem; paridade gerencial em produção |
| 106 `audit_view_financeiro_drivers` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-14) | Pré/pós-checagem na sequência 105→109. **Nunca reaplicar**: a 116 redefiniu a RPC de baseline com `conversations.view/manage` (administrador/gestor), que a 106 não tem — reaplicar a 106 regrediria a RPC (o "reaplicar é seguro" do cabeçalho da 106 valeu só até a 116). Prova histórica só em banco isolado de CI (`backend/tests-pg/migration106_audit_view.pgtest.mjs`) |
| 107 `conversao_tipo_conta` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-14) | Pré/pós-checagem; segunda FK `empresas→planos` é dela |
| 108 `torre_alertas` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-14) | Pré/pós-checagem; Torre em produção |
| 109 `tickets_sla` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-14) | Pré/pós-checagem; tickets/SLA em produção |
| 110 `tickets_email_corpo_copia` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-15) | `support_ticket_email_log` conferida |
| 111 `fretes_modalidades_por_km_por_tonelada` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-15) | Colunas/modalidades conferidas; 64 fretes preservados |
| 112 `auth_monitoramento` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-15) | Tabela/índices/RLS/policy conferidos |
| 113 `ai_custos_quotas` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-15) | Pós-checagem: 3 tabelas, 2 RPCs SECURITY DEFINER, RLS/policies, índices, privilégios, linha única desligada; painel Controle de IA sem aviso. **Não reaplicar** |
| 114 `dashboard_layout_sem_empresa` | **Não aplicada** | — | Aguarda SQL Editor logado; layout pessoal do super-admin sem empresa segue no aparelho |
| 115 `ai_reserva_incerta_reconciliacao` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-16) | Pré-checagem aprovada: objetos da 113 íntegros, objetos da 115 ausentes e controle de IA desligado, com teto/preços zero e piloto vazio. Execução única retornou `Success`. Pós-checagem: objetos presentes, 14 colunas conferidas, CHECK aceitando `status='incerta'`, RLS ativa e 4 RPCs `SECURITY DEFINER`. Painel Controle de IA validado desligado e com consumo zero. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 116 `conversas_whatsapp_fundacao` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-16) | Objetos verificados no Supabase: 8 tabelas de Conversas presentes, funcionalidade `conversas_whatsapp`, RLS ativa nas 8 tabelas e contagens zeradas (nenhum canal conectado, nenhuma empresa ativada, nenhuma campanha). Tela Conversas validada em produção em 1366px, sidebar aberta/recolhida na ordem Fila de tickets → Conversas → Saúde da Operação e abas Conversas/Campanhas internas/Conexão QR/Ativação por empresa renderizando, sem conectar QR nem enviar mensagem. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 117 `conversas_qr_suporte_backend` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-16) | Pré-checagem sem parcial; pós-checagem: 3 tabelas QR, controle habilitado, auth/quarentena zerados, RLS e 5 RPCs SECURITY DEFINER. QR real gerado/renovado sem parear na validação inicial; depois número de suporte conectado e envio/recebimento validados em produção. Cliente/campanha bloqueados até VPS. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 118 `tickets_satisfacao_reabertura` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-16) | Pré-checagem sem parcial e pós-checagem validadas: tabela `support_ticket_feedback` presente com RLS ativa e colunas de encerramento/reabertura em `support_tickets` presentes. Fluxo de histórico, reabertura com prazo, satisfação, validação de feedback e ranking validado em produção. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 119 `usuarios_celular` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-16) | Pré-checagem sem parcial e pós-checagem validadas: coluna `usuarios.celular` presente, com backfill de telefone móvel válido. Salvar Meu perfil e uso do celular válido no WhatsApp do ticket validados em produção. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 120 `hierarquia_suporte_ti` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré-checagem e pós-checagem no navegador logado: templates Analista Júnior/Pleno/Sênior — Suporte TI e RPC de provisionamento presentes, permissões baseline conferidas e usuários do legado `analista_suporte` migrados para Pleno sem exclusão. Perfis de suporte validados e cliente sem visibilidade de usuários/templates internos. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 121 `matriz_perfis_painel_administrador` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré/pós-checagem validadas no Supabase logado: funcionalidade `painel_administrador` presente e vínculos em `plano_funcionalidades` conferidos — plano Solo com disponibilidade `indisponivel` e demais planos com `incluida`. Matriz de perfis por plano/estrutura validada em produção. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 122 `importacao_motoristas_lote` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré-checagem: 0 colunas novas, tabela ausente e 32 motoristas. Pós-checagem: 29 colunas novas em `motoristas`, 2 em `usuarios`, tabela `importacao_motoristas_lotes` criada, 32 motoristas preservados e 0 lotes. Importação em lote validada em produção com arquivo de teste. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 123 `integracoes_api_empresa` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré/pós-checagem validadas no Supabase logado (organização INFRATECH, projeto `rjahjogidyndphdxevom`): tabelas `empresa_integracoes_api` e `empresa_integracoes_api_auditoria` presentes com RLS ativa sem policies públicas, RPC `salvar_empresa_integracao_api` SECURITY DEFINER restrita a `service_role`. Catálogo de Integrações de API por empresa validado em produção como super-admin; validação logada como cliente (ausência dos cards da plataforma) ainda pendente. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 124 `fiscal_documentos_fila_eventos` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré/pós-checagem validadas no Supabase logado (organização INFRATECH, projeto `rjahjogidyndphdxevom`): `fiscal_documentos` e eventos append-only presentes com RLS fechada e RPCs transacionais `service_role`. Endpoint fiscal validado em produção; emissão real segue bloqueada por gates de homologação/liberação. **Não reaplicar**; não inserir linha retroativa no histórico padrão |


| 125 `central_assinaturas` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré/pós-checagem no Supabase INFRATECH (`rjahjogidyndphdxevom`): tabelas `assinatura_modelos`, `assinatura_envelopes`, `assinatura_signatarios` e `assinatura_eventos` com RLS ativa. Central de Assinaturas validada em produção (envelope de teste concluído com signatário e testemunha, OTP por e-mail entregue). **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 126 `fiscal_operacional_frete` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré/pós-checagem no Supabase INFRATECH (`rjahjogidyndphdxevom`): `frete_fiscal_dados` (30 colunas), `frete_fiscal_dados_eventos` (11) e `fiscal_pacotes_motorista` (10), RLS ativa. Fiscal operacional validado na tela; emissão real segue bloqueada por gates. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 127 `assinatura_token_anterior` | Aplicada, fora do histórico padrão | SQL Editor manual, execução única (2026-12-17) | Pré-checagem: coluna `token_hash_anterior` ausente. Pós-checagem: coluna `text` nullable em `assinatura_signatarios` + índice único parcial `idx_assinatura_signatarios_token_anterior`. Link original da testemunha preservado e envelope de teste concluído. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 128 `reconciliacao_integracoes_fiscal_operacional` | Aplicada, fora do histórico padrão | SQL Editor manual, janela de 2026-12-19 com gate somente-leitura e backup interno prévio (`backup_20261219_pre128_129_130`, intacto na verificação) | Relatório do navegador logado no Supabase de produção (2026-12-19): gate, backup interno, 128, 129, hardening 130 e verificação concluídos; pós-verificação com 163 tabelas públicas todas com RLS, 79 policies e 115 funções. SHA-256 do arquivo aplicado: `c42ad45e295404d3a34816764144eebc77f5a1a4b771e440c31432b7a8a9a9a5`. O cabeçalho do arquivo ainda diz "PROPOSTA — NÃO APLICADA" (texto anterior à janela, mantido para o SQL versionado continuar idêntico ao aplicado); este livro prevalece. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 129 `chamada_frete_uber` | Aplicada em duas etapas, fora do histórico padrão | SQL Editor manual (2026-12-19) | 1ª etapa na janela 128/129/130: `freight_calls` e `freight_call_offers` criadas, 0 linhas na verificação — mas as RPCs de aceite/recusa ficaram ausentes (aceite no app retornou 503 em 2026-12-19 09:40 -03). 2ª etapa ~11:01 -03: RPCs `freight_call_accept(uuid,uuid)` e `freight_call_decline(uuid,uuid,text)` criadas (seções 5/6 do arquivo), grants conferidos `service_role=true`, `anon=false`, `authenticated=false`; aceite real no app ~11:06 -03 (Mesa preenchida 1/1, frete em curso). **Não reaplicar integral às cegas**; não inserir linha retroativa no histórico padrão |
| 130 hardening de grants/RLS das tabelas centrais | Aplicada **parcial/equivalente**, fora do histórico padrão; **sem arquivo no repo** | SQL Editor manual, janela de 2026-12-19 | Relatório do navegador logado: o SQL executado foi um **equivalente montado a partir da descrição autorizada** — o arquivo candidato preparado localmente não estava no repositório nem foi colado integralmente, portanto o **SQL exato aplicado não é recuperável** e nenhum arquivo `130_*.sql` deve ser criado como se fosse o registro exato. Pós-verificação: zero grants de escrita de `anon`/`authenticated` nas tabelas centrais, 163 tabelas públicas com RLS, 79 policies, 115 funções, backup pré-janela intacto. **Resíduo conhecido:** os default privileges do papel `supabase_admin` não foram alterados — tabela futura criada por esse papel ainda pode nascer com grant direto; fechar isso exige migration nova revisada (próximo número livre, não reaproveitar o 130 como arquivo) com introspecção e verificação próprias. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 131 `motoristas_ativados_chamada` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-19) | Relato de produção de 2026-12-19: 36 motoristas aprovados ativados para a chamada (contexto do PR #788, sem seletor de disponibilidade no app). Aditiva/idempotente e o código não depende dela. **Não reaplicar** sem necessidade; reaplicação é sem efeito colateral; não inserir linha retroativa no histórico padrão |
| 132 `chamada_valor_comissao_externo` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-19, ~11:01 -03) | Verificação no Supabase logado: 5 colunas novas em `freight_calls` (`modalidade_valor`, `valor_unitario`, `escopo_motoristas`, `origem_latitude`, `origem_longitude`) e 8 em `freight_call_offers` (`motorista_empresa_id`, `vinculo_tipo`, `distancia_origem_km`, `toneladas_estimadas`, `valor_bruto_estimado`, `mostrar_valor`, `comissao_percentual`, `valor_motorista_estimado`). Arquivo entrou no PR #791. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

Registro das linhas 128–132 feito em 2026-12-19 a partir dos relatórios
da janela no Supabase logado e da sala de guerra de produção real do
mesmo dia, sem aplicar nenhuma migration neste registro. Lacunas que
continuam abertas: SQL exato da 130 irrecuperável (acima), resíduo de
default privileges de `supabase_admin`, e histórico padrão
`supabase_migrations` sem linhas retroativas por decisão deste livro.

| 133 `chamada_sem_motoristas` | **Não aplicada** | — | Evidência documental (arquivo no repo) + registro consolidado de 2026-12-22; código tolerante à ausência. Aplicar só com autorização específica, pré/pós-checagem e registro aqui |
| 134 `rastreabilidade_telemetria` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; código tolerante à ausência. Idem 133 |
| 135 `mapa_vivo_estradas_agro` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; mapa vivo responde vazio controlado sem ela. Idem 133 |
| 136 `offline_anti_fraude` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; offline segue sem a persistência dela. Idem 133 |
| 137 `poda_gestor_comercial` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; poda vigente é por código/permissão efetiva. Idem 133 |
| 138 `permissoes_flexibilidade_empresa` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; liberação no perfil só vale na leitura após ela, exceção individual já libera. Idem 133 |
| 139 `disponibilidade_motorista` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; disponibilidade não filtra no backend sem ela. Idem 133 |
| 140 `aprovacao_gestor_frete` | Aplicada, fora do histórico padrão | SQL Editor manual (janela de 2026-12-21/22) | Evidência de execução: aprovação do gestor configurável em produção e validada por Jordão (empresa teste ligada, padrão desligado). Confirmação independente objeto a objeto **não registrada** neste livro — conferir objetos antes de qualquer reaplicação. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 141 `conector_jack_monitoramento` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-21) | Evidência de execução: conector de monitoramento provisionado na empresa teste; falta o token no Railway/cofre para leitura autenticada plena. Confirmação independente objeto a objeto **não registrada** neste livro. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 142 `observacoes_aprovacao_frete` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-22) | Evidência de execução: card do Gestor com observações dos dois lados em produção, validado por Jordão. Confirmação independente objeto a objeto **não registrada** neste livro. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 143 `cliente_contratante_frete` | Aplicada, fora do histórico padrão | SQL Editor manual (2026-12-22) | Evidência de execução: cliente/embarcador contratante opcional na Mesa/Novo Frete/chamada em produção. Confirmação independente objeto a objeto **não registrada** neste livro. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 144 `email_fio_frete` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; código tolerante (raiz do fio determinística sem ela). Aplicar só com autorização específica, pré/pós-checagem e registro aqui |
| 145 `rechamada_insercao_manual` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; ligação entre tentativas viaja em marcador sem a coluna estruturada. Idem 144 |
| 146 `perfil_embarcador_externo` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; código tolerante à ausência. Idem 144 |
| 147 `integridade_operacional_casos` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; esclarecer/arquivar/reabrir da Central só persistem após ela. Idem 144 |
| 148 `embarcador_coordenadas` | **Não aplicada** | — | Evidência documental + registro consolidado de 2026-12-22; código tolera ausência das coordenadas. Idem 144 |
| 149 `portal_documento_hash_limite_transacional` | Aplicada e verificada, fora do histórico padrão | SQL Editor manual com autorização de Jordão (2026-12-23) | Evidência de execução **e confirmação independente no banco**: coluna `public.shipper_request_documents.conteudo_sha256`, constraint `shipper_request_documents_conteudo_sha256_check`, índice único `shipper_request_documents_client_request_key` e função `public.shipper_register_request_document` SECURITY DEFINER com EXECUTE só para `service_role` (fora o owner), conferidos no Supabase de produção após aplicar. SQL aplicado idêntico ao da `main` de então: 124 linhas, SHA-256 `d1134076762cf57945a2328b25b3e5108510db437c6b37e7dd163b63a7f862f7`. Validação funcional controlada de documentos do Portal (envio, idempotência, conflito 409, limite 10, isolamento A/B) aprovada em produção sem modo `legacy`. O cabeçalho do arquivo ainda diz "NÃO aplicada por este PR (gate de Jordão)" (texto anterior à aplicação, mantido para o SQL versionado continuar idêntico ao aplicado); este livro prevalece. **Não reaplicar**; não inserir linha retroativa no histórico padrão |
| 150 `revogar_acesso_direto_anon_authenticated` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual com autorização expressa de Jordão (2026-12-24), executor `postgres`, projeto `rjahjogidyndphdxevom` | Pré-voo vivo: 7 hashes conferiram (objetos `be29e324…`, funções `42be1c07…`, colunas `3866f9cf…`, schema `30645904…`, defaults `b4014d63…`, roles `5ab53885…`, policies `7deb4103…`), gates zero; dry-run transacional com rollback total revelou hash pós `9ac339d319e61f8e1fa3cd1a35cc816518cc7d838981b56f3d05518a4a4a2d48`; aplicação confirmada em 2026-12-24. SQL SHA-256 `05045c30a83f9cdf3748ae823e7e1b017eaeaa6e027092f667be3e0863184b31` (PR #911, head `68d77696`). Ressalva registrada: sessão sem UPDATE em catálogo (`pg_class`/`pg_proc`), normalização `proacl NULL` de rollback não executável nessa sessão — decisão formal de Jordão de aplicar mesmo assim, sem redefinir critério; rollback restaura privilégio efetivo, representação implícita pode materializar explícita. Cabeçalho do SQL ainda diz NÃO APLICADA (texto pré-aplicação, mantido p/ identidade com o aplicado); este livro prevalece. **Não reaplicar**; não inserir linha retroativa no histórico padrão |

| 151 `bucket_avatars_publico` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: bucket `avatars` public=true, 10485760, {image/jpeg,image/png,image/webp}. SHA-256 `502fed60aeb812555811f0387e456acb4ac0d05c3bdcef0efb7f2b83e55b6012`. Não privatiza `comprovantes`; cópia legada/flip seguem pendentes. **Não reaplicar**; sem linha retroativa no histórico padrão |
| 152 `helpers_legados_empresa_id_is_super_admin` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: `empresa_id()`/`is_super_admin()` corpos vivos preservados (critério `tipo='admin' AND empresa_id IS NULL`), authenticated=true, anon=false. SHA-256 `8d2ffa7c58f53c1942352afc1bdd748a5c03aebe75da96d01b4043f56a36d4e8`. **Não reaplicar**; sem linha retroativa |
| 153 `default_privileges_public_seletivo` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: defaults `postgres/public` e `postgres/(global)/f` sem anon/authenticated; **resíduo `supabase_admin` permanece aberto** (não corrigido). SHA-256 `4e43a28587f665cbaf6d0883b4beeda012c7f2ffe069e2b4328d44e799111bcd`. **Não reaplicar**; sem linha retroativa |
| 154 `configuracoes_remover_admin_global` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: 5 policies em `configuracoes`, sem `Admin pode tudo em configuracoes`. SHA-256 `3dd47a215384182ccbbcd91b9b0a0e4dbfda07f8c92d7f144b71d93da82f89cb`. **Não reaplicar**; sem linha retroativa |
| 156 `storage_documentos_remover_admin_global` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: 3 policies em `storage.objects`, sem `Admin ve documentos da empresa`. SHA-256 `17497b0bd8056c1394e4a0419faeb4ebc8784d4c0b3b7f28e077ca6eab54faee`. **Não reaplicar**; sem linha retroativa |
| 157 `configuracoes_linha_global_sem_empresa` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: 1 policy `super_admin_tudo_configuracoes`, linha id=1 `empresa_id` NULL, coluna anulável (YES); API health 200, site 200, GET `/configuracoes/public` respondendo após a janela. SHA-256 `4487ae844e89573f758b95922226e88ae7540eac88efca545737085c7c696f27`. **Não reaplicar**; sem linha retroativa |

Registro das linhas 133–149 feito em 2026-12-24 (PR documental
isolada, sem aplicar nenhuma migration e sem alterar arquivo SQL),
reconciliando arquivo no repo, registro consolidado de 2026-12-22,
relatórios de 2026-12-23/24 e a introspecção somente leitura do
Supabase de produção de 2026-12-24. Distinção mantida por linha:
evidência documental (arquivo existe), evidência de execução
(relato/validação em produção) e confirmação independente no banco
(objetos conferidos) — só a 149 tem as três registradas aqui; 140–143
têm execução relatada sem pós-checagem objeto a objeto neste livro.
Cabeçalhos desatualizados conhecidos: 128 ("PROPOSTA — NÃO APLICADA") e
149 ("NÃO aplicada por este PR") — ambos anteriores à aplicação e
preservados para o SQL versionado seguir idêntico ao aplicado; em caso
de divergência, este livro prevalece. Lacunas que continuam abertas:
SQL exato da 130 irrecuperável, resíduo de default privileges de
`supabase_admin`, confirmação objeto a objeto de 140–143 e histórico
padrão `supabase_migrations` sem linhas retroativas por decisão deste
livro.

## Ao aplicar qualquer próxima migration

Atualizar a linha correspondente com data, quem aplicou, resultado da
pré-checagem, da aplicação única e da pós-checagem. Sem essa evidência,
a migration continua "não aplicada" neste livro, mesmo com o código em
produção.

## Registro da migration 155 (PR #918; aplicada na janela 151–157 de 2026-12-27)

| Migration | Estado | Aplicação | Evidência/observações |
|---|---|---|---|
| 155 `restaurar_template_anterior_guardando_ultimo_admin` | **Aplicada e verificada, fora do histórico padrão** | SQL Editor manual, janela 2026-12-27 ~18:08–18:31 -03, projeto `rjahjogidyndphdxevom`, pré-voo somente leitura e pós-checagem por migration | Pós: RPC SECURITY DEFINER, authenticated=false, service_role=true. SHA-256 `f3baeed3e1cd5d50afce19b82063573ea25f820e88782a14ec3db97af1a10c00`. **Não reaplicar**; sem linha retroativa |
