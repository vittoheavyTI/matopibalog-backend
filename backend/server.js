require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const multer = require('multer');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { getAuthConfig } = require('./config/authConfig');

const upload = require('./middlewares/upload');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const fretesRoutes = require('./routes/fretes');
const despesasRoutes = require('./routes/despesas');
const abastecimentosRoutes = require('./routes/abastecimentos');
const valesRoutes = require('./routes/vales');
const dashboardRoutes = require('./routes/dashboard');
const relatoriosRoutes = require('./routes/relatorios');
const configRoutes = require('./routes/config');
const notificacoesRoutes = require('./routes/notificacoes');
const termosRoutes = require('./routes/termos');
const adminTermosRoutes = require('./routes/adminTermos');

const app = express();
const authConfig = getAuthConfig();

// Necessário para o Railway (proxy reverso) — corrige o express-rate-limit
app.set('trust proxy', 1);

// Hardening HTTP básico.
// - Remove o header "x-powered-by: Express" (não revelar a stack).
// - Helmet adiciona headers de segurança (x-content-type-options, hsts, etc.).
app.disable('x-powered-by');

// Content-Security-Policy CONSERVADORA (hardening). Este backend serve o SPA
// (express.static + fallback index.html), então o CSP vale para o painel servido
// AQUI (a Railway). O painel principal em GitHub Pages tem headers próprios e NÃO
// é afetado por este CSP — logo, o "blast radius" de um erro aqui é só o caminho
// de fallback pela Railway.
//
// FONTES LIBERADAS (documentadas — nada além disto):
//   default-src   'self'
//   script-src    'self' 'unsafe-inline'  → o index.html tem um script inline
//                 (redirect de SPA do GitHub Pages). 'unsafe-inline' é necessário
//                 porque um hash é frágil entre builds do Vite. A proteção real
//                 contra EXFILTRAÇÃO de token vem de connect-src/img-src abaixo:
//                 mesmo um script injetado NÃO consegue enviar o token para fora
//                 (fetch/XHR/img só para 'self' + Railway + Supabase).
//   style-src     'self' 'unsafe-inline'  → estilos inline do React + Tailwind.
//   img-src       'self' data: blob: + Supabase (imagens de storage).
//   font-src      'self' data:
//   connect-src   'self' + API Railway + Supabase (fetch/XHR/beacon/ws) — trava
//                 de exfiltração: destino de rede é allowlist.
//   object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'.
const SUPABASE_ORIGIN = (() => {
  try { return new URL(process.env.SUPABASE_URL || 'https://rjahjogidyndphdxevom.supabase.co').origin; }
  catch (_) { return 'https://rjahjogidyndphdxevom.supabase.co'; }
})();
const API_ORIGIN = 'https://matopibalog-backend-production.up.railway.app';
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', SUPABASE_ORIGIN],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", API_ORIGIN, SUPABASE_ORIGIN],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      workerSrc: ["'self'", 'blob:'],
    },
  },
}));

const FRONTEND_URL = process.env.FRONTEND_URL || 'https://matopibalog.com.br';
const allowedOrigins = [
  'https://matopibalog.com.br',
  'http://matopibalog.com.br',
  'http://localhost:5173',
  'http://localhost:4173',
  'http://localhost:3000',
  FRONTEND_URL,
].filter(Boolean);

// Limite geral: 600 req/15min POR USUÁRIO autenticado (fallback por IP).
// Antes era 200/15min por IP — baixo demais para uma SPA autenticada que faz
// polling e para vários usuários atrás do mesmo NAT/IP (todos dividiam o balde
// e estouravam 429 no uso normal). Números: um usuário ativo, com o polling já
// reduzido (sino 30s ≈ 30/15min + uma seção de frete 60s ≈ 15/15min + navegação/
// ações ≈ 100–200/15min), fica ~250/15min no pico. 600/usuário dá folga (~40
// req/min) sem afrouxar o login (limiter próprio por IP) nem virar vetor de abuso
// (conta autenticada é rastreável/bloqueável). Chave em middlewares/rateLimitKey.
const { chaveRateLimit } = require('./middlewares/rateLimitKey');
const { criarRefreshLimiter, criarEmailPublicoLimiter } = require('./middlewares/authRateLimit');
const { attachCorrelationContext } = require('./middlewares/correlationContext');
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: chaveRateLimit,
  message: { message: 'Muitas requisições. Tente novamente em alguns minutos.' },
});

