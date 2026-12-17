const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const dashboardLayoutController = require('../controllers/dashboardLayoutController');
const dashboardMetricasController = require('../controllers/dashboardMetricasController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { requirePermission } = require('../middlewares/requirePermission');
const { verificarPlano } = require('../middlewares/verificarPlano');

// P2 — /dashboard/summary é o RESUMO FINANCEIRO (faturamento/comissão/despesas/
// saldo). Passa a exigir finance.operational.view: o dashboard operacional não
// expõe financeiro a quem não tem a permission. Admin tem via template; super-admin
// é authority separada.
router.get('/summary', verifyToken, verificarEmpresa, verificarPlano, requirePermission('finance.operational.view'), dashboardController.getSummary);

// Layout do Dashboard editável (migration 095): "Meu painel" e a edição
// são só do super-admin e dos Analistas (tickets.view_all) — cliente não
// vê nem edita (decisão de Jordão, 2026-12-14). requirePermission deixa o
// super-admin passar; analista entra pela chave da fila de tickets.
router.get('/layout', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardLayoutController.obterLayout);
// Números dos cards do Meu painel: mesma audiência do layout (super-admin
// e analistas), escopo da fila de tickets + operação no controller.
router.get('/metricas-painel', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardMetricasController.obterMetricas);
router.put('/layout/pessoal', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardLayoutController.salvarPessoal);
router.delete('/layout/pessoal', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardLayoutController.removerPessoal);
router.put('/layout/empresa', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardLayoutController.salvarEmpresa);
router.delete('/layout/empresa', verifyToken, verificarEmpresa, requirePermission('tickets.view_all'), dashboardLayoutController.removerEmpresa);

module.exports = router;
