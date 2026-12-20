'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  TIPOS_RELATO,
  celulaDe,
  derivarTrechos,
  fundirTrecho,
  resumirCondicoes,
  relatoVigente,
} = require('../services/mapaVivo/mapaVivoDomain');
const { criarMapaVivoService, MapaVivoError } = require('../services/mapaVivo/mapaVivoService');
const { registrarRelatoSchema } = require('../schemas/mapaVivo');

// Banco falso mínimo no formato do supabase-js (chain thenable).
const criarDbFalso = (tabelas = {}) => {
  const estado = {
    estrada_relatos: [...(tabelas.estrada_relatos || [])],
    estrada_trechos: [...(tabelas.estrada_trechos || [])],
    frete_localizacoes: [...(tabelas.frete_localizacoes || [])],
  };
  let seq = 0;
  const from = (tabela) => {
    const filtros = [];
    let limite = null;
    let operacao = 'select';
    let payload = null;
    const aplicar = () => estado[tabela].filter((linha) => filtros.every(([op, col, val]) => {
      if (op === 'eq') return linha[col] === val;
      if (op === 'gte') return linha[col] >= val;
      if (op === 'lte') return linha[col] <= val;
      return true;
    }));
    const query = {
      select: () => query,
      eq: (col, val) => { filtros.push(['eq', col, val]); return query; },
      gte: (col, val) => { filtros.push(['gte', col, val]); return query; },
      lte: (col, val) => { filtros.push(['lte', col, val]); return query; },
      order: () => query,
      limit: (n) => { limite = n; return query; },
      insert: (linha) => { operacao = 'insert'; payload = linha; return query; },
      upsert: (linha) => { operacao = 'upsert'; payload = linha; return query; },
      maybeSingle: async () => ({ data: aplicar()[0] || null, error: null }),
      single: async () => {
        if (operacao === 'insert') {
          seq += 1;
          const linha = { id: `id-${seq}`, criado_em: new Date().toISOString(), ...payload };
          estado[tabela].push(linha);
          return { data: linha, error: null };
        }
        return { data: aplicar()[0] || null, error: null };
      },
      then: (resolve) => {
        if (operacao === 'upsert') {
          const idx = estado[tabela].findIndex((l) => l.chave === payload.chave);
          if (idx >= 0) estado[tabela][idx] = { ...estado[tabela][idx], ...payload };
          else estado[tabela].push({ id: `trecho-${estado[tabela].length + 1}`, ...payload });
          return resolve({ data: null, error: null });
        }
        const linhas = aplicar();
        return resolve({ data: limite ? linhas.slice(0, limite) : linhas, error: null });
      },
    };
    return query;
  };
  return { from, estado };
};

const AGORA = Date.now();
const relato = (extra = {}) => ({
  id: 'r1',
  tipo: 'buraco',
  latitude: -12.1,
  longitude: -45.8,
  celula: celulaDe(-12.1, -45.8),
  observacao: null,
  motorista_id: 'mot-1',
  criado_em: new Date(AGORA - 60 * 1000).toISOString(),
  ...extra,
});

test('mapa vivo: tipos do relato são os 10 combinados', () => {
  assert.deepEqual([...TIPOS_RELATO], [
    'asfalto_bom', 'asfalto_ruim', 'terra_boa', 'terra_ruim', 'buraco',
    'ponte', 'atoleiro', 'fiscalizacao', 'parada', 'dormida',
  ]);
});

test('mapa vivo: schema recusa campo comercial (empresa/cliente/valor)', () => {
  const base = { tipo: 'buraco', latitude: -12.1, longitude: -45.8 };
  assert.equal(registrarRelatoSchema.safeParse(base).success, true);
  for (const extra of [{ empresa_id: 'e1' }, { cliente: 'x' }, { valor: 100 }]) {
    assert.equal(registrarRelatoSchema.safeParse({ ...base, ...extra }).success, false);
  }
  assert.equal(registrarRelatoSchema.safeParse({ ...base, tipo: 'chuva' }).success, false);
  assert.equal(registrarRelatoSchema.safeParse({ ...base, latitude: -91 }).success, false);
});