// Limite estrito de login: 10 tentativas/15min por IP (anti brute-force)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { message: 'Muitas tentativas de login. Tente novamente em 15 minutos.' },
});
const refreshLimiter = criarRefreshLimiter();
const emailPublicoLimiter = criarEmailPublicoLimiter();

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error(`Origem bloqueada pelo CORS: ${origin}`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // X-Client-Platform (E1.6A): assinatura de contrato novo do cliente. X-Operational-*:
  // headers de escopo operacional já emitidos pelo web (só quando ORG_SCOPE ativa) —
  // incluídos para o preflight não bloquear quando forem usados.
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Platform', 'X-Request-Id', 'X-Correlation-Id', 'X-Operation-Id', 'X-Causation-Id', 'X-Operational-Group-Id', 'X-Operational-Unit-Id'],
  credentials: true,
}));

// Uploads (foto/comprovante) usam multer/multipart e NÃO passam por aqui,
// então um limite conservador para JSON/urlencoded é seguro e mitiga DoS por payload.
app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { if ((req.originalUrl.startsWith('/fiscal/webhooks/') || req.originalUrl.startsWith('/assinaturas/webhooks/'))) req.rawBody = buf; } }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));
app.use(cookieParser());
app.use(attachCorrelationContext);
// Auditoria global de ações de operador (regra §12): registra toda escrita
// fora de /auth em operator_audit_events, sem bloquear a operação.
app.use(require('./middlewares/operatorAudit').createOperatorAudit());
// Observabilidade Fase 1: 5xx/lentidão viram incidente + alerta (fail-open).
app.use(require('./middlewares/incidentCapture').createIncidentCapture());
// Cache de autoridade (TTL curto): escrita bem-sucedida pode mudar usuário/
// perfil/permissão/entitlement/termo/escopo/sessão — derruba o cache.
app.use(require('./services/permissions/authorityCache').invalidarAutoridadeAposEscrita);

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'UP', timestamp: new Date().toISOString() });
});

// Stream SSE (realtime) montado ANTES do apiLimiter: uma conexão SSE é uma única
// requisição de longa duração e um reconnect não pode ser penalizado pelo balde de
// rate limit. A autenticação/tenant continua garantida pelo próprio router.
app.use('/realtime', require('./routes/realtime'));

app.use(apiLimiter);
app.use('/auth/login', loginLimiter);
app.use(['/auth/refresh', '/auth/mobile/refresh'], refreshLimiter);
app.use(['/auth/esqueceu-senha', '/auth/reenviar-confirmacao'], emailPublicoLimiter);
app.use('/auth', authRoutes);
// /admin/termos e /admin/contrato-modelos ANTES de /admin para o router genérico
// não capturar o prefixo.
app.use('/admin/termos', adminTermosRoutes);
app.use('/admin/contrato-modelos', require('./routes/adminContratoModelos'));
app.use('/admin/diagnostics', require('./routes/diagnostics'));
app.use('/admin/permissions', require('./routes/permissions'));
app.use('/admin', adminRoutes);
app.use('/fleet', require('./routes/fleet'));
app.use('/operation-campaigns', require('./routes/operationCampaigns'));
app.use('/dispatch', require('./routes/dispatch'));
app.use('/freight-calls', require('./routes/freightCalls')); // Chamada de frete estilo Uber (migration 129)
app.use('/fretes', fretesRoutes);
app.use('/integridade', require('./routes/integridade'));
app.use('/despesas', despesasRoutes);
app.use('/abastecimentos', abastecimentosRoutes);
app.use('/vales', valesRoutes);
app.use('/dashboard', dashboardRoutes);
app.use('/relatorios', relatoriosRoutes);
app.use('/torre', require('./routes/torre')); // Lote 6: motor de alertas (ciência/regras)
app.use('/tickets', require('./routes/tickets')); // Lote 7: tickets/SLA
app.use('/conversas', require('./routes/conversas')); // Conversas: QR somente suporte no piloto
app.use('/configuracoes', configRoutes);
app.use('/operacional', require('./routes/operacional'));
app.use('/impressoras', require('./routes/impressoras'));
app.use('/integracoes', require('./routes/integracoes'));
app.use('/assinaturas', require('./routes/assinaturas'));
app.use('/painel-admin', require('./routes/painel-admin'));
app.use('/planos', require('./routes/planos'));
app.use('/contratacao', require('./routes/contratacao'));
app.use('/pagamentos', require('./routes/pagamentos'));
app.use('/notificacoes', notificacoesRoutes);
// Reforma Tributária (preparo jan/2027): perfil fiscal, parâmetros por
// vigência, simulador e destaque CBS/IBS preparado. Sem emissão fiscal —
// gate de homologação/contador continua fechado (migration 096).
app.use('/fiscal', require('./routes/fiscal'));
app.use('/observabilidade', require('./routes/observabilidade'));
// Conector de monitoramento do Jack: chamados/incidentes + atuação auditada
// em algo quebrado (token de serviço fail-closed ou analista/super-admin).
app.use('/monitoramento-jack', require('./routes/monitoramentoJack'));
app.use('/push', require('./routes/push'));
app.use('/termos', termosRoutes);
// Politica de versao do app (MOBILE-M1-008 / D-053) — rota publica read-only, sem
// banco. Serve latest/recommended/minimum + severity ao cliente Flutter.
app.use('/app', require('./routes/appVersion'));
// AI Copilot V1 — assistente operacional read-only, tool-mediated. Default inerte
// (AI_PROVIDER_MODE=disabled); nunca escreve negócio nem acessa DB pelo LLM.
app.use('/ai', require('./routes/ai'));
// Route Intelligence V1 — estimativa de rota read-only, provider-agnostic. Default
// inerte (ROUTE_PROVIDER_MODE=disabled); entrada manual sempre funciona; sem provider real.
app.use('/route-intelligence', require('./routes/routeIntelligence'));
// Mapa vivo das estradas agro (migration 135): relatos do motorista +
// trechos distância/tempo/velocidade derivados da trilha. Sem dado
// comercial; 503 mapa_vivo_schema_missing enquanto a 135 não for aplicada.
app.use('/mapa-vivo', require('./routes/mapaVivo'));
// Contrato do painel (PR #828): GET /estradas/rotas?origem=&destino=
// [&origem_latitude=&origem_longitude=] sobre o mesmo mapa vivo.
app.use('/estradas', require('./routes/estradas'));
// ERP Integration Hub E3.7A — superfície INTERNA, read-only e production-inert.
// Reusa sessão interna + tenant + permissão efetiva; tokens de portais externos
// são recusados por verifyToken antes de qualquer resolução de tenant.
app.use('/erp-hub', require('./routes/erpHub'));
// Portal do Embarcador (E3.5). Duas superfícies deliberadamente separadas:
//   * /portal/embarcador  → EXTERNA. Sessão de portal (token_kind='shipper_portal'),
//     nunca `verificarEmpresa`. A autorização é identidade externa + relacionamento
//     ativo + objeto dentro daquele relacionamento — tenant sozinho não autoriza.
//   * /shipper-inbox      → INTERNA. Sessão da transportadora, tenant, entitlement,
//     permissão efetiva e escopo operacional, como qualquer rota interna.
// As duas nunca compartilham contexto: o token de uma é recusado pela outra.
app.use('/portal/embarcador', require('./routes/shipperPortal'));
app.use('/shipper-inbox', require('./routes/shipperInbox'));

