'use strict';

// Busca de locais por nome + trecho base no mapa, sem chave e sem custo.
// - Nome (cidade/povoado/sítio/fazenda): Photon (komoot), geocodificador
//   de autocomplete sobre dados OpenStreetMap. O Nominatim público NÃO é
//   usado aqui porque a política dele proíbe autocomplete.
// - Trecho: OSRM público (perfil carro), geometria simplificada.
// Proteções: cache em memória, fila serializada com intervalo mínimo,
// recorte Brasil, teto de resultados e atribuição ODbL na resposta.
// Uso intenso futuro: instância própria Photon/OSRM (mesmo contrato).

const USER_AGENT = 'MatopibaLog/1.0 (+https://matopibalog.com.br)';
const ATRIBUICAO = '© OpenStreetMap contributors (ODbL) · busca Photon · rota OSRM';
const CACHE_LOCAIS_MS = 24 * 60 * 60 * 1000;
const CACHE_TRECHO_MS = 6 * 60 * 60 * 1000;
const INTERVALO_MIN_MS = 400;

const normalizarChave = (texto) => String(texto || '').trim().toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

const dentroDoBrasil = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng)
  && lat >= -34 && lat <= 6 && lng >= -74 && lng <= -34;

const TIPOS_PT_BR = {
  municipality: 'município', city: 'cidade', town: 'cidade', village: 'povoado',
  hamlet: 'povoado', suburb: 'bairro', neighbourhood: 'bairro', district: 'distrito',
  county: 'município', state: 'estado', country: 'país', locality: 'localidade',
  farm: 'fazenda', isolated_dwelling: 'sítio', allotments: 'chácara',
  industrial: 'área industrial', commercial: 'área comercial', residential: 'área residencial',
  house: 'endereço', street: 'rua', road: 'estrada',
};
const tipoPtBr = (tipo) => TIPOS_PT_BR[String(tipo || '').toLowerCase()] || 'local';

function rotuloLocal(props) {
  const partes = [props.name, props.city, props.county, props.state]
    .filter((p, i, arr) => p && arr.indexOf(p) === i);
  return partes.join(', ');
}

function normalizarLocais(data) {
  const features = Array.isArray(data?.features) ? data.features : [];
  const vistos = new Set();
  const locais = [];
  for (const feature of features) {
    const coords = feature?.geometry?.coordinates;
    const lng = Number(coords?.[0]);
    const lat = Number(coords?.[1]);
    const props = feature?.properties || {};
    if (!dentroDoBrasil(lat, lng) || !props.name) continue;
    if (props.countrycode && String(props.countrycode).toUpperCase() !== 'BR') continue;
    const rotulo = rotuloLocal(props);
    const chave = `${normalizarChave(rotulo)}|${lat.toFixed(4)}|${lng.toFixed(4)}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    locais.push({
      nome: String(props.name),
      rotulo,
      tipo: tipoPtBr(props.osm_value || props.type),
      latitude: lat,
      longitude: lng,
    });
    if (locais.length >= 6) break;
  }
  return locais;
}

function normalizarTrecho(data) {
  const rotas = Array.isArray(data?.routes) ? data.routes : [];
  return rotas.slice(0, 3).map((rota, indice) => ({
    id: `osrm-${indice + 1}`,
    nome: indice === 0 ? 'Trecho pelo mapa (OSRM)' : `Alternativa ${indice + 1} pelo mapa (OSRM)`,
    distancia_km: Number.isFinite(Number(rota.distance)) ? Number(rota.distance) / 1000 : null,
    tempo_min: Number.isFinite(Number(rota.duration)) ? Math.round(Number(rota.duration) / 60) : null,
    geometria: (Array.isArray(rota.geometry?.coordinates) ? rota.geometry.coordinates : [])
      .filter((c) => dentroDoBrasil(Number(c?.[1]), Number(c?.[0])))
      .map((c) => ({ latitude: Number(c[1]), longitude: Number(c[0]) })),
  })).filter((rota) => rota.geometria.length >= 2);
}

function criarBuscaLocais(deps = {}) {
  const httpGet = deps.httpGet || (async (url, config) => {
    const axios = require('axios');
    const resp = await axios.get(url, config);
    return resp.data;
  });
  const agora = deps.now || (() => Date.now());
  const dormir = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const cache = new Map();
  let fila = Promise.resolve();
  let ultimaChamada = 0;

  const limitado = (fn) => {
    const execucao = fila.then(async () => {
      const espera = ultimaChamada + INTERVALO_MIN_MS - agora();
      if (espera > 0) await dormir(espera);
      ultimaChamada = agora();
      return fn();
    });
    fila = execucao.catch(() => {});
    return execucao;
  };

  const comCache = async (chave, ttl, buscar) => {
    const hit = cache.get(chave);
    if (hit && agora() - hit.at < ttl) return hit.valor;
    if (hit) cache.delete(chave);
    const valor = await buscar();
    if (cache.size > 500) cache.clear();
    cache.set(chave, { at: agora(), valor });
    return valor;
  };

  const externo = (url, params) => limitado(() => httpGet(url, {
    params,
    timeout: 8000,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
  }));

  const buscarLocais = async (consulta) => {
    const q = String(consulta || '').trim();
    if (q.length < 3) return { locais: [], fonte: ATRIBUICAO };
    const locais = await comCache(`locais:${normalizarChave(q)}`, CACHE_LOCAIS_MS, async () => {
      const base = String(process.env.PHOTON_BASE_URL || 'https://photon.komoot.io').replace(/\/+$/, '');
      const data = await externo(`${base}/api/`, {
        q, limit: 8, bbox: '-74,-34,-34,6',
      });
      return normalizarLocais(data);
    });
    return { locais, fonte: ATRIBUICAO };
  };

  const buscarTrecho = async ({ origem, destino }) => {
    if (!dentroDoBrasil(origem?.latitude, origem?.longitude)
      || !dentroDoBrasil(destino?.latitude, destino?.longitude)) {
      return { rotas: [], fonte: ATRIBUICAO };
    }
    const chave = `trecho:${origem.longitude},${origem.latitude};${destino.longitude},${destino.latitude}`;
    const rotas = await comCache(chave, CACHE_TRECHO_MS, async () => {
      const base = String(process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/+$/, '');
      const coords = `${origem.longitude},${origem.latitude};${destino.longitude},${destino.latitude}`;
      const data = await externo(`${base}/route/v1/driving/${coords}`, {
        overview: 'simplified', geometries: 'geojson', alternatives: 2, steps: 'false',
      });
      return data?.code === 'Ok' ? normalizarTrecho(data) : [];
    });
    return { rotas, fonte: ATRIBUICAO };
  };

  return { buscarLocais, buscarTrecho, _cache: cache };
}

const buscaLocais = criarBuscaLocais();

module.exports = { criarBuscaLocais, buscaLocais, normalizarLocais, normalizarTrecho, ATRIBUICAO };
