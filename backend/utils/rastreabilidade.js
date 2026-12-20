'use strict';

// Rastreabilidade em camadas — lógica pura (sem I/O), testável isolada.
// Camadas: (1) internet frequente, (2) trilha offline sincronizada ao
// reconectar, (3) Torre com última posição/idade/precisão/bateria e
// filtro de saltos. SMS é fallback futuro (ver docs/rastreabilidade-sms.md);
// nenhum código de terceiros/GPL é usado aqui.

const RAIO_TERRA_M = 6371000;
// Caminhão não sustenta >160 km/h; acima disso, com deslocamento efetivo
// relevante, o ponto é salto de GPS (teleporte), não deslocamento real.
const VELOCIDADE_MAXIMA_KMH = 160;
const DESLOCAMENTO_MINIMO_SALTO_M = 500;

const rad = (graus) => (graus * Math.PI) / 180;

function distanciaMetros(a, b) {
  const lat1 = Number(a?.latitude);
  const lon1 = Number(a?.longitude);
  const lat2 = Number(b?.latitude);
  const lon2 = Number(b?.longitude);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * RAIO_TERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Avalia um ponto novo contra a última posição conhecida.
 * Retorna:
 *  - { tipo: 'primeiro' } sem referência anterior;
 *  - { tipo: 'historico' } ponto offline mais antigo/igual à última:
 *    entra na trilha, mas NUNCA regride a última posição da Torre;
 *  - { tipo: 'salto', ... } teleporte implausível: descartar o ponto e
 *    manter a última. É autocorretivo: se o aparelho realmente se moveu,
 *    o tempo decorrido cresce, a velocidade implícita cai e um ponto
 *    seguinte é aceito;
 *  - { tipo: 'aceito', ... } deslocamento plausível.
 * A precisão (accuracy_m) dos dois pontos é descontada do deslocamento
 * para não punir jitter de GPS parado/com sinal fraco.
 */
function avaliarPonto(anterior, novo) {
  if (!anterior || !anterior.captured_at) return { tipo: 'primeiro' };
  const tAnterior = new Date(anterior.captured_at).getTime();
  const tNovo = new Date(novo?.captured_at || '').getTime();
  if (!Number.isFinite(tNovo)) return { tipo: 'invalido' };
  if (!Number.isFinite(tAnterior) || tNovo <= tAnterior) {
    return { tipo: 'historico', dt_seg: Math.round((tNovo - tAnterior) / 1000) };
  }
  const distancia = distanciaMetros(anterior, novo);
  if (distancia == null) return { tipo: 'invalido' };
  const dtSeg = (tNovo - tAnterior) / 1000;
  const precisao = (Number(anterior.accuracy_m) || 0) + (Number(novo.accuracy_m) || 0);
  const deslocamentoEfetivo = Math.max(0, distancia - precisao);
  const velocidadeKmh = (deslocamentoEfetivo / dtSeg) * 3.6;
  const resultado = {
    distancia_m: Math.round(distancia),
    deslocamento_efetivo_m: Math.round(deslocamentoEfetivo),
    dt_seg: Math.round(dtSeg),
    velocidade_implicita_kmh: Math.round(velocidadeKmh),
  };
  if (velocidadeKmh > VELOCIDADE_MAXIMA_KMH
    && deslocamentoEfetivo > DESLOCAMENTO_MINIMO_SALTO_M) {
    return { tipo: 'salto', ...resultado };
  }
  return { tipo: 'aceito', ...resultado };
}

module.exports = {
  distanciaMetros,
  avaliarPonto,
  VELOCIDADE_MAXIMA_KMH,
  DESLOCAMENTO_MINIMO_SALTO_M,
};
