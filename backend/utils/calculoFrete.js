// Regra única de cálculo de frete por modalidade (produto). Fonte da verdade
// para o controller de fretes e para os testes — evita divergência entre pontos
// de cálculo. Função pura (sem I/O) → testável sem banco.
//
// Modalidades (decisão Jordão, frente app 2026-12-15: três opções + legado):
//  - 'valor_fixo': o valor_frete é digitado manualmente (comportamento histórico).
//  - 'por_km': valor = (km_final - km_inicial) * valor_km. Só é calculável
//    quando km_final é conhecido (finalização); antes, estimativa por distância.
//  - 'por_tonelada': valor = toneladas * valor_tonelada (sem depender de KM).
//  - 'tonelada_km' (legado, mantido compatível): valor =
//       toneladas * (km_final - km_inicial) * valor_tonelada_km.

const MODALIDADES = ['valor_fixo', 'por_km', 'por_tonelada', 'tonelada_km'];
const MODALIDADE_PADRAO = 'valor_fixo';
// Modalidades cujo valor é DERIVADO dos insumos (nunca digitado à mão).
const MODALIDADES_DERIVADAS = ['por_km', 'por_tonelada', 'tonelada_km'];
// Derivadas que exigem KM final para fechar o valor definitivo.
const MODALIDADES_EXIGEM_KM_FINAL = ['por_km', 'tonelada_km'];

// Normaliza a modalidade recebida (aceita undefined/null → padrão). Retorna null
// quando o valor é uma string fora do domínio (chamador decide como reportar).
const normalizarModalidade = (modalidade) => {
  if (modalidade === undefined || modalidade === null || modalidade === '') {
    return MODALIDADE_PADRAO;
  }
  return MODALIDADES.includes(modalidade) ? modalidade : null;
};

// Converte para número tratando null/undefined/'' como ausente (NaN) — sem isto
// Number(null) viraria 0 e um km_inicial ausente inflaria a distância.
const numOuNaN = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

const positivo = (v) => {
  const n = numOuNaN(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const round2 = (n) => Math.round(n * 100) / 100;

// Distância percorrida. Retorna null se algum KM estiver ausente/inválido ou se
// km_final <= km_inicial (não há distância positiva).
const calcularKmTotal = (kmInicial, kmFinal) => {
  const ini = numOuNaN(kmInicial);
  const fim = numOuNaN(kmFinal);
  if (!Number.isFinite(ini) || !Number.isFinite(fim)) return null;
  const total = fim - ini;
  return total > 0 ? total : null;
};

// Distância efetiva: distanciaKm explícita (estimativa de rota) ou derivada do
// odômetro. Retorna null sem distância positiva conhecida.
const resolverDistanciaKm = ({ distanciaKm, kmInicial, kmFinal } = {}) => {
  const explicita = positivo(distanciaKm);
  if (explicita !== null) return explicita;
  return calcularKmTotal(kmInicial, kmFinal);
};

// Valor do frete na modalidade tonelada/km. Retorna null quando faltar qualquer
// insumo (toneladas, valor_tonelada_km, km válidos) — o chamador mantém o
// valor_frete anterior nesse caso, sem fabricar número.
const calcularValorToneladaKm = ({ toneladas, valorToneladaKm, kmInicial, kmFinal, distanciaKm }) => {
  const ton = positivo(toneladas);
  const vtk = positivo(valorToneladaKm);
  if (ton === null || vtk === null) return null;
  const kmTotal = resolverDistanciaKm({ distanciaKm, kmInicial, kmFinal });
  if (kmTotal === null) return null;
  return round2(ton * kmTotal * vtk);
};

// Valor por km rodado = distância * valor_km.
const calcularValorPorKm = ({ valorKm, kmInicial, kmFinal, distanciaKm }) => {
  const vkm = positivo(valorKm);
  if (vkm === null) return null;
  const kmTotal = resolverDistanciaKm({ distanciaKm, kmInicial, kmFinal });
  if (kmTotal === null) return null;
  return round2(kmTotal * vkm);
};

// Valor por tonelada = toneladas * valor_tonelada (independe de KM).
const calcularValorPorTonelada = ({ toneladas, valorTonelada }) => {
  const ton = positivo(toneladas);
  const vt = positivo(valorTonelada);
  if (ton === null || vt === null) return null;
  return round2(ton * vt);
};

// Cálculo canônico por modalidade — ÚNICO ponto de despacho. Aceita os nomes
// de campo do banco (snake_case) e/ou camelCase. Retorna null quando a
// modalidade é derivada e falta insumo; no valor_fixo devolve o valor digitado
// (null se ausente/inválido).
const calcularValorFrete = (insumos = {}) => {
  const modalidade = normalizarModalidade(insumos.modalidade ?? insumos.modalidade_calculo);
  if (modalidade === null) return null;
  const comum = {
    toneladas: insumos.toneladas,
    kmInicial: insumos.kmInicial ?? insumos.km_inicial,
    kmFinal: insumos.kmFinal ?? insumos.km_final,
    distanciaKm: insumos.distanciaKm ?? insumos.distancia_km,
  };
  switch (modalidade) {
    case 'por_km':
      return calcularValorPorKm({ ...comum, valorKm: insumos.valorKm ?? insumos.valor_km });
    case 'por_tonelada':
      return calcularValorPorTonelada({
        toneladas: comum.toneladas,
        valorTonelada: insumos.valorTonelada ?? insumos.valor_tonelada,
      });
    case 'tonelada_km':
      return calcularValorToneladaKm({
        ...comum,
        valorToneladaKm: insumos.valorToneladaKm ?? insumos.valor_tonelada_km,
      });
    default: {
      const valor = positivo(insumos.valorFrete ?? insumos.valor_frete);
      return valor === null ? null : round2(valor);
    }
  }
};

// Estimativa de viagem/frete (antes de rodar): mesmo cálculo canônico, com a
// distância estimada da rota quando o KM final ainda não existe. Devolve
// também a distância usada e se o valor é estimativa (modalidade depende de
// KM final ainda desconhecido) ou definitivo.
const estimarValorFrete = (insumos = {}) => {
  const modalidade = normalizarModalidade(insumos.modalidade ?? insumos.modalidade_calculo);
  if (modalidade === null) return { modalidade: null, valor_estimado: null, distancia_km: null, estimativa: false };
  const distanciaKm = resolverDistanciaKm({
    distanciaKm: insumos.distanciaKm ?? insumos.distancia_km,
    kmInicial: insumos.kmInicial ?? insumos.km_inicial,
    kmFinal: insumos.kmFinal ?? insumos.km_final,
  });
  const valor = calcularValorFrete({ ...insumos, modalidade, distanciaKm });
  const dependeDeKmFinal = MODALIDADES_EXIGEM_KM_FINAL.includes(modalidade);
  const kmFinalConhecido = positivo(insumos.kmFinal ?? insumos.km_final) !== null;
  return {
    modalidade,
    valor_estimado: valor,
    distancia_km: distanciaKm,
    estimativa: dependeDeKmFinal && !kmFinalConhecido,
  };
};

module.exports = {
  MODALIDADES,
  MODALIDADE_PADRAO,
  MODALIDADES_DERIVADAS,
  MODALIDADES_EXIGEM_KM_FINAL,
  normalizarModalidade,
  calcularKmTotal,
  resolverDistanciaKm,
  calcularValorToneladaKm,
  calcularValorPorKm,
  calcularValorPorTonelada,
  calcularValorFrete,
  estimarValorFrete,
};
