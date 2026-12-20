'use strict';

// Mapa vivo das estradas agro (migration 135).
// Autenticado (motorista no app e usuário interno no painel consultam o
// mesmo mapa coletivo). Sem permissão de frete: o dado é da estrada,
// não da empresa — nenhuma resposta carrega empresa/cliente/valor.

const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const validate = require('../middlewares/validate');
const { registrarRelatoSchema } = require('../schemas/mapaVivo');
const mapaVivoController = require('../controllers/mapaVivoController');

router.use(verifyToken, verificarEmpresa);

router.post('/relatos', validate(registrarRelatoSchema), mapaVivoController.registrarRelato);
router.get('/condicoes', mapaVivoController.consultarCondicoes);
router.get('/alertas', mapaVivoController.consultarAlertas);
router.get('/rotas', mapaVivoController.consultarRota);

module.exports = router;
