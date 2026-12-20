'use strict';

// Mapa vivo das estradas agro — domínio puro (sem banco, sem rede).
//
// Relato: toque do motorista durante a viagem (tipo + lat/lng).
// Trecho: derivado da trilha real já coletada (frete_localizacoes):
// distância/tempo/velocidade medidos entre pontos consecutivos,
// agregados por par de células de grade (~1,1 km). Nada aqui conhece
// empresa, cliente, frete ou valor — o mapa é coletivo e sem dado
// comercial por desenho (migration 135 nem tem essas colunas).

const TIPOS_RELATO = Object.freeze([
  'asfalto_bom',
  'asfalto_ruim',
  'terra_boa',
  'terra_ruim',
  'buraco',
  'ponte',
  'atoleiro',
  'fiscalizacao',
  'parada',
  'dormida',
]);

const ROTULOS_TIPO = Object.freeze({
  asfalto_bom: 'Asfalto bom',
  asfalto_ruim: 'Asfalto ruim',
  terra_boa: 'Terra boa',
  terra_ruim: 'Terra ruim',
  buraco: 'Buraco',
  ponte: 'Ponte',
  atoleiro: 'Atoleiro',
  fiscalizacao: 'Fiscalização',
  parada: 'Parada',
  dormida: 'Dormida',
});

// Tipos que viram alerta para quem vai passar (o resto é condição/infra).
const TIPOS_ALERTA = Object.freeze([
  'buraco', 'atoleiro', 'ponte', 'fiscalizacao', 'asfalto_ruim', 'terra_ruim',
]);

// Validade do relato por tipo: fiscalização é momentânea; buraco/atoleiro
// duram dias; condição da via e ponto de parada/dormida duram semanas.
const VALIDADE_MS = Object.freeze({
  fiscalizacao: 2 * 60 * 60 * 1000,
  buraco: 7 * 24 * 60 * 60 * 1000,
  atoleiro: 7 * 24 * 60 * 60 * 1000,
  asfalto_ruim: 30 * 24 * 60 * 60 * 1000,
  terra_ruim: 30 * 24 * 60 * 60 * 1000,
  asfalto_bom: 30 * 24 * 60 * 60 * 1000,
  terra_boa: 30 * 24 * 60 * 60 * 1000,
  ponte: 90 * 24 * 60 * 60 * 1000,
  parada: 90 * 24 * 60 * 60 * 1000,
  dormida: 90 * 24 * 60 * 60 * 1000,
});

const RAIO_TERRA_M = 6371000;
const rad = (graus) => (graus * Math.PI) / 180;

const distanciaM = (a, b) => {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * RAIO_TERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
};

// Célula de grade ~1,1 km: lat/lng arredondados a 2 casas decimais.
const celulaDe = (latitude, longitude) => `${latitude.toFixed(2)},${longitude.toFixed(2)}`;

const relatoVigente = (relato, agora = Date.now()) => {
  const validade = VALIDADE_MS[relato.tipo];
  if (!validade) return false;
  const criado = new Date(relato.criado_em).getTime();
  return Number.isFinite(criado) && agora - criado <= validade;
};

// Distância aproximada (m) de um ponto ao segmento origem->destino,
// projeção equiretangular local — suficiente para corredor de rota.
const distanciaAoSegmentoM = (ponto, origem, destino) => {
  const kx = rad(1) * RAIO_TERRA_M * Math.cos(rad((origem.latitude + destino.latitude) / 2));
  const ky = rad(1) * RAIO_TERRA_M;
  const ax = origem.longitude * kx; const ay = origem.latitude * ky;
  const bx = destino.longitude * kx; const by = destino.latitude * ky;
  const px = ponto.longitude * kx; const py = ponto.latitude * ky;
  const dx = bx - ax; const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

// Deriva trechos da trilha: pares de pontos consecutivos plausíveis
// (descarta salto de GPS, parada longa e ponto duplicado). Agrega por
// par direcionado de células com média ponderada por amostra.
const derivarTrechos = (trilha) => {
  const pontos = [...(trilha || [])]
    .map((p) => ({
      latitude: Number(p.latitude),
      longitude: Number(p.longitude),
      captured_at: new Date(p.captured_at).getTime(),
    }))
    .filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)
      && Number.isFinite(p.captured_at))
    .sort((a, b) => a.captured_at - b.captured_at);

  const porChave = new Map();
  for (let i = 1; i < pontos.length; i += 1) {
    const a = pontos[i - 1]; const b = pontos[i];
    const tempoS = (b.captured_at - a.captured_at) / 1000;
    if (tempoS < 5 || tempoS > 30 * 60) continue;
    const distM = distanciaM(a, b);
    if (distM < 50 || distM > 50000) continue;
    const velocidadeKmh = (distM / tempoS) * 3.6;
    if (velocidadeKmh > 130) continue; // salto de GPS, não é estrada
    const celulaOrigem = celulaDe(a.latitude, a.longitude);
    const celulaDestino = celulaDe(b.latitude, b.longitude);
    const chave = `${celulaOrigem}>${celulaDestino}`;
    const atual = porChave.get(chave) || {
      chave,
      celula_origem: celulaOrigem,
      celula_destino: celulaDestino,
      centro_latitude: (a.latitude + b.latitude) / 2,
      centro_longitude: (a.longitude + b.longitude) / 2,
      distancia_m_total: 0,
      tempo_s_total: 0,
      amostras: 0,
      ultima_amostra_em: new Date(b.captured_at).toISOString(),
    };
    atual.distancia_m_total += distM;
    atual.tempo_s_total += tempoS;
    atual.amostras += 1;
    if (b.captured_at > new Date(atual.ultima_amostra_em).getTime()) {
      atual.ultima_amostra_em = new Date(b.captured_at).toISOString();
    }
    porChave.set(chave, atual);
  }

  return [...porChave.values()].map((t) => {
    const distanciaMedia = t.distancia_m_total / t.amostras;
    const tempoMedio = t.tempo_s_total / t.amostras;
    return {
      chave: t.chave,
      celula_origem: t.celula_origem,
      celula_destino: t.celula_destino,
      centro_latitude: Number(t.centro_latitude.toFixed(7)),
      centro_longitude: Number(t.centro_longitude.toFixed(7)),
      distancia_m: Number(distanciaMedia.toFixed(1)),
      tempo_s: Number(tempoMedio.toFixed(1)),
      velocidade_media_kmh: Number(((distanciaMedia / tempoMedio) * 3.6).toFixed(2)),
      amostras: t.amostras,
      ultima_amostra_em: t.ultima_amostra_em,
    };
  });
};

