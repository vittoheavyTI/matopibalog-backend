'use strict';

// Mapa vivo das estradas agro — controller.
// POST /mapa-vivo/relatos   relato do motorista (com frete_id opcional da
//                           viagem ativa; a trilha desse frete alimenta os
//                           trechos distância/tempo/velocidade)
// GET  /mapa-vivo/condicoes condições + alertas + trechos num raio
// GET  /mapa-vivo/alertas   só os alertas vigentes num raio
// GET  /mapa-vivo/rotas     condições/alertas/trechos no corredor
//                           origem->destino + estimativa de tempo real
// Nenhuma resposta carrega empresa, cliente, frete ou valor.

const supabase = require('../config/supabase');
const { criarMapaVivoService, MapaVivoError } = require('../services/mapaVivo/mapaVivoService');
const {
  consultaRaioSchema, consultaRotaSchema, estradasRotasSchema, buscaLocaisSchema, trechoSchema,
} = require('../schemas/mapaVivo');
const { buscaLocais } = require('../services/mapaVivo/buscaLocais');

const service = criarMapaVivoService(supabase);
const STATUS_VIAGEM_ATIVA = ['ativo', 'em_viagem', 'em_andamento'];

const responderErro = (req, res, err) => {
  if (err instanceof MapaVivoError) {
    return res.status(err.status).json({ message: err.message, code: err.code });
  }
  console.error('[mapa-vivo] falhou', {
    correlation_id: req.correlation?.correlation_id,
    status: 500,
  });
  return res.status(500).json({ message: 'Não foi possível acessar o mapa vivo agora.' });
};

const registrarRelato = async (req, res) => {
  const { tipo, latitude, longitude, observacao, frete_id: freteId } = req.body;
  try {
    // Com frete_id, o relato é "durante a viagem": só o motorista dono de
    // viagem ativa — e é a trilha desse frete que ensina os trechos.
    if (freteId) {
      const { data: frete, error } = await supabase
        .from('fretes')
        .select('id, motorista_id, status')
        .eq('id', freteId)
        .maybeSingle();
      if (error) throw error;
      if (!frete || frete.motorista_id !== req.user.uid) {
        return res.status(404).json({ message: 'Viagem não encontrada.' });
      }
      if (!STATUS_VIAGEM_ATIVA.includes(String(frete.status || '').toLowerCase())) {
        return res.status(409).json({ message: 'Relato de estrada é durante a viagem ativa.' });
      }
    }
    const resultado = await service.registrarRelato({
      motoristaId: req.user.uid,
      tipo,
      latitude,
      longitude,
      observacao,
      freteId: freteId || null,
    });
    return res.status(resultado.duplicado ? 200 : 201).json(resultado);
  } catch (err) {
    return responderErro(req, res, err);
  }
};

const parseRaio = (req, res) => {
  const parsed = consultaRaioSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ message: 'Informe latitude e longitude válidas (raio_km opcional, 1 a 200).' });
    return null;
  }
  return parsed.data;
};

const consultarCondicoes = async (req, res) => {
  const query = parseRaio(req, res);
  if (!query) return undefined;
  try {
    const resultado = await service.consultarRaio({
      latitude: query.latitude,
      longitude: query.longitude,
      raioKm: query.raio_km || 25,
    });
    return res.json(resultado);
  } catch (err) {
    return responderErro(req, res, err);
  }
};

const consultarAlertas = async (req, res) => {
  const query = parseRaio(req, res);
  if (!query) return undefined;
  try {
    const resultado = await service.consultarRaio({
      latitude: query.latitude,
      longitude: query.longitude,
      raioKm: query.raio_km || 25,
    });
    return res.json({
      centro: resultado.centro,
      raio_km: resultado.raio_km,
      alertas: resultado.alertas,
      pontos_apoio: resultado.pontos_apoio,
    });
  } catch (err) {
    return responderErro(req, res, err);
  }
};

const consultarRota = async (req, res) => {
  const parsed = consultaRotaSchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Informe origem_latitude/origem_longitude e destino_latitude/destino_longitude válidas.',
    });
  }
  const q = parsed.data;
  try {
    const resultado = await service.consultarRota({
      origem: { latitude: q.origem_latitude, longitude: q.origem_longitude },
      destino: { latitude: q.destino_latitude, longitude: q.destino_longitude },
      corredorKm: q.corredor_km || 15,
    });
    return res.json(resultado);
  } catch (err) {
    return responderErro(req, res, err);
  }
};

// GET /estradas/rotas — contrato exato consumido pelo painel (PR #828).
const consultarEstradasRotas = async (req, res) => {
  const parsed = estradasRotasSchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Informe origem e destino.' });
  }
  const q = parsed.data;
  const ponto = (lat, lng) => (lat !== undefined && lng !== undefined
    ? { latitude: lat, longitude: lng }
    : null);
  try {
    const resultado = await service.consultarEstradasRotas({
      origem: q.origem,
      destino: q.destino,
      origemCoords: ponto(q.origem_latitude, q.origem_longitude),
      destinoCoords: ponto(q.destino_latitude, q.destino_longitude),
    });
    return res.json(resultado);
  } catch (err) {
    return responderErro(req, res, err);
  }
};

// GET /estradas/locais?q= — autocomplete por nome (Photon/OSM, cache).
const buscarLocais = async (req, res) => {
  const parsed = buscaLocaisSchema.safeParse(req.query);
  if (!parsed.success) return res.json({ locais: [], fonte: null });
  try {
    return res.json(await buscaLocais.buscarLocais(parsed.data.q));
  } catch (err) {
    console.error('[mapa-vivo] busca de locais falhou', { correlation_id: req.correlation?.correlation_id });
    return res.json({ locais: [], fonte: null, indisponivel: true });
  }
};

// GET /estradas/trecho — geometria base OSRM mesmo sem viagem aprendida.
const buscarTrecho = async (req, res) => {
  const parsed = trechoSchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Informe coordenadas válidas de origem e destino.' });
  }
  const q = parsed.data;
  try {
    return res.json(await buscaLocais.buscarTrecho({
      origem: { latitude: q.origem_latitude, longitude: q.origem_longitude },
      destino: { latitude: q.destino_latitude, longitude: q.destino_longitude },
    }));
  } catch (err) {
    console.error('[mapa-vivo] trecho falhou', { correlation_id: req.correlation?.correlation_id });
    return res.json({ rotas: [], fonte: null, indisponivel: true });
  }
};

module.exports = {
  registrarRelato, consultarCondicoes, consultarAlertas, consultarRota, consultarEstradasRotas,
  buscarLocais, buscarTrecho,
};