test('mapa vivo: migration 135 não tem coluna comercial e habilita RLS', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '135_mapa_vivo_estradas_agro.sql'),
    'utf8',
  );
  const criacoes = sql.match(/CREATE TABLE[\s\S]*?\);/g).join('\n');
  assert.doesNotMatch(criacoes, /empresa|cliente|valor|frete_id/i);
  assert.match(sql, /estrada_relatos ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /estrada_trechos ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.estrada_relatos/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.estrada_trechos/);
});

test('mapa vivo: validade por tipo (fiscalização expira em horas, dormida dura)', () => {
  const ha3h = new Date(AGORA - 3 * 60 * 60 * 1000).toISOString();
  assert.equal(relatoVigente(relato({ tipo: 'fiscalizacao', criado_em: ha3h }), AGORA), false);
  assert.equal(relatoVigente(relato({ tipo: 'dormida', criado_em: ha3h }), AGORA), true);
  assert.equal(relatoVigente(relato({ tipo: 'buraco', criado_em: ha3h }), AGORA), true);
});

test('mapa vivo: trilha vira trecho com distância/tempo/velocidade derivados', () => {
  // ~1,11 km em 60 s ≈ 66,7 km/h (0,01 grau de latitude).
  const trilha = [
    { frete_id: 'frete-1', latitude: -12.0, longitude: -45.8, captured_at: '2026-12-20T10:00:00Z' },
    { latitude: -12.01, longitude: -45.8, captured_at: '2026-12-20T10:01:00Z' },
    // salto de GPS (longe demais em 10 s) é descartado
    { latitude: -11.0, longitude: -45.8, captured_at: '2026-12-20T10:01:10Z' },
  ];
  const trechos = derivarTrechos(trilha);
  assert.equal(trechos.length, 1);
  assert.ok(trechos[0].distancia_m > 1000 && trechos[0].distancia_m < 1200);
  assert.equal(trechos[0].tempo_s, 60);
  assert.ok(trechos[0].velocidade_media_kmh > 60 && trechos[0].velocidade_media_kmh < 72);
  assert.equal(trechos[0].amostras, 1);
});

test('mapa vivo: fundir trecho pondera pelas amostras', () => {
  const existente = {
    chave: 'a>b', distancia_m: 1000, tempo_s: 100, amostras: 3,
    velocidade_media_kmh: 36, ultima_amostra_em: '2026-12-19T10:00:00Z',
  };
  const novo = {
    chave: 'a>b', distancia_m: 2000, tempo_s: 100, amostras: 1,
    velocidade_media_kmh: 72, ultima_amostra_em: '2026-12-20T10:00:00Z',
  };
  const fundido = fundirTrecho(existente, novo);
  assert.equal(fundido.amostras, 4);
  assert.equal(fundido.distancia_m, 1250);
  assert.equal(fundido.tempo_s, 100);
  assert.equal(fundido.velocidade_media_kmh, 45);
});

test('mapa vivo: resumo separa condição predominante, alertas e apoio', () => {
  const resumo = resumirCondicoes([
    relato({ tipo: 'terra_ruim' }),
    relato({ id: 'r2', tipo: 'terra_ruim' }),
    relato({ id: 'r3', tipo: 'asfalto_bom' }),
    relato({ id: 'r4', tipo: 'dormida', observacao: 'Posto com pátio' }),
  ], AGORA);
  assert.equal(resumo.condicao_predominante.tipo, 'terra_ruim');
  assert.equal(resumo.alertas.length, 2);
  assert.equal(resumo.pontos_apoio.length, 1);
  assert.equal(resumo.pontos_apoio[0].observacao, 'Posto com pátio');
});

