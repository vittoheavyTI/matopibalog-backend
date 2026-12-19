// permissionRegistry.js — Catálogo CANÔNICO de permissões V9 (P2).
//
// Fonte única de verdade das capability-keys. Evita strings mágicas espalhadas e
// sinônimos (finance.view vs financeiro.ver). O resolver, o middleware, o seed da
// migration 072 e a UI consomem ESTE catálogo.
//
// Princípios (decisões congeladas P2):
//   * PERMISSION  ≠ ENTITLEMENT ≠ SCOPE ≠ ROLE_TEMPLATE ≠ OVERRIDE ≠ VISIBILITY.
//   * DEFAULT_DENY: ausência de definição = negado.
//   * Só entram chaves USADAS/agendadas de forma clara (não "encher catálogo").
//   * Chaves são estáveis (compat futura Entra ID/App Roles via stable_key do template).
//
// Compat legada: algumas chaves têm um `legacyMenuKey` (as 5 booleans de
// `usuarios.permissoes`) para o dual-read/migration preservar comportamento.

'use strict';

// Categorias canônicas (Section 16 do prompt P2).
const CATEGORIES = Object.freeze({
  company: 'company',
  users: 'users',
  permissions: 'permissions',
  freight: 'freight',
  launch: 'launch',
  documents: 'documents',
  drivers: 'drivers',
  fleet: 'fleet',
  campaign: 'campaign',
  finance_operational: 'finance.operational',
  finance_saas: 'finance.saas',
  reports: 'reports',
  governance: 'governance', // estrutura/ERP/SSO — já existem como PERMISSOES_PORTAL
  partner_network: 'partner_network', // E3.6: rede privada de parceiros
  shipper_portal: 'shipper_portal', // Portal do Embarcador (identidade externa)
  support: 'support', // Tickets/SLA + analista (Lote 7)
  conversations: 'conversations',
});

/**
 * Registry: cada permissão tem
 *   key           — capability-key canônica (imutável)
 *   category      — agrupador para a UI
 *   label         — rótulo pt-BR para a UI
 *   scoped        — se a ação é verificada contra escopo operacional (067)
 *   governance    — se é crítica para governança (último admin)
 *   legacyMenuKey — (opcional) boolean legado de usuarios.permissoes correspondente
 *   entitlementCodigo — (opcional) exige entitlement técnico da empresa (069/060)
 */