// Funde um trecho recém-derivado com o já gravado (média ponderada pelas
// amostras) — é assim que o mapa "aprende" a cada viagem que passa.
const fundirTrecho = (existente, novo) => {
  if (!existente) return novo;
  const amostras = existente.amostras + novo.amostras;
  const distancia = (existente.distancia_m * existente.amostras
    + novo.distancia_m * novo.amostras) / amostras;
  const tempo = (existente.tempo_s * existente.amostras
    + novo.tempo_s * novo.amostras) / amostras;
  return {
    ...novo,
    distancia_m: Number(distancia.toFixed(1)),
    tempo_s: Number(tempo.toFixed(1)),
    velocidade_media_kmh: Number(((distancia / tempo) * 3.6).toFixed(2)),
    amostras,
    ultima_amostra_em: new Date(novo.ultima_amostra_em) > new Date(existente.ultima_amostra_em)
      ? novo.ultima_amostra_em : existente.ultima_amostra_em,
  };
};

// Resumo de condições a partir dos relatos vigentes: contagem por tipo,
// condição predominante da via e alertas (sem motorista, sem empresa).
const resumirCondicoes = (relatos, agora = Date.now()) => {
  const vigentes = (relatos || []).filter((r) => relatoVigente(r, agora));
  const porTipo = {};
  for (const r of vigentes) porTipo[r.tipo] = (porTipo[r.tipo] || 0) + 1;

  const condicoesVia = ['asfalto_bom', 'asfalto_ruim', 'terra_boa', 'terra_ruim'];
  const predominante = condicoesVia
    .filter((t) => porTipo[t])
    .sort((a, b) => porTipo[b] - porTipo[a])[0] || null;

  const alertas = vigentes
    .filter((r) => TIPOS_ALERTA.includes(r.tipo))
    .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em))
    .map((r) => ({
      tipo: r.tipo,
      rotulo: ROTULOS_TIPO[r.tipo],
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      observacao: r.observacao || null,
      criado_em: r.criado_em,
    }));

  return {
    total_relatos_vigentes: vigentes.length,
    por_tipo: porTipo,
    condicao_predominante: predominante
      ? { tipo: predominante, rotulo: ROTULOS_TIPO[predominante], relatos: porTipo[predominante] }
      : null,
    alertas,
    pontos_apoio: vigentes
      .filter((r) => r.tipo === 'parada' || r.tipo === 'dormida')
      .map((r) => ({
        tipo: r.tipo,
        rotulo: ROTULOS_TIPO[r.tipo],
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        observacao: r.observacao || null,
        criado_em: r.criado_em,
      })),
  };
};

// Caixa delimitadora (graus) para pré-filtrar no banco antes do haversine.
const caixaDelimitadora = (centro, raioKm) => {
  const dLat = raioKm / 111.32;
  const dLng = raioKm / (111.32 * Math.max(0.1, Math.cos(rad(centro.latitude))));
  return {
    latMin: centro.latitude - dLat,
    latMax: centro.latitude + dLat,
    lngMin: centro.longitude - dLng,
    lngMax: centro.longitude + dLng,
  };
};

