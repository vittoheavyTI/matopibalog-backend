const express = require('express');
const router = express.Router();
const operacionalController = require('../controllers/operacionalController');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { verificarPlano } = require('../middlewares/verificarPlano');
const { requirePermission } = require('../middlewares/requirePermission');
const supabase = require('../config/supabase');
const { carregarPortalGovernanca } = require('../services/portalGovernanceService');

// P2.10 — Estrutura Operacional deixa de usar coarse isAdmin. Autoridade em camadas:
//   1) ENTITLEMENT da empresa (check detalhado abaixo, com 403 informativo);
//   2) PERMISSÃO EFETIVA estrutura_operacional.gerenciar (delegável por template/override;
//      o resolver também nega se o entitlement estiver ausente — defesa em profundidade).
// verificarPlano: escrita bloqueada em conta suspensa/expirada/pré-ativação
// v2; leitura (GET) e super-admin passam — mesmo gate das demais escritas.
router.use(verifyToken, verificarEmpresa, verificarPlano);

router.use(async (req, res, next) => {
  if (req.user?.is_super_admin === true) return next();
  try {
    const governanca = await carregarPortalGovernanca(supabase, {
      empresaId: req.empresa_id,
      usuarioId: req.user?.uid,
      user: {
        ...req.user,
        tipo: req.user?.role || req.user?.tipo,
        permissoes: req.user?._permissoes || null,
        usuario_carregado: req.user?._empresa_autoritativa === true,
      },
    });
    const estrutura = governanca.entitlements?.estrutura_operacional;
    if (estrutura?.permitido === true) {
      req.portalGovernanca = governanca;
      return next();
    }
    return res.status(403).json({
      message: 'Estrutura Operacional não está liberada para o plano ou perfil atual.',
      entitlement: estrutura || null,
    });
  } catch (err) {
    console.error('[operacional:portal-governanca]', err.message || err);
    return res.status(500).json({ message: 'Erro ao validar acesso à Estrutura Operacional.' });
  }
});

// Capability efetiva (delegação): administrador tem por template; empresa pode delegar.
router.use(requirePermission('estrutura_operacional.gerenciar'));

router.get('/contexto', operacionalController.getContexto);

router.get('/grupos', operacionalController.listarGrupos);
router.post('/grupos', operacionalController.criarGrupo);
router.patch('/grupos/:id', operacionalController.atualizarGrupo);
router.post('/grupos/:id/empresas', operacionalController.vincularEmpresaGrupo);
router.get('/grupos/:id/memberships', operacionalController.listarGrupoMemberships);
router.post('/grupos/:id/memberships', operacionalController.criarGrupoMembership);

router.get('/unidades', operacionalController.listarUnidades);
router.post('/unidades', operacionalController.criarUnidade);
router.patch('/unidades/:id', operacionalController.atualizarUnidade);

router.get('/regioes', operacionalController.listarRegioes);
router.post('/regioes', operacionalController.criarRegiao);
router.patch('/regioes/:id', operacionalController.atualizarRegiao);
router.put('/regioes/:id/unidades', operacionalController.definirUnidadesRegiao);

router.get('/memberships', operacionalController.listarMemberships);
router.post('/memberships', operacionalController.criarMembership);
router.patch('/memberships/:id', operacionalController.atualizarMembership);
router.patch('/memberships/:id/revogar', operacionalController.revogarMembership);

router.get('/centros-custo', operacionalController.listarCentrosCusto);
router.post('/centros-custo', operacionalController.criarCentroCusto);
router.patch('/centros-custo/:id', operacionalController.atualizarCentroCusto);
router.get('/setup', operacionalController.getSetup);

router.post('/enforcement', operacionalController.ativarEnforcement);

module.exports = router;
