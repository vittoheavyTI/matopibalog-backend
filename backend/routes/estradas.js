'use strict';

// GET /estradas/rotas?origem=&destino=[&origem_latitude=&origem_longitude=]
// Contrato exato consumido pelo painel (Mesa/criação de frete, PR #828):
// { rotas: [{ id, nome, distancia_km, tempo_min, velocidade_media_kmh,
//             condicoes: [{ tipo, descricao, trecho, severidade }],
//             alertas: [...] }],
//   alertas: [...], fonte, atualizado_em }
// Fonte: relatos de motoristas + trechos do mapa vivo (migration 135).
// Sem dado comercial; vazio honesto quando não há relato/coordenada.

const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const mapaVivoController = require('../controllers/mapaVivoController');

router.use(verifyToken, verificarEmpresa);

router.get('/rotas', mapaVivoController.consultarEstradasRotas);
router.get('/locais', mapaVivoController.buscarLocais);
router.get('/trecho', mapaVivoController.buscarTrecho);

module.exports = router;