test('mapa vivo: registrar relato grava sem dado comercial e dedupe em 30 min', async () => {
  const db = criarDbFalso();
  const service = criarMapaVivoService(db);
  const primeiro = await service.registrarRelato({
    motoristaId: 'mot-1', tipo: 'atoleiro', latitude: -12.1, longitude: -45.8, agora: AGORA,
  });
  assert.equal(primeiro.duplicado, false);
  assert.equal(primeiro.relato.rotulo, 'Atoleiro');
  assert.equal('motorista_id' in primeiro.relato, false);
  const gravado = db.estado.estrada_relatos[0];
  assert.equal('empresa_id' in gravado, false);
  assert.equal('valor' in gravado, false);

  const repetido = await service.registrarRelato({
    motoristaId: 'mot-1', tipo: 'atoleiro', latitude: -12.101, longitude: -45.801, agora: AGORA,
  });
  assert.equal(repetido.duplicado, true);
  assert.equal(db.estado.estrada_relatos.length, 1);

  // Outro motorista na mesma célula é relato novo (confirma o ponto).
  const outro = await service.registrarRelato({
    motoristaId: 'mot-2', tipo: 'atoleiro', latitude: -12.1, longitude: -45.8, agora: AGORA,
  });
  assert.equal(outro.duplicado, false);
  assert.equal(db.estado.estrada_relatos.length, 2);
});

test('mapa vivo: relato com frete aprende trechos da trilha existente', async () => {
  const db = criarDbFalso({
    frete_localizacoes: [
      { frete_id: 'frete-1', latitude: -12.0, longitude: -45.8, captured_at: '2026-12-20T10:00:00Z' },
      { frete_id: 'frete-1', latitude: -12.01, longitude: -45.8, captured_at: '2026-12-20T10:01:00Z' },
      { frete_id: 'frete-1', latitude: -12.02, longitude: -45.8, captured_at: '2026-12-20T10:02:00Z' },
    ],
  });
  const service = criarMapaVivoService(db);
  const resultado = await service.registrarRelato({
    motoristaId: 'mot-1', tipo: 'terra_boa', latitude: -12.02, longitude: -45.8,
    freteId: 'frete-1', agora: AGORA,
  });
  assert.equal(resultado.trechos_atualizados, 2);
  assert.equal(db.estado.estrada_trechos.length, 2);
  assert.ok(db.estado.estrada_trechos.every((t) => t.velocidade_media_kmh > 0));
});

test('mapa vivo: consulta por raio filtra fora do raio e não expõe motorista', async () => {
  const db = criarDbFalso({
    estrada_relatos: [
      relato({ id: 'perto', tipo: 'buraco' }),
      relato({ id: 'longe', tipo: 'buraco', latitude: -13.5, longitude: -45.8 }),
    ],
  });
  const service = criarMapaVivoService(db);
  const resultado = await service.consultarRaio({
    latitude: -12.1, longitude: -45.8, raioKm: 25, agora: AGORA,
  });
  assert.equal(resultado.relatos.length, 1);
  assert.equal(resultado.alertas.length, 1);
  assert.equal(JSON.stringify(resultado).includes('mot-1'), false);
});

test('mapa vivo: consulta de rota usa corredor e estima tempo pelos trechos', async () => {
  const db = criarDbFalso({
    estrada_relatos: [
      relato({ id: 'na-rota', tipo: 'ponte', latitude: -12.05, longitude: -45.8 }),
      relato({ id: 'fora', tipo: 'ponte', latitude: -12.05, longitude: -44.8 }),
    ],
    estrada_trechos: [{
      chave: '-12.00,-45.80>-12.01,-45.80',
      celula_origem: '-12.00,-45.80',
      celula_destino: '-12.01,-45.80',
      centro_latitude: -12.05,
      centro_longitude: -45.8,
      distancia_m: 1112,
      tempo_s: 60,
      velocidade_media_kmh: 66.7,
      amostras: 4,
      ultima_amostra_em: '2026-12-20T10:00:00Z',
    }],
  });
  const service = criarMapaVivoService(db);
  const resultado = await service.consultarRota({
    origem: { latitude: -12.0, longitude: -45.8 },
    destino: { latitude: -12.1, longitude: -45.8 },
    corredorKm: 15,
    agora: AGORA,
  });
  assert.equal(resultado.relatos.length, 1);
  assert.equal(resultado.trechos.length, 1);
  assert.ok(resultado.distancia_reta_km > 10 && resultado.distancia_reta_km < 12);
  assert.ok(resultado.estimativa.tempo_estimado_min >= 9 && resultado.estimativa.tempo_estimado_min <= 11);
});

