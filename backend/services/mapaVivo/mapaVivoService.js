'use strict';

// Mapa vivo das estradas agro — serviço (banco injetável para teste).
// Tabelas da migration 135: estrada_relatos + estrada_trechos, sem
// empresa/cliente/frete/valor. Enquanto a 135 não for aplicada, toda
// operação responde 503 mapa_vivo_schema_missing (nunca 500 genérico).

const {
  celulaDe,
  distanciaM,
  distanciaAoSegmentoM,
  derivarTrechos,
  fundirTrecho,
  resumirCondicoes,
  caixaDelimitadora,
  parseCoordenadasTexto,
  montarRespostaEstradasRotas,
  ROTULOS_TIPO,
} = require('./mapaVivoDomain');

const CODIGOS_SCHEMA_AUSENTE = new Set(['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);
const DEDUPE_JANELA_MS = 30 * 60 * 1000;
const MAX_RELATOS_CONSULTA = 500;
const MAX_TRECHOS_CONSULTA = 500;
const MAX_PONTOS_TRILHA = 500;

class MapaVivoError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const traduzirErro = (error) => {
  if (error && CODIGOS_SCHEMA_AUSENTE.has(error.code)) {
    return new MapaVivoError(503, 'mapa_vivo_schema_missing',
      'Mapa vivo ainda não ativado (migration 135 pendente).');
  }
  return new MapaVivoError(500, 'mapa_vivo_erro', 'Não foi possível acessar o mapa vivo agora.');
};

const sanitizarRelato = (r) => ({
  id: r.id,
  tipo: r.tipo,
  rotulo: ROTULOS_TIPO[r.tipo] || r.tipo,
  latitude: Number(r.latitude),
  longitude: Number(r.longitude),
  observacao: r.observacao || null,
  criado_em: r.criado_em,
});

const sanitizarTrecho = (t) => ({
  chave: t.chave,
  celula_origem: t.celula_origem,
  celula_destino: t.celula_destino,
  centro_latitude: Number(t.centro_latitude),
  centro_longitude: Number(t.centro_longitude),
  distancia_m: Number(t.distancia_m),
  tempo_s: Number(t.tempo_s),
  velocidade_media_kmh: Number(t.velocidade_media_kmh),
  amostras: t.amostras,
  ultima_amostra_em: t.ultima_amostra_em,
});

const criarMapaVivoService = (db) => {
  // Aprende trechos da trilha existente do frete (best-effort: falhar aqui
  // não derruba o relato já gravado).
  const aprenderTrechosDaTrilha = async (freteId) => {
    const { data: trilha, error } = await db
      .from('frete_localizacoes')
      .select('latitude, longitude, captured_at')
      .eq('frete_id', freteId)
      .order('captured_at', { ascending: false })
      .limit(MAX_PONTOS_TRILHA);
    if (error) throw traduzirErro(error);
    const trechos = derivarTrechos(trilha || []);
    let atualizados = 0;
    for (const trecho of trechos) {
      const { data: existente, error: erroLeitura } = await db
        .from('estrada_trechos')
        .select('*')
        .eq('chave', trecho.chave)
        .maybeSingle();
      if (erroLeitura) throw traduzirErro(erroLeitura);
      const fundido = fundirTrecho(
        existente ? sanitizarTrecho(existente) : null,
        trecho,
      );
      const { error: erroUpsert } = await db
        .from('estrada_trechos')
        .upsert({ ...fundido, atualizado_em: new Date().toISOString() }, { onConflict: 'chave' });
      if (erroUpsert) throw traduzirErro(erroUpsert);
      atualizados += 1;
    }
    return atualizados;
  };

  const registrarRelato = async ({
    motoristaId, tipo, latitude, longitude, observacao = null, freteId = null, agora = Date.now(),
  }) => {
    const celula = celulaDe(latitude, longitude);
    // Dedupe: mesmo motorista + tipo + célula em 30 min = mesmo relato
    // (toque repetido / reenvio offline não infla o mapa).
    const desde = new Date(agora - DEDUPE_JANELA_MS).toISOString();
    const { data: recentes, error: erroDedupe } = await db
      .from('estrada_relatos')
      .select('*')
      .eq('motorista_id', motoristaId)
      .eq('tipo', tipo)
      .eq('celula', celula)
      .gte('criado_em', desde)
      .order('criado_em', { ascending: false })
      .limit(1);
    if (erroDedupe) throw traduzirErro(erroDedupe);
    if (recentes && recentes.length > 0) {
      return { relato: sanitizarRelato(recentes[0]), duplicado: true, trechos_atualizados: 0 };
    }

    const { data: relato, error } = await db
      .from('estrada_relatos')
      .insert({
        tipo,
        latitude,
        longitude,
        celula,
        observacao: observacao ? String(observacao).trim().slice(0, 160) : null,
        motorista_id: motoristaId,
      })
      .select('*')
      .single();
    if (error) throw traduzirErro(error);

    let trechosAtualizados = 0;
    if (freteId) {
      try {
        trechosAtualizados = await aprenderTrechosDaTrilha(freteId);
      } catch (err) {
        // Relato já gravado; trecho é aprendizado oportunista da trilha.
        if (!(err instanceof MapaVivoError)) throw err;
      }
    }
    return { relato: sanitizarRelato(relato), duplicado: false, trechos_atualizados: trechosAtualizados };
  };

  const buscarRelatosNaCaixa = async (caixa) => {
    const { data, error } = await db
      .from('estrada_relatos')
      .select('*')
      .gte('latitude', caixa.latMin)
      .lte('latitude', caixa.latMax)
      .gte('longitude', caixa.lngMin)
      .lte('longitude', caixa.lngMax)
      .order('criado_em', { ascending: false })
      .limit(MAX_RELATOS_CONSULTA);
    if (error) throw traduzirErro(error);
    return data || [];
  };

  const buscarTrechosNaCaixa = async (caixa) => {
    const { data, error } = await db
      .from('estrada_trechos')
      .select('*')
      .gte('centro_latitude', caixa.latMin)
      .lte('centro_latitude', caixa.latMax)
      .gte('centro_longitude', caixa.lngMin)
      .lte('centro_longitude', caixa.lngMax)
      .order('amostras', { ascending: false })
      .limit(MAX_TRECHOS_CONSULTA);
    if (error) throw traduzirErro(error);
    return (data || []).map(sanitizarTrecho);
  };

  // Condições/alertas/trechos num raio ao redor de um ponto.
  const consultarRaio = async ({ latitude, longitude, raioKm = 25, agora = Date.now() }) => {
    const centro = { latitude, longitude };
    const caixa = caixaDelimitadora(centro, raioKm);
    const [relatos, trechos] = await Promise.all([
      buscarRelatosNaCaixa(caixa),
      buscarTrechosNaCaixa(caixa),
    ]);
    const relatosNoRaio = relatos.filter(
      (r) => distanciaM(centro, { latitude: Number(r.latitude), longitude: Number(r.longitude) }) <= raioKm * 1000,
    );
    const trechosNoRaio = trechos.filter(
      (t) => distanciaM(centro, { latitude: t.centro_latitude, longitude: t.centro_longitude }) <= raioKm * 1000,
    );
    return {
      centro,
      raio_km: raioKm,
      ...resumirCondicoes(relatosNoRaio, agora),
      relatos: relatosNoRaio.map(sanitizarRelato),
      trechos: trechosNoRaio,
    };
  };

  // Rota origem->destino: relatos/trechos dentro do corredor da reta,
  // com estimativa de tempo pela velocidade média real dos trechos
  // conhecidos (sem trecho conhecido = sem estimativa inventada).
  const consultarRota = async ({ origem, destino, corredorKm = 15, agora = Date.now() }) => {
    const meio = {
      latitude: (origem.latitude + destino.latitude) / 2,
      longitude: (origem.longitude + destino.longitude) / 2,
    };
    const raioCaixaKm = distanciaM(origem, destino) / 2000 + corredorKm;
    const caixa = caixaDelimitadora(meio, raioCaixaKm);
    const [relatos, trechos] = await Promise.all([
      buscarRelatosNaCaixa(caixa),
      buscarTrechosNaCaixa(caixa),
    ]);
    const noCorredor = (lat, lng) => distanciaAoSegmentoM(
      { latitude: lat, longitude: lng }, origem, destino,
    ) <= corredorKm * 1000;
    const relatosRota = relatos.filter((r) => noCorredor(Number(r.latitude), Number(r.longitude)));
    const trechosRota = trechos
      .filter((t) => noCorredor(t.centro_latitude, t.centro_longitude))
      .sort((a, b) => distanciaM(origem, { latitude: a.centro_latitude, longitude: a.centro_longitude })
        - distanciaM(origem, { latitude: b.centro_latitude, longitude: b.centro_longitude }));

    const distanciaRetaKm = distanciaM(origem, destino) / 1000;
    let estimativa = null;
    if (trechosRota.length > 0) {
      const amostrasTotal = trechosRota.reduce((s, t) => s + t.amostras, 0);
      const velocidadeMedia = trechosRota.reduce(
        (s, t) => s + t.velocidade_media_kmh * t.amostras, 0,
      ) / amostrasTotal;
      estimativa = {
        distancia_reta_km: Number(distanciaRetaKm.toFixed(1)),
        velocidade_media_kmh: Number(velocidadeMedia.toFixed(1)),
        tempo_estimado_min: velocidadeMedia > 0
          ? Math.round((distanciaRetaKm / velocidadeMedia) * 60)
          : null,
        trechos_conhecidos: trechosRota.length,
        amostras: amostrasTotal,
      };
    }

    return {
      origem,
      destino,
      corredor_km: corredorKm,
      distancia_reta_km: Number(distanciaRetaKm.toFixed(1)),
      estimativa,
      ...resumirCondicoes(relatosRota, agora),
      relatos: relatosRota.map(sanitizarRelato),
      trechos: trechosRota,
    };
  };

  // Contrato do painel (PR #828): GET /estradas/rotas?origem=&destino=
  // [&origem_latitude=&origem_longitude=]. Coordenadas do destino são
  // aceitas se vierem (destino_latitude/destino_longitude) ou coladas no
  // texto; sem elas, consulta o raio da origem e distância/tempo vão
  // null. Sem coordenada nenhuma ou sem a migration 135, responde o
  // contrato vazio honesto (rotas/alertas vazios) — a UI do painel já
  // trata vazio sem fingir estrada livre.
  const consultarEstradasRotas = async ({
    origem, destino, origemCoords = null, destinoCoords = null, agora = Date.now(),
  }) => {
    const origemPonto = origemCoords || parseCoordenadasTexto(origem);
    const destinoPonto = destinoCoords || parseCoordenadasTexto(destino);
    if (!origemPonto) {
      return montarRespostaEstradasRotas({ origem, destino, consulta: null, agora });
    }
    try {
      const consulta = destinoPonto
        ? await consultarRota({ origem: origemPonto, destino: destinoPonto, agora })
        : await consultarRaio({
          latitude: origemPonto.latitude, longitude: origemPonto.longitude, raioKm: 50, agora,
        });
      return montarRespostaEstradasRotas({ origem, destino, consulta, agora });
    } catch (err) {
      if (err instanceof MapaVivoError && err.code === 'mapa_vivo_schema_missing') {
        return montarRespostaEstradasRotas({ origem, destino, consulta: null, agora });
      }
      throw err;
    }
  };

  return {
    registrarRelato, consultarRaio, consultarRota, consultarEstradasRotas, aprenderTrechosDaTrilha,
  };
};

module.exports = { criarMapaVivoService, MapaVivoError };
