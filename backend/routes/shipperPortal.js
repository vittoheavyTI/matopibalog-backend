'use strict';

// Rotas EXTERNAS do Portal do Embarcador. Namespace próprio (§13):
// `/portal/embarcador` — deliberadamente fora de qualquer prefixo usado pelo
// sistema interno, para que nenhum middleware de tenant interno seja alcançado
// por engano.
//
// Autorização aqui NÃO usa `verifyToken`/`verificarEmpresa`. Usa
// `verifyPortalToken` (que recusa token interno) + a fronteira do
// `shipperBoundaryService` (que recusa qualquer objeto fora do relacionamento
// ativo). Tenant sozinho nunca autoriza nada neste arquivo.

const express = require('express');
const rateLimit = require('express-rate-limit');
const supabase = require('../config/supabase');
const { verifyPortalToken } = require('../middlewares/shipperPortalAuth');
const uploadDocumento = require('../middlewares/uploadDocumento');
const onboarding = require('../services/shipperPortal/shipperOnboardingService');
const requests = require('../services/shipperPortal/shipperRequestService');
const tracking = require('../services/shipperPortal/shipperTrackingService');
const documentos = require('../services/shipperPortal/shipperDocumentService');
const { confirmarEstadoPortal } = require('../services/shipperPortal/shipperBoundaryService');
const identity = require('../services/shipperPortal/shipperIdentityService');
const buscaLocais = require('../services/mapaVivo/buscaLocais');
const { validarParamId } = require('../utils/idUuid');

const router = express.Router();
// id 'None'/malformado → 400 na borda, nunca 22P02/500 no banco.
router.param('id', validarParamId);

// Tratamento único de erro do domínio: o serviço decide status/código/mensagem
// em pt-BR acionável; a rota só transporta. Erro inesperado nunca vaza detalhe.
function responder(res, promessa) {
  return promessa.then(
    (payload) => res.json(payload),
    (err) => {
      const status = err?.status || 500;
      if (status >= 500) {
        console.error('[shipperPortal]', err?.code || 'erro', err?.message || err);
      }
      const corpo = {
        message: status >= 500
          ? 'Não foi possível concluir a operação agora. Tente novamente em instantes.'
          : (err?.message || 'Não foi possível concluir a operação.'),
        code: err?.code || 'shipper_portal_error',
      };
      // B5: protocolo de reconciliação é citável e não carrega id
      // interno; details genérico continua fora da resposta.
      if (err?.details?.protocolo_compensacao) {
        corpo.protocolo_compensacao = err.details.protocolo_compensacao;
        if (status >= 500) {
          corpo.message += ` Se o problema persistir, contate o suporte citando o protocolo ${corpo.protocolo_compensacao}.`;
        }
      }
      return res.status(status).json(corpo);
    },
  );
}

// Limite nas superfícies não autenticadas (§102): login, ativação e leitura de
// convite são os pontos onde um token/senha pode ser adivinhado por força bruta.
const limiteSensivel = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' },
});

// ---- público (sem sessão de portal) --------------------------------------

router.get('/convite', limiteSensivel, (req, res) =>
  responder(res, onboarding.previewConvite(supabase, { token: req.query.token })));

router.post('/convite/ativar', limiteSensivel, (req, res) =>
  responder(res, onboarding.ativarConvite(supabase, {
    token: req.body?.token, senha: req.body?.senha, nome: req.body?.nome,
  })));

router.post('/login', limiteSensivel, (req, res) =>
  responder(res, onboarding.login(supabase, { email: req.body?.email, senha: req.body?.senha })));

// ---- autenticado ---------------------------------------------------------

router.use(verifyPortalToken);

// Relê estado/revogação no banco a cada requisição autenticada: usuário ou
// organização desativados, relacionamento revogado ou claim de organização
// divergente encerram o acesso já nesta requisição (não só no fim do JWT).
router.use((req, res, next) => {
  confirmarEstadoPortal(supabase, {
    portalUserId: req.portalUser.id,
    shipperOrgId: req.portalUser.shipper_org_id,
  }).then(async () => {
    // Revogação de sessão: logout no servidor/troca de senha avançam a época;
    // token de época antiga morre aqui, sem esperar as 8h do JWT.
    const epochAtual = await identity.lerEpochSessao(supabase, req.portalUser.id);
    if ((req.portalUser.session_epoch || 0) !== epochAtual) {
      const err = new Error('Sua sessão foi encerrada. Entre novamente.');
      err.status = 401; err.code = 'portal_session_revoked';
      throw err;
    }
    return next();
  }).catch((err) => {
    const status = err?.status || 500;
    if (status >= 500) console.error('[shipperPortal:estado]', err?.code || 'erro', err?.message || err);
    return res.status(status).json({
      message: status >= 500
        ? 'Não foi possível concluir a operação agora. Tente novamente em instantes.'
        : (err?.message || 'Acesso ao portal não autorizado.'),
      code: err?.code || 'shipper_portal_error',
    });
  });
});