const PERMISSIONS = Object.freeze([
  // ── COMPANY ───────────────────────────────────────────────────────────────
  { key: 'company.settings.view', category: CATEGORIES.company, label: 'Ver configurações da empresa', scoped: false, legacyMenuKey: 'configuracoes' },
  { key: 'company.settings.manage', category: CATEGORIES.company, label: 'Gerenciar configurações da empresa', scoped: false },

  // ── USERS ─────────────────────────────────────────────────────────────────
  { key: 'users.view', category: CATEGORIES.users, label: 'Ver usuários', scoped: false, legacyMenuKey: 'usuarios' },
  { key: 'users.manage', category: CATEGORIES.users, label: 'Criar/editar/desativar usuários', scoped: false },

  // ── PERMISSIONS (templates/overrides) ──────────────────────────────────────
  { key: 'permissions.manage', category: CATEGORIES.permissions, label: 'Gerenciar perfis e permissões', scoped: false, governance: true },

  // ── FREIGHT ────────────────────────────────────────────────────────────────
  { key: 'freight.view', category: CATEGORIES.freight, label: 'Ver fretes', scoped: true },
  { key: 'freight.create', category: CATEGORIES.freight, label: 'Criar frete', scoped: true },
  { key: 'freight.manage', category: CATEGORIES.freight, label: 'Editar/gerenciar fretes', scoped: true },
  { key: 'freight.finish', category: CATEGORIES.freight, label: 'Finalizar frete pelo app', scoped: true },

  // ── LAUNCH (despesas / abastecimento / vale) ───────────────────────────────
  { key: 'launch.view', category: CATEGORIES.launch, label: 'Ver lançamentos', scoped: true },
  { key: 'launch.create', category: CATEGORIES.launch, label: 'Criar lançamentos', scoped: true },
  { key: 'launch.approve', category: CATEGORIES.launch, label: 'Aprovar lançamentos', scoped: true },
  { key: 'launch.reject', category: CATEGORIES.launch, label: 'Rejeitar lançamentos', scoped: true },
  { key: 'launch.cancel', category: CATEGORIES.launch, label: 'Cancelar lançamentos', scoped: true },

  // ── DOCUMENTS ──────────────────────────────────────────────────────────────
  { key: 'documents.view', category: CATEGORIES.documents, label: 'Ver documentos', scoped: true },
  { key: 'documents.manage', category: CATEGORIES.documents, label: 'Gerenciar documentos', scoped: true },

  // ── DRIVERS ────────────────────────────────────────────────────────────────
  { key: 'drivers.view', category: CATEGORIES.drivers, label: 'Ver motoristas', scoped: true, legacyMenuKey: 'motoristas' },
  { key: 'drivers.manage', category: CATEGORIES.drivers, label: 'Gerenciar motoristas', scoped: true },

  // ── FLEET (Onda 2) ────────────────────────────────────────────────────────
  { key: 'fleet.view', category: CATEGORIES.fleet, label: 'Ver frota', scoped: true, entitlementCodigo: 'fleet' },
  { key: 'fleet.manage', category: CATEGORIES.fleet, label: 'Gerenciar frota', scoped: true, entitlementCodigo: 'fleet' },
  { key: 'fleet.delete', category: CATEGORIES.fleet, label: 'Cancelar/excluir registros da frota (permissão elevada)', scoped: true, entitlementCodigo: 'fleet', governance: true },
  { key: 'pendencias.sla.manage', category: CATEGORIES.fleet, label: 'Configurar prazos (SLA) da Central de Pendências', scoped: false, entitlementCodigo: 'fleet' },

  // ── OPERATION CAMPAIGN (Onda 3 / Campaign-A) ──────────────────────────────
  { key: 'campaign.view', category: CATEGORIES.campaign, label: 'Ver campanhas de escoamento', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.create', category: CATEGORIES.campaign, label: 'Criar campanhas de escoamento', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.plan', category: CATEGORIES.campaign, label: 'Gerar plano de campanha', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.approve', category: CATEGORIES.campaign, label: 'Aprovar plano de campanha', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.manage', category: CATEGORIES.campaign, label: 'Gerenciar campanhas de escoamento', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.dispatch', category: CATEGORIES.campaign, label: 'Designar/ofertar execução de viagens (Dispatch)', scoped: true, entitlementCodigo: 'operation_campaign' },
  { key: 'campaign.dispatch_respond', category: CATEGORIES.campaign, label: 'Responder a ofertas de despacho recebidas (motorista)', scoped: true, entitlementCodigo: 'operation_campaign' },

  // ── FINANCE OPERACIONAL (do cliente) ───────────────────────────────────────
  { key: 'finance.operational.view', category: CATEGORIES.finance_operational, label: 'Ver financeiro operacional', scoped: true },
  { key: 'finance.operational.manage', category: CATEGORIES.finance_operational, label: 'Gerenciar financeiro operacional', scoped: true },

  // ── FINANCE SaaS (faturas da própria empresa) ──────────────────────────────
  { key: 'finance.saas.view', category: CATEGORIES.finance_saas, label: 'Ver faturas SaaS da empresa', scoped: false },

  // ── FINANCE TRIBUTÁRIO (reforma tributária: perfil, parâmetros, simulador) ─
  { key: 'finance.tax.view', category: CATEGORIES.finance_operational, label: 'Ver tributação da empresa', scoped: false },
  { key: 'finance.tax.manage', category: CATEGORIES.finance_operational, label: 'Gerenciar perfil e parâmetros tributários', scoped: false },

  // ── REPORTS ────────────────────────────────────────────────────────────────
  { key: 'reports.operational.view', category: CATEGORIES.reports, label: 'Relatórios operacionais', scoped: true, legacyMenuKey: 'relatorios' },
  { key: 'reports.financial.view', category: CATEGORIES.reports, label: 'Relatórios financeiros', scoped: true },
  // Auditoria de operadores (quem fez o quê): permissão PRÓPRIA (Lote 2,
  // 2026-12-14) — antes exigia permissions.manage e gerente não acessava.
  // Baseline: Administrador, Gestor e gerentes (estes só módulos
  // operacionais, recorte no controller). Migration 106 seeda os templates.
  { key: 'audit.view', category: CATEGORIES.reports, label: 'Ver auditoria de operadores', scoped: true },

  // ── PARTNER NETWORK (E3.6A) ────────────────────────────────────────────────
  // Rede PRIVADA: quem vê, quem administra o relacionamento, quem compartilha
  // uma lacuna de capacidade e quem responde por um parceiro que também é
  // cliente Matopiba. Nenhuma delas concede acesso financeiro.
  { key: 'partner_network.view', category: CATEGORIES.partner_network, label: 'Ver rede de parceiros', scoped: false, entitlementCodigo: 'partner_network' },
  { key: 'partner_network.manage', category: CATEGORIES.partner_network, label: 'Convidar e revogar parceiros', scoped: false, entitlementCodigo: 'partner_network' },
  { key: 'partner_network.share', category: CATEGORIES.partner_network, label: 'Compartilhar lacuna de capacidade com parceiros', scoped: true, entitlementCodigo: 'partner_network' },
  { key: 'partner_network.respond', category: CATEGORIES.partner_network, label: 'Responder oportunidades recebidas de parceiros', scoped: false, entitlementCodigo: 'partner_network' },

  // ── PORTAL DO EMBARCADOR (política 080/081 + Gestor/Comercial) ─────────────
  { key: 'shipper_portal.manage', category: CATEGORIES.shipper_portal, label: 'Gerenciar embarcadores e convites do portal', scoped: false },
  { key: 'shipper_portal.requests.review', category: CATEGORIES.shipper_portal, label: 'Revisar solicitações de embarcadores', scoped: true },
  { key: 'shipper_portal.documents.share', category: CATEGORIES.shipper_portal, label: 'Compartilhar documentos com embarcadores', scoped: true },

  // ── GOVERNANCE (portal — já existiam em PERMISSOES_PORTAL) ──────────────────
  { key: 'estrutura_operacional.gerenciar', category: CATEGORIES.governance, label: 'Gerenciar estrutura operacional', scoped: false, entitlementCodigo: 'estrutura_operacional' },
  { key: 'integracoes_erp.gerenciar', category: CATEGORIES.governance, label: 'Gerenciar integrações ERP', scoped: false, entitlementCodigo: 'integracoes_erp' },
  { key: 'acesso_corporativo_sso.gerenciar', category: CATEGORIES.governance, label: 'Gerenciar acesso corporativo (SSO)', scoped: false, entitlementCodigo: 'acesso_corporativo_sso' },

  // ── SUPORTE / TICKETS (Lote 7) — analista operacional, sem poderes de dono:
  // sem exclusão, cobrança, segredos, regra de SLA ou permissions.manage.
  { key: 'tickets.view_all', category: CATEGORIES.support, platformOnly: true, label: 'Trabalhar na fila de tickets da plataforma (escopo pelo nível)', scoped: false },
  { key: 'tickets.view_new', category: CATEGORIES.support, platformOnly: true, label: 'Ver e assumir tickets novos sem responsável', scoped: false },
  { key: 'tickets.view_team', category: CATEGORIES.support, platformOnly: true, label: 'Ver tickets de todos os responsáveis da equipe', scoped: false },
  { key: 'tickets.assign', category: CATEGORIES.support, platformOnly: true, label: 'Atribuir/transferir tickets com motivo', scoped: false },
  { key: 'support.ranking.view', category: CATEGORIES.support, platformOnly: true, label: 'Ver ranking de atendimentos sem comentários', scoped: false },
  { key: 'support.feedback.validate', category: CATEGORIES.support, platformOnly: true, label: 'Validar feedbacks de satisfação', scoped: false },
  { key: 'support.team.manage', category: CATEGORIES.support, platformOnly: true, label: 'Criar/desativar Analista Júnior e Pleno de Suporte TI', scoped: false },
  { key: 'tickets.pause_sla', category: CATEGORIES.support, platformOnly: true, label: 'Pausar SLA aguardando cliente (com motivo)', scoped: false },
  { key: 'conversations.view', category: CATEGORIES.conversations, label: 'Ver conversas da empresa', scoped: true, entitlementCodigo: 'conversas_whatsapp' },
  { key: 'conversations.manage', category: CATEGORIES.conversations, label: 'Responder e organizar conversas da empresa', scoped: true, entitlementCodigo: 'conversas_whatsapp' },
  { key: 'conversations.campaigns.manage', category: CATEGORIES.conversations, label: 'Gerenciar campanhas internas de conversas', scoped: false, platformOnly: true },
  { key: 'conversations.support', category: CATEGORIES.conversations, label: 'Conversas de suporte vinculadas a tickets', scoped: false, platformOnly: true },
  { key: 'support.impersonate_audited', category: CATEGORIES.support, platformOnly: true, label: 'Entrar na empresa em modo suporte auditado', scoped: false },
]);

const PERMISSION_KEYS = Object.freeze(PERMISSIONS.map((p) => p.key));
const PERMISSION_BY_KEY = Object.freeze(Object.fromEntries(PERMISSIONS.map((p) => [p.key, p])));
const GOVERNANCE_KEYS = Object.freeze(PERMISSIONS.filter((p) => p.governance).map((p) => p.key));
const SCOPED_KEYS = Object.freeze(PERMISSIONS.filter((p) => p.scoped).map((p) => p.key));
// Chaves da PLATAFORMA (fila de suporte): só o super-admin concede. Gestor da
// empresa com permissions.manage NÃO fabrica analista (simulação 2026-12-15).
const PLATFORM_ONLY_KEYS = Object.freeze(PERMISSIONS.filter((p) => p.platformOnly).map((p) => p.key));

// Visibilidade financeira do motorista (VISIBILITY POLICY — não é permission).
const DRIVER_FINANCIAL_VISIBILITY = Object.freeze({
  COMMISSION_ONLY: 'commission_only',
  COMMISSION_PLUS_BASE: 'commission_plus_base',
  FULL_FREIGHT_FINANCIAL: 'full_freight_financial',
});
const DRIVER_FINANCIAL_VISIBILITY_MODES = Object.freeze(Object.values(DRIVER_FINANCIAL_VISIBILITY));

// stable_keys dos templates baseline (compat futura Entra App Role → template).
const TEMPLATE_KEYS = Object.freeze({
  ADMINISTRADOR: 'administrador',
  GESTOR: 'gestor',
  OPERADOR: 'operador',
  GERENTE_FROTA: 'gerente_frota',
  GERENTE_FILIAL: 'gerente_filial',
  GERENTE_REGIONAL: 'gerente_regional',
  GERENTE_NACIONAL: 'gerente_nacional',
  FINANCEIRO: 'financeiro',
  EMBARCADOR: 'embarcador',
  COMERCIAL: 'comercial',
  MOTORISTA: 'motorista',
  ANALISTA_SUPORTE: 'analista_suporte',
  ANALISTA_JUNIOR_SUPORTE_TI: 'analista_junior_suporte_ti',
  ANALISTA_PLENO_SUPORTE_TI: 'analista_pleno_suporte_ti',
  ANALISTA_SENIOR_GERENTE_SUPORTE_TI: 'analista_senior_gerente_suporte_ti',
});

// Hierarquia de suporte da plataforma (2026-12-17). O template legado
// analista_suporte migra para Pleno na migration 120 e deixa de ser
// atribuível; cliente nunca vê nem atribui estes perfis.
const SUPPORT_TEMPLATE_KEYS = Object.freeze([
  TEMPLATE_KEYS.ANALISTA_SUPORTE,
  TEMPLATE_KEYS.ANALISTA_JUNIOR_SUPORTE_TI,
  TEMPLATE_KEYS.ANALISTA_PLENO_SUPORTE_TI,
  TEMPLATE_KEYS.ANALISTA_SENIOR_GERENTE_SUPORTE_TI,
]);
const SUPPORT_ASSIGNABLE_BY_SENIOR = Object.freeze([
  TEMPLATE_KEYS.ANALISTA_JUNIOR_SUPORTE_TI,
  TEMPLATE_KEYS.ANALISTA_PLENO_SUPORTE_TI,
]);

// Tipos de usuário atualmente suportados pela UI (os demais ficam "preparados").
const UI_ENABLED_TEMPLATE_KEYS = Object.freeze([
  TEMPLATE_KEYS.ADMINISTRADOR,
  TEMPLATE_KEYS.GESTOR,
  TEMPLATE_KEYS.OPERADOR,
  TEMPLATE_KEYS.GERENTE_FROTA,
  TEMPLATE_KEYS.FINANCEIRO,
  TEMPLATE_KEYS.MOTORISTA,
  // Macrofrente páginas por perfil (etapa 1): perfis já existentes passam a
  // ser atribuíveis pela tela; Comercial/Mesa de Frete nasce habilitado.
  TEMPLATE_KEYS.GERENTE_FILIAL,
  TEMPLATE_KEYS.GERENTE_REGIONAL,
  TEMPLATE_KEYS.GERENTE_NACIONAL,
  TEMPLATE_KEYS.EMBARCADOR,
  TEMPLATE_KEYS.COMERCIAL,
  TEMPLATE_KEYS.ANALISTA_JUNIOR_SUPORTE_TI,
  TEMPLATE_KEYS.ANALISTA_PLENO_SUPORTE_TI,
  TEMPLATE_KEYS.ANALISTA_SENIOR_GERENTE_SUPORTE_TI,
]);

// Mapa tipo-legado (usuarios.tipo) → template baseline. Só 'admin'/'motorista'
// existem em produção; o resto fica preparado.
const LEGACY_TIPO_TO_TEMPLATE = Object.freeze({
  admin: TEMPLATE_KEYS.ADMINISTRADOR,
  motorista: TEMPLATE_KEYS.MOTORISTA,
});

// Metadados de exibição dos templates baseline.
const TEMPLATE_META = Object.freeze({
  [TEMPLATE_KEYS.ADMINISTRADOR]: { display_name: 'Administrador', descricao: 'Administra o tenant: usuários, permissões, configurações, operação, relatórios e financeiro.' },
  [TEMPLATE_KEYS.GESTOR]: { display_name: 'Gestor da Empresa', descricao: 'Todas as permissões da empresa (operação, frota, financeiro, usuários e configurações), sem acesso de super-administrador da plataforma nem a outras empresas.' },
  [TEMPLATE_KEYS.OPERADOR]: { display_name: 'Operador', descricao: 'Operação do dia a dia: fretes, documentos e lançamentos. Sem financeiro nem administração.' },
  [TEMPLATE_KEYS.GERENTE_FROTA]: { display_name: 'Gerente de Frota', descricao: 'Gestão operacional da frota no escopo, incluindo aprovação de lançamentos. Sem financeiro por padrão.' },
  [TEMPLATE_KEYS.GERENTE_FILIAL]: { display_name: 'Gerente de Filial', descricao: 'Gestão dentro do escopo da filial. Sem financeiro por padrão.' },
  [TEMPLATE_KEYS.GERENTE_REGIONAL]: { display_name: 'Gerente Regional', descricao: 'Gestão dentro do escopo regional. Sem financeiro por padrão.' },
  [TEMPLATE_KEYS.GERENTE_NACIONAL]: { display_name: 'Gerente Nacional', descricao: 'Gestão no escopo atribuído. Sem financeiro automático.' },
  [TEMPLATE_KEYS.FINANCEIRO]: { display_name: 'Financeiro', descricao: 'Financeiro operacional e relatórios financeiros. Operação administrativa limitada.' },
  [TEMPLATE_KEYS.EMBARCADOR]: { display_name: 'Embarcador', descricao: 'Identidade externa do Portal do Embarcador: acompanha a própria demanda pelo portal, sem acesso ao sistema interno da transportadora.' },
  [TEMPLATE_KEYS.COMERCIAL]: { display_name: 'Comercial / Mesa de Frete', descricao: 'Fecha frete com o embarcador: estima rota/custos na Mesa de Frete e lança o frete para aprovação. Sem administração, usuários ou financeiro por padrão.' },
  [TEMPLATE_KEYS.MOTORISTA]: { display_name: 'Motorista', descricao: 'Acesso ao próprio contexto no app: fretes atribuídos, documentos e lançamentos.' },
  [TEMPLATE_KEYS.ANALISTA_SUPORTE]: { display_name: 'Analista Pleno — Suporte TI (legado)', descricao: 'Perfil legado migrado para Analista Pleno — Suporte TI.' },
  [TEMPLATE_KEYS.ANALISTA_JUNIOR_SUPORTE_TI]: { display_name: 'Analista Júnior — Suporte TI', descricao: 'Somente a própria fila: responde e resolve tickets atribuídos a ele. Sem transferir, ranking ou tickets de outros.' },
  [TEMPLATE_KEYS.ANALISTA_PLENO_SUPORTE_TI]: { display_name: 'Analista Pleno — Suporte TI', descricao: 'Própria fila e tickets novos sem responsável; transfere com motivo e vê ranking sem comentários.' },
  [TEMPLATE_KEYS.ANALISTA_SENIOR_GERENTE_SUPORTE_TI]: { display_name: 'Analista Sênior — Gerente de Suporte TI', descricao: 'Vê todos os responsáveis, atribui/transfere, valida feedbacks, acompanha ranking e cria/desativa Júnior e Pleno. Sem billing, segredos, exclusão ou regra de SLA.' },
});

// Permissões ALLOW por template baseline (default-deny para o que não estiver aqui).
// Estes são BASELINES INICIAIS da empresa — editáveis depois (não são regra global).
const _A = (...keys) => Object.freeze(keys);
const TEMPLATE_BASELINE_ALLOW = Object.freeze({
  [TEMPLATE_KEYS.ADMINISTRADOR]: _A(
    'company.settings.view', 'company.settings.manage',
    'users.view', 'users.manage',
    'permissions.manage',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'finance.operational.view', 'finance.operational.manage',
    'finance.tax.view', 'finance.tax.manage',
    'finance.saas.view',
    'reports.operational.view', 'reports.financial.view', 'audit.view',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar',
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share',
    'conversations.view', 'conversations.manage',
  ),
  [TEMPLATE_KEYS.GESTOR]: _A(
    'company.settings.view', 'company.settings.manage',
    'users.view', 'users.manage',
    'permissions.manage',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'finance.operational.view', 'finance.operational.manage',
    'finance.tax.view', 'finance.tax.manage',
    'finance.saas.view',
    'reports.operational.view', 'reports.financial.view', 'audit.view',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar', 'acesso_corporativo_sso.gerenciar',
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.manage', 'shipper_portal.requests.review', 'shipper_portal.documents.share',
    'conversations.view', 'conversations.manage',
  ),
  [TEMPLATE_KEYS.OPERADOR]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage',
    'launch.view', 'launch.create',
    'documents.view', 'documents.manage',
    'drivers.view',
    'campaign.view', 'campaign.create', 'campaign.plan',
    'reports.operational.view',
  ),
  [TEMPLATE_KEYS.GERENTE_FROTA]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'reports.operational.view', 'audit.view',
    // §43: a rede é operacional, então o Gerente de Frota recebe. O Operador NÃO —
    // fica DEFAULT_DENY e a empresa delega depois, se quiser, pelo template editável.
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.requests.review', 'shipper_portal.documents.share',
  ),
  [TEMPLATE_KEYS.GERENTE_FILIAL]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'reports.operational.view', 'audit.view',
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.requests.review', 'shipper_portal.documents.share',
  ),
  [TEMPLATE_KEYS.GERENTE_REGIONAL]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'reports.operational.view', 'audit.view',
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.requests.review', 'shipper_portal.documents.share',
  ),
  [TEMPLATE_KEYS.GERENTE_NACIONAL]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage', 'freight.finish',
    'launch.view', 'launch.create', 'launch.approve', 'launch.reject', 'launch.cancel',
    'documents.view', 'documents.manage',
    'drivers.view', 'drivers.manage',
    'fleet.view', 'fleet.manage', 'fleet.delete', 'pendencias.sla.manage',
    'campaign.view', 'campaign.create', 'campaign.plan', 'campaign.approve', 'campaign.manage', 'campaign.dispatch',
    'reports.operational.view', 'audit.view',
    'partner_network.view', 'partner_network.manage', 'partner_network.share', 'partner_network.respond',
    'shipper_portal.requests.review', 'shipper_portal.documents.share',
  ),
  [TEMPLATE_KEYS.FINANCEIRO]: _A(
    'company.settings.view',
    'freight.view',
    'launch.view',
    'documents.view',
    // Relatórios financeiros listam motoristas (combobox/PDF): sem
    // drivers.view a tela quebrava com 403 silencioso (Lote 2). Só leitura.
    'drivers.view',
    'finance.operational.view', 'finance.operational.manage',
    'finance.tax.view', 'finance.tax.manage',
    'finance.saas.view',
    'reports.operational.view', 'reports.financial.view',
  ),
  // Embarcador é identidade externa (Portal), não equipe interna: baseline
  // interno VAZIO. freight.view aqui vazava o Gerenciamento de Fretes
  // inteiro da empresa vinculada para um vínculo legado/de teste, pois
  // frete não tem vínculo com embarcador para recortar a própria demanda.
  // O resolver ainda nega tudo por invariante (external_boundary), mesmo
  // se o template no banco/override antigo conceder alguma chave.
  [TEMPLATE_KEYS.EMBARCADOR]: _A(),
  [TEMPLATE_KEYS.COMERCIAL]: _A(
    'company.settings.view',
    'freight.view', 'freight.create', 'freight.manage',
    'documents.view', 'documents.manage',
    'drivers.view',
    'fleet.view',
    'campaign.view', 'campaign.create', 'campaign.plan',
    'finance.operational.view', 'finance.tax.view',
    'reports.operational.view',
    'partner_network.view',
    'shipper_portal.requests.review', 'shipper_portal.documents.share',
  ),
  // Legado = Pleno (usuários existentes migram na 120; baseline igual para
  // não perder acesso se algum ponteiro antigo sobreviver).
  [TEMPLATE_KEYS.ANALISTA_SUPORTE]: _A(
    'tickets.view_all', 'tickets.view_new', 'tickets.assign', 'tickets.pause_sla',
    'support.ranking.view', 'support.impersonate_audited', 'conversations.support',
    'company.settings.view', 'freight.view', 'documents.view', 'drivers.view',
    'reports.operational.view', 'audit.view',
  ),
  [TEMPLATE_KEYS.ANALISTA_JUNIOR_SUPORTE_TI]: _A(
    'tickets.view_all', 'tickets.pause_sla', 'conversations.support',
    'company.settings.view', 'freight.view', 'documents.view', 'drivers.view',
    'reports.operational.view',
  ),
  [TEMPLATE_KEYS.ANALISTA_PLENO_SUPORTE_TI]: _A(
    'tickets.view_all', 'tickets.view_new', 'tickets.assign', 'tickets.pause_sla',
    'support.ranking.view', 'support.impersonate_audited', 'conversations.support',
    'company.settings.view', 'freight.view', 'documents.view', 'drivers.view',
    'reports.operational.view', 'audit.view',
  ),
  [TEMPLATE_KEYS.ANALISTA_SENIOR_GERENTE_SUPORTE_TI]: _A(
    'tickets.view_all', 'tickets.view_new', 'tickets.view_team', 'tickets.assign', 'tickets.pause_sla',
    'support.ranking.view', 'support.feedback.validate', 'support.team.manage',
    'support.impersonate_audited', 'conversations.support',
    'company.settings.view', 'users.view',
    'freight.view', 'documents.view', 'drivers.view',
    'reports.operational.view', 'audit.view',
  ),
  [TEMPLATE_KEYS.MOTORISTA]: _A(
    // Motorista: acesso ao próprio contexto (app). freight.create=false por default;
    // freight.finish default false (existentes migram preservando pode_finalizar_viagem).
    'freight.view',
    'launch.view', 'launch.create',
    'documents.view',
    // Sem legado equivalente (Dispatch V1 é capacidade nova): allow por padrão, senão
    // nenhum motorista consegue responder a uma oferta mesmo com a empresa já habilitada
    // via entitlement operation_campaign. Override por usuário continua disponível.
    'campaign.dispatch_respond',
  ),
});

