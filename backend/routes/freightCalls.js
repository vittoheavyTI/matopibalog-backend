'use strict';

// Rotas da chamada de frete estilo Uber (migration 129), no padrão de
// dispatch.js: verifyToken + verificarEmpresa + verificarPlano + escopo
// operacional resolvido pelo mesmo serviço canônico.
//
// Permissões (keys existentes — nenhuma permissão nova para não exigir
// backfill de templates): gestor usa freight.create (preview/criar/listar/
// cancelar — quem lança frete chama caminhão); motorista usa freight.view
// (que o template motorista já tem) + identidade do token para ofertas
// próprias e disponibilidade própria (compatibilidade com o app antigo;
// aprovado e ativo já participa, sem toggle).

const express = require('express');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { requirePermission } = require('../middlewares/requirePermission');
const validate = require('../middlewares/validate');
const { resolverEscopoOperacional, escopoTemSelecaoInvalida } = require('../services/operationalScopeService');
const {
  previewFreightCallSchema,
  createFreightCallSchema,
  declineFreightCallOfferSchema,
  disponibilidadeSchema,
  rechamarFreightCallSchema,
  insercaoManualSchema,
} = require('../schemas/freightCalls');
const controller = require('../controllers/freightCallController');

const router = express.Router();

async function resolverEscopoFreightCall(req, res, next) {
  try {
    const scope = await resolverEscopoOperacional(req, { empresaId: req.empresa_id });
    if (scope.mode === 'NO_ACCESS' || scope.mode === 'NO_COMPANY') {
      return res.status(403).json({ message: 'Escopo operacional nao autorizado.', denial: 'scope_denied' });
    }
    if (escopoTemSelecaoInvalida(scope)) {
      return res.status(403).json({ message: 'Unidade operacional selecionada fora do seu escopo.', denial: 'scope_denied' });
    }
    req.operationalScope = scope;
    return next();
  } catch (err) {
    console.error('[freight-calls:operational-scope]', err?.message || err);
    return res.status(500).json({ message: 'Erro ao validar escopo operacional.' });
  }
}

router.use(verifyToken, verificarEmpresa, verificarPlano, resolverEscopoFreightCall);

// Gestor
router.post('/preview', requirePermission('freight.create'), validate(previewFreightCallSchema), controller.preview);
router.post('/', requirePermission('freight.create'), validate(createFreightCallSchema), controller.criar);
router.get('/', requirePermission('freight.create'), controller.listar);
router.post('/:id/cancel', requirePermission('freight.create'), controller.cancelar);
router.post('/:id/rechamar', requirePermission('freight.create'), validate(rechamarFreightCallSchema), controller.rechamar);
router.post('/:id/insercao-manual', requirePermission('freight.create'), validate(insercaoManualSchema), controller.insercaoManual);

// Motorista (identidade do token; rotas literais antes de /:id/cancel não
// colidem porque os métodos/segmentos são distintos, mas a ordem mantém a
// leitura óbvia)
router.get('/my-offers', requirePermission('freight.view'), controller.minhasOfertas);
router.post('/offers/:offerId/accept', requirePermission('freight.view'), controller.aceitarOferta);
router.post('/offers/:offerId/decline', requirePermission('freight.view'), validate(declineFreightCallOfferSchema), controller.recusarOferta);
router.get('/disponibilidade', requirePermission('freight.view'), controller.obterDisponibilidade);
router.put('/disponibilidade', requirePermission('freight.view'), validate(disponibilidadeSchema), controller.atualizarDisponibilidade);

module.exports = router;