test('estradas/rotas: contrato exato do painel com origem+destino coordenados', async () => {
  const db = criarDbFalso({
    estrada_relatos: [
      relato({ id: 'a', tipo: 'atoleiro', latitude: -12.05, longitude: -45.8, observacao: 'Perto da ponte' }),
      relato({ id: 'b', tipo: 'terra_ruim', latitude: -12.06, longitude: -45.8 }),
      relato({ id: 'c', tipo: 'dormida', latitude: -12.04, longitude: -45.8 }),
    ],
    estrada_trechos: [{
      chave: '-12.00,-45.80>-12.01,-45.80', celula_origem: '-12.00,-45.80',
      celula_destino: '-12.01,-45.80', centro_latitude: -12.05, centro_longitude: -45.8,
      distancia_m: 1112, tempo_s: 60, velocidade_media_kmh: 66.7, amostras: 4,
      ultima_amostra_em: '2026-12-20T10:00:00Z',
    }],
  });
  const service = criarMapaVivoService(db);
  const resposta = await service.consultarEstradasRotas({
    origem: 'Fazenda A', destino: 'Porto B',
    origemCoords: { latitude: -12.0, longitude: -45.8 },
    destinoCoords: { latitude: -12.1, longitude: -45.8 },
    agora: AGORA,
  });
  assert.deepEqual(Object.keys(resposta).sort(), ['alertas', 'atualizado_em', 'fonte', 'rotas']);
  assert.equal(resposta.fonte, 'relatos de motoristas');
  assert.ok(resposta.atualizado_em);
  assert.equal(resposta.rotas.length, 1);
  const rota = resposta.rotas[0];
  assert.deepEqual(Object.keys(rota).sort(), [
    'alertas', 'condicoes', 'distancia_km', 'id', 'nome', 'tempo_min', 'velocidade_media_kmh',
  ]);
  assert.equal(rota.nome, 'Fazenda A → Porto B');
  assert.ok(rota.distancia_km > 10 && rota.distancia_km < 12);
  assert.ok(rota.tempo_min >= 9 && rota.tempo_min <= 11);
  assert.equal(rota.velocidade_media_kmh, 66.7);
  const atoleiro = rota.condicoes.find((c) => c.tipo === 'atoleiro');
  assert.deepEqual(Object.keys(atoleiro).sort(), ['descricao', 'severidade', 'tipo', 'trecho']);
  assert.equal(atoleiro.severidade, 'critica');
  assert.match(atoleiro.descricao, /Atoleiro/);
  // terra_ruim vira tipo 'terra' do painel, severidade media, e é alerta;
  // dormida é condição de apoio, não alerta.
  const terra = rota.condicoes.find((c) => c.tipo === 'terra');
  assert.equal(terra.severidade, 'media');
  assert.match(terra.descricao, /Terra ruim/);
  assert.deepEqual(rota.alertas.map((a) => a.tipo).sort(), ['atoleiro', 'terra']);
  assert.deepEqual(resposta.alertas, rota.alertas);
  assert.equal(JSON.stringify(resposta).includes('mot-1'), false);
});

