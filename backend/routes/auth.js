const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { verifyToken } = require('../middlewares/auth');
const validate = require('../middlewares/validate');
const upload = require('../middlewares/upload');
const { loginSchema, registerSchema, esqueceuSenhaSchema, confirmarOtpSchema, resetSenhaSchema, registerEmpresaSchema, validarCodigoMotoristaSchema, reivindicarMotoristaSchema } = require('../schemas/auth');
const rateLimit = require('express-rate-limit');
const { getAuthRuntime } = require('../services/auth/authRuntime');
const { criarAuthSessionController } = require('../controllers/authSessionController');

let authSessionControllerMemo = null;

function sec1Controller() {
  const { cfg, sessionService } = getAuthRuntime();
  if (!cfg.sessionsEnabled || !sessionService) return null;
  if (!authSessionControllerMemo) {
    authSessionControllerMemo = criarAuthSessionController({ sessionService, cfg });
  }
  return authSessionControllerMemo;
}

function exigirSec1(req, res, next) {
  const ctrl = sec1Controller();
  if (!ctrl) return res.status(404).json({ message: 'Sessões SEC-1 não habilitadas.' });
  req.authSessionController = ctrl;
  return next();
}

function temToken(req) {
  const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
  return !!((req.cookies && req.cookies.token) || (typeof auth === 'string' && auth.startsWith('Bearer ')));
}

function logoutSec1OuLegado(req, res, next) {
  const ctrl = sec1Controller();
  if (!ctrl) return authController.logout(req, res);
  if (!temToken(req)) return ctrl.logout(req, res);
  return verifyToken(req, res, () => ctrl.logout(req, res));
}

router.post('/register', validate(registerSchema), authController.register);
router.post('/login', validate(loginSchema), authController.login);
router.post('/refresh', exigirSec1, (req, res) => req.authSessionController.refreshWeb(req, res));
router.post('/mobile/refresh', exigirSec1, (req, res) => req.authSessionController.refreshMobile(req, res));
router.post('/logout', logoutSec1OuLegado);
router.post('/logout-all', exigirSec1, verifyToken, (req, res) => req.authSessionController.logoutAll(req, res));
router.get('/sessions', exigirSec1, verifyToken, (req, res) => req.authSessionController.listSessions(req, res));
router.delete('/sessions/:id', exigirSec1, verifyToken, (req, res) => req.authSessionController.revokeSession(req, res));
router.get('/me', verifyToken, authController.getMe);
router.get('/server-time', verifyToken, authController.getServerTime);
router.patch('/me', verifyToken, authController.updateMe);
router.post('/me/foto', verifyToken, upload.single('foto'), authController.uploadFotoPerfil);
router.post('/esqueceu-senha', validate(esqueceuSenhaSchema), authController.esqueceuSenha);
router.post('/reenviar-confirmacao', validate(esqueceuSenhaSchema), authController.reenviarConfirmacao);
const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true, message: { message: 'Muitas tentativas. Tente novamente em 15 minutos.' } });
router.post('/confirmacao-otp/enviar', otpLimiter, validate(esqueceuSenhaSchema), authController.enviarCodigoConfirmacao);
router.post('/confirmacao-otp/verificar', otpLimiter, validate(confirmarOtpSchema), authController.verificarCodigoConfirmacao);
router.post('/trocar-senha', verifyToken, validate(resetSenhaSchema), authController.trocarSenha);
router.post('/register-empresa', validate(registerEmpresaSchema), authController.registerEmpresa);

// Código da empresa é credencial de vínculo: limite estrito por IP nas duas
// etapas (validar/reivindicar), contando só falhas — força bruta e
// enumeração do código ficam inviáveis sem punir o uso legítimo.
const codigoMotoristaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { message: 'Muitas tentativas com código da empresa. Tente novamente em 15 minutos.' },
});
router.post('/motorista/codigo', codigoMotoristaLimiter, validate(validarCodigoMotoristaSchema), authController.validarCodigoMotorista);
router.post('/motorista/reivindicar', codigoMotoristaLimiter, validate(reivindicarMotoristaSchema), authController.reivindicarMotorista);

module.exports = router;
