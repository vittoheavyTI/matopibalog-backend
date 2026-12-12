const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const dashboardLayoutController = require('../controllers/dashboardLayoutController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { requirePermission } = require('../middlewares/requirePermission');
const { verificarPlano } = require('../middlewares/verificarPlano');

// P2 — /dashboard/summary é o RESUMO FINANCEIRO (faturamento/comissão/despesas/
// saldo). Passa a exigir finance.operational.view: o dashboard operacional não
// expõe financeiro a quem não tem a permission. Admin tem via template; super-admin
// é authority separada.
router.get('/summary', verifyToken, verificarEmpresa, verificarPlano, requirePermission('finance.operational.view'), dashboardController.getSummary);

// Layout do Dashboard editável (migration 095): pessoal segue a conta;
// modelo da empresa é o padrão da equipe e exige company.settings.manage
// (Administrador/Gestor/super-admin). Leitura devolve o efetivo já resolvido.
router.get('/layout', verifyToken, verificarEmpresa, dashboardLayoutController.obterLayout);
router.put('/layout/pessoal', verifyToken, verificarEmpresa, dashboardLayoutController.salvarPessoal);
router.delete('/layout/pessoal', verifyToken, verificarEmpresa, dashboardLayoutController.removerPessoal);
router.put('/layout/empresa', verifyToken, verificarEmpresa, requirePermission('company.settings.manage'), dashboardLayoutController.salvarEmpresa);
router.delete('/layout/empresa', verifyToken, verificarEmpresa, requirePermission('company.settings.manage'), dashboardLayoutController.removerEmpresa);

module.exports = router;