test('estradas/rotas: só origem coordenada (contrato atual) não inventa distância/tempo', async () => {
  const db = criarDbFalso({
    estrada_relatos: [relato({ id: 'a', tipo: 'buraco', latitude: -12.1, longitude: -45.8 })],
  });
  const service = criarMapaVivoService(db);
  const resposta = await service.consultarEstradasRotas({
    origem: 'Fazenda A', destino: 'Porto B',
    origemCoords: { latitude: -12.1, longitude: -45.8 },
    agora: AGORA,
  });
  assert.equal(resposta.rotas.length, 1);
  assert.equal(resposta.rotas[0].distancia_km, null);
  assert.equal(resposta.rotas[0].tempo_min, null);
  assert.equal(resposta.rotas[0].velocidade_media_kmh, null);
  assert.equal(resposta.rotas[0].condicoes[0].tipo, 'buraco');
  assert.equal(resposta.rotas[0].condicoes[0].severidade, 'alta');
});

test('estradas/rotas: sem coordenada e sem relato responde vazio honesto', async () => {
  const service = criarMapaVivoService(criarDbFalso());
  const semCoord = await service.consultarEstradasRotas({
    origem: 'Fazenda A', destino: 'Porto B', agora: AGORA,
  });
  assert.deepEqual(semCoord.rotas, []);
  assert.deepEqual(semCoord.alertas, []);
  assert.equal(semCoord.fonte, 'relatos de motoristas');
  const comCoordSemRelato = await service.consultarEstradasRotas({
    origem: 'Fazenda A', destino: 'Porto B',
    origemCoords: { latitude: -12.1, longitude: -45.8 }, agora: AGORA,
  });
  assert.deepEqual(comCoordSemRelato.rotas, []);
});

test('estradas/rotas: coordenadas coladas no texto são aproveitadas', async () => {
  const db = criarDbFalso({
    estrada_relatos: [relato({ id: 'a', tipo: 'fiscalizacao', latitude: -12.1, longitude: -45.8 })],
  });
  const service = criarMapaVivoService(db);
  const resposta = await service.consultarEstradasRotas({
    origem: '-12.1000, -45.8000', destino: 'Porto B', agora: AGORA,
  });
  assert.equal(resposta.rotas.length, 1);
  assert.equal(resposta.alertas[0].tipo, 'fiscalizacao');
  assert.equal(resposta.alertas[0].severidade, 'media');
});

test('mapa vivo: sem migration 135 responde 503 mapa_vivo_schema_missing', async () => {
  const dbSemSchema = {
    from: () => {
      const q = {
        select: () => q, eq: () => q, gte: () => q, lte: () => q,
        order: () => q, limit: () => q,
        then: (resolve) => resolve({ data: null, error: { code: 'PGRST205', message: 'no table' } }),
      };
      return q;
    },
  };
  const service = criarMapaVivoService(dbSemSchema);
  await assert.rejects(
    service.consultarRaio({ latitude: -12.1, longitude: -45.8 }),
    (err) => err instanceof MapaVivoError && err.status === 503 && err.code === 'mapa_vivo_schema_missing',
  );
});

test('estradas/rotas: sem migration 135 responde contrato vazio (UI tolerante)', async () => {
  const dbSemSchema = {
    from: () => {
      const q = {
        select: () => q, eq: () => q, gte: () => q, lte: () => q,
        order: () => q, limit: () => q,
        then: (resolve) => resolve({ data: null, error: { code: 'PGRST205', message: 'no table' } }),
      };
      return q;
    },
  };
  const service = criarMapaVivoService(dbSemSchema);
  const resposta = await service.consultarEstradasRotas({
    origem: 'Fazenda A', destino: 'Porto B',
    origemCoords: { latitude: -12.1, longitude: -45.8 }, agora: AGORA,
  });
  assert.deepEqual(resposta.rotas, []);
  assert.deepEqual(resposta.alertas, []);
  assert.equal(resposta.fonte, 'relatos de motoristas');
  assert.ok(resposta.atualizado_em);
});