// ---------------------------------------------------------------------------
// Contrato do painel (PR #828): GET /estradas/rotas?origem=&destino=
//   [&origem_latitude=&origem_longitude=]
//   -> { rotas: [{ id, nome, distancia_km, tempo_min,
//                  velocidade_media_kmh,
//                  condicoes: [{ tipo, descricao, trecho, severidade }],
//                  alertas: [...] }],
//        alertas: [...], fonte, atualizado_em }
// Tipos do painel são mais grossos (asfalto/terra); a distinção bom/ruim
// vai na descrição + severidade.
// ---------------------------------------------------------------------------
const TIPO_PAINEL = Object.freeze({
  asfalto_bom: 'asfalto',
  asfalto_ruim: 'asfalto',
  terra_boa: 'terra',
  terra_ruim: 'terra',
  buraco: 'buraco',
  ponte: 'ponte',
  atoleiro: 'atoleiro',
  fiscalizacao: 'fiscalizacao',
  parada: 'parada',
  dormida: 'dormida',
});

const SEVERIDADE_TIPO = Object.freeze({
  atoleiro: 'critica',
  buraco: 'alta',
  asfalto_ruim: 'media',
  terra_ruim: 'media',
  fiscalizacao: 'media',
  ponte: 'baixa',
  asfalto_bom: null,
  terra_boa: null,
  parada: null,
  dormida: null,
});

// Coordenadas coladas no texto de origem/destino ("-12.1234, -45.6789",
// inclusive link de Maps com @lat,lng) — a Mesa já cola localização assim.
const parseCoordenadasTexto = (texto) => {
  const m = String(texto || '').match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
};

// Relatos vigentes -> condicoes/alertas do contrato, agregados por tipo
// (descricao traz o rótulo fino + contagem/observação mais recente).
const condicoesDoContrato = (relatos, agora = Date.now()) => {
  const vigentes = (relatos || []).filter((r) => relatoVigente(r, agora));
  const porTipo = new Map();
  for (const r of vigentes) {
    const grupo = porTipo.get(r.tipo) || [];
    grupo.push(r);
    porTipo.set(r.tipo, grupo);
  }
  const condicoes = [...porTipo.entries()].map(([tipo, grupo]) => {
    const recente = [...grupo].sort(
      (a, b) => new Date(b.criado_em) - new Date(a.criado_em),
    )[0];
    const partes = [ROTULOS_TIPO[tipo]];
    if (grupo.length > 1) partes.push(`${grupo.length} relatos`);
    if (recente.observacao) partes.push(recente.observacao);
    return {
      tipoOriginal: tipo,
      tipo: TIPO_PAINEL[tipo] || tipo,
      descricao: partes.join(' — '),
      trecho: celulaDe(Number(recente.latitude), Number(recente.longitude)),
      severidade: SEVERIDADE_TIPO[tipo] ?? null,
    };
  });
  const alertas = condicoes
    .filter((c) => TIPOS_ALERTA.includes(c.tipoOriginal))
    .map(({ tipoOriginal, ...c }) => c);
  return { condicoes: condicoes.map(({ tipoOriginal, ...c }) => c), alertas };
};

// Monta a resposta exata do contrato a partir de uma consulta interna
// (consultarRota com os dois pontos, ou consultarRaio só com a origem).
// Sem coordenadas do destino não há distância/tempo honestos: vão null
// (o painel mostra "Indisponível", nunca número inventado).
const montarRespostaEstradasRotas = ({
  origem, destino, consulta = null, agora = Date.now(),
}) => {
  const atualizadoEm = new Date(agora).toISOString();
  if (!consulta || (!consulta.relatos?.length && !consulta.trechos?.length)) {
    return {
      rotas: [],
      alertas: [],
      fonte: 'relatos de motoristas',
      atualizado_em: atualizadoEm,
    };
  }
  const { condicoes, alertas } = condicoesDoContrato(consulta.relatos, agora);
  const estimativa = consulta.estimativa || null;
  return {
    rotas: [{
      id: 'mapa-vivo-1',
      nome: `${origem} → ${destino}`,
      distancia_km: estimativa ? estimativa.distancia_reta_km : null,
      tempo_min: estimativa ? estimativa.tempo_estimado_min : null,
      velocidade_media_kmh: estimativa ? estimativa.velocidade_media_kmh : null,
      condicoes,
      alertas,
    }],
    alertas,
    fonte: 'relatos de motoristas',
    atualizado_em: atualizadoEm,
  };
};

module.exports = {
  TIPO_PAINEL,
  SEVERIDADE_TIPO,
  parseCoordenadasTexto,
  condicoesDoContrato,
  montarRespostaEstradasRotas,
  TIPOS_RELATO,
  ROTULOS_TIPO,
  TIPOS_ALERTA,
  VALIDADE_MS,
  distanciaM,
  celulaDe,
  relatoVigente,
  distanciaAoSegmentoM,
  derivarTrechos,
  fundirTrecho,
  resumirCondicoes,
  caixaDelimitadora,
};