router.get('/contexto', (req, res) =>
  responder(res, onboarding.contextoAtual(supabase, { portalUserId: req.portalUser.id })));

// Sessão igual ao painel: logout revoga no servidor, renovação deslizante e
// troca de senha revogando as outras sessões.
router.post('/logout', (req, res) =>
  responder(res, onboarding.logout(supabase, { portalUserId: req.portalUser.id })));

router.post('/sessao/renovar', (req, res) =>
  responder(res, onboarding.renovarSessao(supabase, { portalUserId: req.portalUser.id })));

router.post('/trocar-senha', limiteSensivel, (req, res) =>
  responder(res, onboarding.trocarSenha(supabase, {
    portalUserId: req.portalUser.id,
    senhaAtual: req.body?.senha_atual, senhaNova: req.body?.senha_nova,
  })));

router.get('/notificacoes', (req, res) =>
  responder(res, tracking.listarNotificacoes(supabase, {
    portalUserId: req.portalUser.id, relationshipId: req.query.relationship_id || null,
  })));

router.get('/pendencias', (req, res) =>
  responder(res, tracking.listarPendencias(supabase, {
    portalUserId: req.portalUser.id, relationshipId: req.query.relationship_id || null,
  })));

router.get('/locais', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 3) return res.json({ locais: [], fonte: null });
  try { return res.json(await buscaLocais.buscarLocais(q)); }
  catch { return res.json({ locais: [], fonte: null, indisponivel: true }); }
});

router.get('/inicio', (req, res) =>
  responder(res, tracking.resumoInicio(supabase, {
    portalUserId: req.portalUser.id, relationshipId: req.query.relationship_id || null,
  })));

// Solicitações
router.get('/solicitacoes', (req, res) =>
  responder(res, requests.listarMinhasSolicitacoes(supabase, { portalUserId: req.portalUser.id })));

router.post('/solicitacoes', (req, res) =>
  responder(res, requests.criarSolicitacao(supabase, { portalUserId: req.portalUser.id, body: req.body })));

router.get('/solicitacoes/:id', (req, res) =>
  responder(res, requests.obterMinhaSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id,
  })));

router.get('/solicitacoes/:id/historico', (req, res) =>
  responder(res, requests.historicoDaSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id,
  })));

// Correção após pedido de ajustes.
router.post('/solicitacoes/:id/revisar', (req, res) =>
  responder(res, requests.revisarSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id, body: req.body,
  })));

router.post('/solicitacoes/:id/cancelar', (req, res) =>
  responder(res, requests.cancelarSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id, motivo: req.body?.motivo,
  })));

// Acompanhamento
router.get('/operacoes', (req, res) =>
  responder(res, tracking.listarMinhasOperacoes(supabase, {
    portalUserId: req.portalUser.id, relationshipId: req.query.relationship_id || null,
  })));

router.get('/operacoes/:id', (req, res) =>
  responder(res, tracking.obterMinhaOperacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id,
  })));

// Documentos
// Lista agregada, para a aba "Documentos": todos os arquivos de todos os
// pedidos do embarcador. Mesma fronteira das demais leituras — aplicada no
// serviço, nunca pelo cliente.
router.get('/documentos', (req, res) =>
  responder(res, documentos.listarTodosOsDocumentos(supabase, {
    portalUserId: req.portalUser.id, relationshipId: req.query.relationship_id || null,
  })));

router.get('/solicitacoes/:id/documentos', (req, res) =>
  responder(res, documentos.listarDocumentosDaSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id,
  })));

router.post('/solicitacoes/:id/documentos', uploadDocumento.single('arquivo'), (req, res) =>
  responder(res, documentos.enviarDocumentoDaSolicitacao(supabase, {
    portalUserId: req.portalUser.id, requestId: req.params.id, arquivo: req.file, body: req.body,
  })));

// URL assinada. `tipo=MEU` para documento enviado pelo próprio embarcador;
// qualquer outro valor trata como compartilhamento da transportadora. A
// verificação de fronteira acontece dentro do serviço, antes de assinar.
router.get('/documentos/:id/url', (req, res) =>
  responder(res, documentos.urlAssinadaParaEmbarcador(supabase, {
    portalUserId: req.portalUser.id, documentoId: req.params.id, tipo: req.query.tipo,
    relationshipId: req.query.relationship_id || null,
  })));

module.exports = router;
