const express = require('express');
const router = express.Router();
const reformaTributariaController = require('../controllers/reformaTributariaController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { ensureEffective } = require('../middlewares/requirePermission');

// Reforma Tributária (preparo jan/2027). Permissões próprias
// finance.tax.view/manage (migration 096); fallback pré-migration sem
// lockout: quem já vê o financeiro operacional lê/simula, e quem gerencia
// configurações da empresa salva — sem abrir a tela para perfis sem
// financeiro. Super-admin é authority separada.
function requireAnyPermission(keys) {
  return async function (req, res, next) {
    try {
      if (req.user && req.user.is_super_admin === true) return next();
      const eff = await ensureEffective(req);
      if (eff && eff.permissions && keys.some((k) => eff.permissions[k] === true)) return next();
      return res.status(403).json({ message: 'Permissão insuficiente para esta ação.', permission: keys[0] });
    } catch (err) {
      console.error('[fiscal] erro ao resolver permissão:', err?.message || err);
      return res.status(500).json({ message: 'Erro ao verificar permissão.' });
    }
  };
}

const podeVer = requireAnyPermission(['finance.tax.view', 'finance.operational.view']);
const podeGerenciar = requireAnyPermission(['finance.tax.manage', 'company.settings.manage']);

router.get('/reforma-tributaria', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.obter);
// Só o PUT grava: simular/destaque são cálculo read-only (POST) e seguem
// liberados para consulta mesmo com plano suspenso.
router.put('/reforma-tributaria', verifyToken, verificarEmpresa, verificarPlano, podeGerenciar, reformaTributariaController.salvar);
router.post('/reforma-tributaria/simular', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.simular);
router.post('/reforma-tributaria/destaque-documento', verifyToken, verificarEmpresa, podeVer, reformaTributariaController.destaqueDocumento);

module.exports = router;