// Rede Privada de Parceiros (E3.6A). Mesma separação em duas superfícies, pela
// mesma razão: uma identidade externa que entrasse no roteador interno herdaria
// o tenant do solicitante via `usuarios.empresa_id`.
//   * /portal/parceiro  → EXTERNA. Sessão de parceiro (token_kind='partner_portal'),
//     NUNCA `verificarEmpresa`. Autoriza identidade externa + relacionamento ativo
//     + share explícito + estado do share.
//   * /rede-parceiros   → INTERNA. Sessão da transportadora, tenant, entitlement,
//     permissão efetiva e escopo, como qualquer rota interna.
// Sem preço, sem adjudicação, sem marketplace: E3.6A compartilha lacuna de
// capacidade e recebe disponibilidade declarada, nada além disso.
app.use('/portal/parceiro', require('./routes/partnerPortal'));
app.use('/rede-parceiros', require('./routes/partnerNetwork'));

// Tratamento de erros de upload (multer). Mapeia tamanho/MIME para respostas
// JSON controladas; erros não relacionados seguem para o próximo handler.
app.use((err, req, res, next) => {
  // Corpo JSON acima de 2mb (ex.: foto do painel grande demais): 413 com
  // mensagem clara, não 500 genérico. O teto da foto em si (1,4 MB
  // decodificado) é do validador — ver services/fotoUrlValidacao.js.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Dados muito grandes. Se enviou uma foto, escolha uma imagem de até 1,4 MB.' });
  }
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: `Arquivo muito grande. Limite: ${upload.MAX_UPLOAD_SIZE_MB} MB.` });
    }
    return res.status(400).json({ message: 'Erro no upload do arquivo.' });
  }
  if (err && err.code === 'INVALID_FILE_TYPE') {
    return res.status(400).json({ message: 'Formato de arquivo não permitido. Use JPEG, PNG ou WebP.' });
  }
  return next(err);
});

// Verificação de trial/inadimplência/suspensão NÃO roda mais aqui (era um
// setInterval em toda instância). Agora é job one-shot determinístico agendado
// por cron externo: node jobs/expirarTrials.js (ver backend/railway.cron.suspensao.toml).

