'use strict';

// Frente F (pós-aceite 2026-12-19): peso 35 t sumia do Gerenciamento/
// Torre. Trava: payload preserva toneladas em qualquer modalidade,
// fallback de leitura do frete legado deriva da oferta aceita e a Torre
// expõe toneladas só sob a mesma visibilidade financeira do valor.

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFreightInsertPayload } = require('../services/freights/freightCreationService');
const {
  derivarToneladasOfertaAceita,
  enriquecerToneladasFretesLegados,
} = require('../services/freights/pesoFreteLegado');
const { montarTorreControle } = require('../utils/torreControle');

const motoristaBase = { placa_veiculo: 'ABC1D23', percentual_comissao: 12, paga_comissao: true, empresa_id: 'e-1' };

test('payload valor fixo preserva toneladas positivas (peso é dado operacional)', () => {
  const { payload } = buildFreightInsertPayload({
    body: { origem: 'LEM', destino: 'Barreiras', modalidade_calculo: 'valor_fixo', valor_frete: 5000, toneladas: 35 },
    motoristaId: 'm-1', motorista: motoristaBase, empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(payload.toneladas, 35);
  assert.equal(payload.valor_frete, 5000);
});

test('payload por_km preserva toneladas; sem toneladas continua null', () => {
  const comPeso = buildFreightInsertPayload({
    body: { origem: 'A', destino: 'B', modalidade_calculo: 'por_km', valor_km: 5, km_inicial: 1000, toneladas: 12.5 },
    motoristaId: 'm-1', motorista: motoristaBase, empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(comPeso.payload.toneladas, 12.5);
  const semPeso = buildFreightInsertPayload({
    body: { origem: 'A', destino: 'B', modalidade_calculo: 'valor_fixo', valor_frete: 1000 },
    motoristaId: 'm-1', motorista: motoristaBase, empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(semPeso.payload.toneladas, null);
});

test('fallback legado: frações vencem, depois estimadas, capacidade e 1 caminhão', () => {
  assert.equal(
    derivarToneladasOfertaAceita(
      { fracoes: [{ peso_kg: 8000 }, { peso_kg: 12000 }], toneladas_estimadas: 35, capacidade_kg: 30000 },
      { peso_total_kg: 35000, caminhoes_necessarios: 1 },
    ),
    20,
  );
  assert.equal(
    derivarToneladasOfertaAceita(
      { fracoes: [], toneladas_estimadas: 35, capacidade_kg: 40000 },
      { peso_total_kg: 35000, caminhoes_necessarios: 1 },
    ),
    35,
  );
  assert.equal(
    derivarToneladasOfertaAceita(
      { fracoes: [], toneladas_estimadas: null, capacidade_kg: 20000 },
      { peso_total_kg: 35000, caminhoes_necessarios: 2 },
    ),
    20,
  );
  assert.equal(
    derivarToneladasOfertaAceita(
      { fracoes: [], toneladas_estimadas: null, capacidade_kg: null },
      { peso_total_kg: 35000, caminhoes_necessarios: 1 },
    ),
    35,
  );
  // Sem base honesta (vários caminhões, capacidade desconhecida): null.
  assert.equal(
    derivarToneladasOfertaAceita(
      { fracoes: [], toneladas_estimadas: null, capacidade_kg: null },
      { peso_total_kg: 35000, caminhoes_necessarios: 2 },
    ),
    null,
  );
});

function fakeSupabase({ ofertas = [], chamadas = [], erroOfertas = null } = {}) {
  return {
    from(tabela) {
      const b = {
        select() { return b; },
        in() { return b; },
        then(resolve) {
          if (tabela === 'freight_call_offers') {
            return Promise.resolve(erroOfertas ? { data: null, error: erroOfertas } : { data: ofertas, error: null }).then(resolve);
          }
          return Promise.resolve({ data: chamadas, error: null }).then(resolve);
        },
      };
      return b;
    },
  };
}

test('enriquecer: frete legado ganha peso da oferta; quem já tem peso não muda; sem mutar entrada', async () => {
  const fretes = [
    { id: 'f-legado', empresa_id: 'e-1', toneladas: null },
    { id: 'f-novo', empresa_id: 'e-1', toneladas: 10 },
    { id: 'f-sem-oferta', empresa_id: 'e-1', toneladas: null },
  ];
  const supabase = fakeSupabase({
    ofertas: [{
      frete_id: 'f-legado', call_id: 'c-1', empresa_id: 'e-1',
      fracoes: [], toneladas_estimadas: null, capacidade_kg: null,
    }],
    chamadas: [{ id: 'c-1', peso_total_kg: 35000, caminhoes_necessarios: 1 }],
  });
  const out = await enriquecerToneladasFretesLegados(supabase, fretes);
  assert.equal(out[0].toneladas, 35);
  assert.equal(out[1].toneladas, 10);
  assert.equal(out[2].toneladas, null);
  assert.equal(fretes[0].toneladas, null); // entrada intacta
});

test('enriquecer: oferta de outra empresa não cruza tenant; falha degrada para null', async () => {
  const fretes = [{ id: 'f-1', empresa_id: 'e-1', toneladas: null }];
  const outraEmpresa = fakeSupabase({
    ofertas: [{
      frete_id: 'f-1', call_id: 'c-1', empresa_id: 'e-2',
      fracoes: [], toneladas_estimadas: 35, capacidade_kg: null,
    }],
  });
  assert.equal((await enriquecerToneladasFretesLegados(outraEmpresa, fretes))[0].toneladas, null);

  const falhando = fakeSupabase({ erroOfertas: { message: 'boom' } });
  assert.equal((await enriquecerToneladasFretesLegados(falhando, fretes))[0].toneladas, null);
});

const freteTorre = (extra = {}) => ({
  id: 'f-1', empresa_id: 'e-1', motorista_id: 'm-1', data: '2026-12-19',
  origem: 'LEM', destino: 'Barreiras', placa: 'ABC1D23', status: 'ativo',
  valor_frete: 5000, toneladas: 35,
  motoristas: { usuarios: { nome: 'Pedro' } },
  ...extra,
});

test('Torre expõe toneladas só com visibilidade financeira (mesma do valor)', () => {
  const comVisao = montarTorreControle({
    fretes: [freteTorre()], ocorrencias: [], epods: [], evidencias: [],
    localizacoes: [], localizacaoEstados: [], financialVisibility: true,
  }).itens[0];
  assert.equal(comVisao.toneladas, 35);
  assert.equal(comVisao.valor_frete, 5000);

  const semVisao = montarTorreControle({
    fretes: [freteTorre()], ocorrencias: [], epods: [], evidencias: [],
    localizacoes: [], localizacaoEstados: [], financialVisibility: false,
  }).itens[0];
  assert.equal('toneladas' in semVisao, false);
  assert.equal('valor_frete' in semVisao, false);

  const semPeso = montarTorreControle({
    fretes: [freteTorre({ toneladas: null })], ocorrencias: [], epods: [], evidencias: [],
    localizacoes: [], localizacaoEstados: [], financialVisibility: true,
  }).itens[0];
  assert.equal(semPeso.toneladas, null);
});