// Visibilidade financeira default por template (só motorista tem política real).
const TEMPLATE_DEFAULT_FINANCIAL_VISIBILITY = Object.freeze({
  [TEMPLATE_KEYS.MOTORISTA]: DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY,
});

function isValidPermissionKey(key) {
  return Object.prototype.hasOwnProperty.call(PERMISSION_BY_KEY, key);
}

function templateBaselineMap(stableKey) {
  // Retorna { key: true } (allow) para o baseline; ausência = deny.
  const allow = TEMPLATE_BASELINE_ALLOW[stableKey] || [];
  return Object.freeze(Object.fromEntries(allow.map((k) => [k, true])));
}

module.exports = {
  CATEGORIES,
  PERMISSIONS,
  PERMISSION_KEYS,
  PERMISSION_BY_KEY,
  GOVERNANCE_KEYS,
  SCOPED_KEYS,
  PLATFORM_ONLY_KEYS,
  DRIVER_FINANCIAL_VISIBILITY,
  DRIVER_FINANCIAL_VISIBILITY_MODES,
  TEMPLATE_KEYS,
  SUPPORT_TEMPLATE_KEYS,
  SUPPORT_ASSIGNABLE_BY_SENIOR,
  UI_ENABLED_TEMPLATE_KEYS,
  LEGACY_TIPO_TO_TEMPLATE,
  TEMPLATE_META,
  TEMPLATE_BASELINE_ALLOW,
  TEMPLATE_DEFAULT_FINANCIAL_VISIBILITY,
  isValidPermissionKey,
  templateBaselineMap,
};