// Erro não tratado de rota: registra incidente e responde 500 em pt-BR,
// nunca derruba o processo nem vaza stack para o cliente.
app.use((err, req, res, next) => {
  console.error('[erro-nao-tratado]', req.method, (req.originalUrl || '').split('?')[0], err && err.message);
  require('./services/observabilidadeService').registrarIncidente({
    kind: 'excecao',
    method: req.method,
    path: (req.originalUrl || req.path || '').split('?')[0],
    statusCode: 500,
    empresaId: req.empresa_id || req.user?.empresa_id || null,
    actorUserId: req.user?.uid || null,
    correlationId: req.correlation?.correlation_id || null,
    message: err && err.message,
  }).catch(() => {});
  if (res.headersSent) return next(err);
  return res.status(500).json({ message: 'Erro interno. A equipe foi avisada pelo painel de saúde da operação.' });
});

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err && err.message);
  require('./services/observabilidadeService').registrarIncidente({
    kind: 'excecao', source: 'processo', statusCode: 500,
    message: `unhandledRejection: ${err && err.message}`,
  }).catch(() => {});
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.message);
  require('./services/observabilidadeService').registrarIncidente({
    kind: 'excecao', source: 'processo', statusCode: 500,
    message: `uncaughtException: ${err && err.message}`,
  }).catch(() => {}).finally(() => process.exit(1));
});

// Rota de API desconhecida responde JSON pt-BR (contrato da API), nunca a
// página HTML de erro do Express nem o index.html do SPA — o painel lê
// `message` e o operador precisa de erro dizível (§26). GET de navegação
// fora dos prefixos de API segue para o fallback do SPA abaixo.
const PREFIXOS_API = ['/auth', '/admin', '/fleet', '/operation-campaigns', '/dispatch', '/freight-calls',
  '/fretes', '/despesas', '/abastecimentos', '/vales', '/dashboard', '/relatorios',
  '/configuracoes', '/operacional', '/impressoras', '/integracoes', '/painel-admin',
  '/planos', '/contratacao', '/pagamentos', '/notificacoes', '/fiscal',
  '/observabilidade', '/monitoramento-jack', '/push', '/termos', '/app', '/ai', '/route-intelligence', '/mapa-vivo', '/estradas',
  '/erp-hub', '/portal', '/shipper-inbox', '/rede-parceiros', '/realtime', '/health', '/tickets', '/conversas'];
app.use((req, res, next) => {
  const caminho = req.path || '';
  const ehApi = PREFIXOS_API.some((p) => caminho === p || caminho.startsWith(`${p}/`));
  if (ehApi || req.method !== 'GET') {
    return res.status(404).json({ message: 'Rota não encontrada.' });
  }
  return next();
});

const path = require('path');
const fs = require('fs');
const distIndex = path.join(__dirname, '..', 'painel_web', 'dist', 'index.html');
// No Railway (domínio da API) o dist do painel não existe: sem esta guarda o
// GET desconhecido caía no HTML de erro em inglês do Express.
if (fs.existsSync(distIndex)) {
  app.use(express.static(path.join(__dirname, '..', 'painel_web', 'dist')));
  app.get('*', (req, res) => {
    res.sendFile(distIndex);
  });
} else {
  app.use((req, res) => res.status(404).json({ message: 'Rota não encontrada.' }));
}

const PORT = process.env.PORT || 3000;
// PR-C: runner do outbox de billing ligado ao boot, DESLIGADO por padrão
// (BILLING_OUTBOX_ENABLED). Gate fechado/config inválida/provider recusado
// não derrubam o servidor; sandbox só com prova inequívoca (ver
// services/billing/billingRunnerBootstrap.js). Produção não é ligada aqui.
let billingOutboxRunner = { ativo: false, parar: () => {} };
const servidor = app.listen(PORT, () => {
  console.log('[auth] config', authConfig.summary());
  console.log(`🚀 Servidor Matopiba Log rodando na porta ${PORT}`);
  try {
    billingOutboxRunner = require('./services/billing/billingRunnerBootstrap').iniciarBillingOutboxRunner();
  } catch (e) {
    console.error('[billing-outbox] bootstrap', e && e.message);
  }
  // QR de suporte: so reconecta se ja houver sessao registrada. Nunca gera
  // QR nem conecta numero novo no boot; cliente/campanha seguem bloqueados.
  require('./services/conversasQr').runtime.iniciarSeSessaoExistente()
    .catch((e) => console.error('[conversas-qr] boot', e && e.message));
});

let encerrando = false;
for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.on(sinal, () => {
    if (encerrando) return;
    encerrando = true;
    try { billingOutboxRunner.parar(); } catch { /* noop */ }
    const limite = setTimeout(() => process.exit(0), 10000);
    limite.unref?.();
    require('./services/conversasQr').runtime.desconectar({ apagarSessao: false })
      .catch(() => {})
      .finally(() => servidor.close(() => process.exit(0)));
  });
}
