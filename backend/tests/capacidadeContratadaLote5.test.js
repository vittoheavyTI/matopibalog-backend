'use strict';
// Lote 5 (2026-12-14): capacidade contratada ligada ao gate real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  tetoNegociacao, resolverLimiteEfetivo, resumirUso,
  avaliarContratacao, revalidarTrocaPlano, avaliarConversaoTipo,
} = require('../services/capacidadeContratadaService');
const { avaliarLimiteMotoristas, montarErroLimiteMotoristas } = require('../services/planoLimiteService');
const { avaliarElegibilidadeFaturaRecorrente, MOTIVOS } = require('../services/faturaRecorrenteDomainService');

const START = { id: 'p1', nome: 'Start', categoria: 'empresa', preco_mensal: 299.9, capacidade_inclusa: 5, preco_motorista_extra: 100, limite_motoristas: 40, limite_negociacao: null };
const SOLO = { id: 'p2', nome: 'Solo', categoria: 'autonomo', preco_mensal: 99.9, capacidade_inclusa: 1, preco_motorista_extra: null, limite_motoristas: 1 };

function mockGate(empresa, totalAtual) {
  return {
    from(table) {
      const b = {
        select: () => b, eq: () => b, in: () => b,
        maybeSingle: () => Promise.resolve({ data: empresa, error: null }),
        then: (f, r) => Promise.resolve(table === 'motoristas' ? { count: totalAtual, error: null } : { data: empresa, error: null }).then(f, r),
      };
      return b;
    },
  };
}

test('gate: quantidade contratada manda sobre o limite do plano', async () => {
  const empresa = { plano_id: 'p1', quantidade_contratada: 7, planos: { nome: 'Start', limite_motoristas: 40, capacidade_inclusa: 5 } };
  const cheio = await avaliarLimiteMotoristas(mockGate(empresa, 7), 'e1');
  assert.equal(cheio.ok, false);
  assert.equal(cheio.limite, 7);
  assert.equal(cheio.fonteLimite, 'quantidade_contratada');
  assert.match(montarErroLimiteMotoristas(cheio).message, /capacidade contratada é de 7/);
  const livre = await avaliarLimiteMotoristas(mockGate(empresa, 6), 'e1');
  assert.equal(livre.ok, true);
  assert.equal(livre.vagasDisponiveis, 1);
});

test('gate: sem quantidade contratada, fonte declarada (capacidade inclusa)', () => {
  assert.deepEqual(
    resolverLimiteEfetivo({ empresa: {}, plano: START }),
    { limite: 5, fonte: 'capacidade_inclusa', ilimitado: false },
  );
  assert.equal(resolverLimiteEfetivo({ empresa: {}, plano: { requer_negociacao: true } }).ilimitado, true);
});

test('uso real × contratado', () => {
  assert.deepEqual(resumirUso({ quantidadeContratada: 5, usoReal: 7 }),
    { quantidade_contratada: 5, uso_real: 7, vagas_disponiveis: 0, acima_do_contratado: true, excedente: 2 });
});

test('contratar abaixo do uso: bloqueia sem confirmação+motivo, libera com os dois', () => {
  const sem = avaliarContratacao({ quantidade: 3, usoReal: 5, plano: START });
  assert.equal(sem.ok, false);
  assert.equal(sem.codigo, 'abaixo_do_uso');
  const semMotivo = avaliarContratacao({ quantidade: 3, usoReal: 5, plano: START, confirmarAbaixoDoUso: true });
  assert.equal(semMotivo.ok, false);
  const com = avaliarContratacao({ quantidade: 3, usoReal: 5, plano: START, confirmarAbaixoDoUso: true, motivo: 'redução combinada' });
  assert.equal(com.ok, true);
  assert.equal(com.abaixo_do_uso, true);
});

test('teto respeita limite_negociacao do plano (não fixo em 40)', () => {
  assert.equal(tetoNegociacao(START), 40);
  assert.equal(tetoNegociacao({ limite_negociacao: 10 }), 10);
  const r = avaliarContratacao({ quantidade: 11, usoReal: 0, plano: { ...START, limite_negociacao: 10 } });
  assert.equal(r.ok, false);
  assert.equal(r.requer_negociacao, true);
  assert.equal(r.teto_negociacao, 10);
});

test('plano sem extra não acomoda acima da inclusa (sem queda para preço base)', () => {
  const r = avaliarContratacao({ quantidade: 2, usoReal: 1, plano: SOLO });
  assert.equal(r.ok, false);
  assert.equal(r.codigo, 'plano_nao_acomoda');
});

test('troca de plano revalida contratado × uso', () => {
  const empresa = { quantidade_contratada: 7 };
  assert.equal(revalidarTrocaPlano({ empresa, planoNovo: START, usoReal: 7 }).ok, true);
  const naoAcomoda = revalidarTrocaPlano({ empresa, planoNovo: { ...SOLO, categoria: 'empresa' }, usoReal: 7 });
  assert.equal(naoAcomoda.ok, false);
  assert.match(naoAcomoda.message, /Troca de plano bloqueada/);
  const abaixo = revalidarTrocaPlano({ empresa: { quantidade_contratada: 3 }, planoNovo: START, usoReal: 5 });
  assert.equal(abaixo.ok, false);
  assert.equal(abaixo.codigo, 'troca_plano_abaixo_do_uso');
});

test('recorrência: contratado acima da inclusa sem extra NÃO cobra preço base', () => {
  const empresa = {
    id: 'e1', status: 'ativo', asaas_customer_id: 'cus_1', quantidade_contratada: 3,
  };
  const plano = { id: 'p2', ativo: true, preco_mensal: 99.9, capacidade_inclusa: 1, preco_motorista_extra: null, limite_motoristas: 1 };
  const r = avaliarElegibilidadeFaturaRecorrente({ empresa, plano, faturasExistentes: [], dataReferencia: new Date('2026-12-14') });
  assert.equal(r.resultado, 'pular');
  assert.equal(r.motivo, MOTIVOS.CAPACIDADE_SEM_PRECO_EXTRA);
});

test('conversão guiada: pré-checagens, confirmação digitada, vigência, sem cobrança', () => {
  const empresa = { nome: 'Vale do Cerrado', tipo: 'transportadora', plano_id: 'p1', quantidade_contratada: 5 };
  const ok = avaliarConversaoTipo({
    empresa, tipoDestino: 'autonomo', planoDestino: SOLO, usoReal: 1,
    motivo: 'virou autônomo', confirmacao: 'vale do cerrado',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.quantidade_destino, 1);
  assert.equal(ok.imediata, true);
  assert.equal(ok.cobranca_real, false);

  const usoAlto = avaliarConversaoTipo({
    empresa, tipoDestino: 'autonomo', planoDestino: SOLO, usoReal: 4,
    motivo: 'virou autônomo', confirmacao: 'Vale do Cerrado',
  });
  assert.equal(usoAlto.ok, false);
  assert.ok(usoAlto.bloqueios.some((b) => /reduzir o uso/.test(b)));

  const confirmacaoErrada = avaliarConversaoTipo({
    empresa: { ...empresa, tipo: 'autonomo', quantidade_contratada: 1 },
    tipoDestino: 'transportadora', planoDestino: START, quantidadeDestino: 5, usoReal: 1,
    motivo: 'cresceu', confirmacao: 'outro nome',
  });
  assert.equal(confirmacaoErrada.ok, false);

  const futura = avaliarConversaoTipo({
    empresa: { ...empresa, tipo: 'autonomo', quantidade_contratada: 1 },
    tipoDestino: 'transportadora', planoDestino: START, quantidadeDestino: 5, usoReal: 1,
    motivo: 'cresceu', confirmacao: 'Vale do Cerrado', vigencia: '2099-01-01',
  });
  assert.equal(futura.ok, true);
  assert.equal(futura.imediata, false);

  const retroativa = avaliarConversaoTipo({
    empresa, tipoDestino: 'autonomo', planoDestino: SOLO, usoReal: 1,
    motivo: 'x y z', confirmacao: 'Vale do Cerrado', vigencia: '2020-01-01',
  });
  assert.equal(retroativa.ok, false);

  const planoIncompativel = avaliarConversaoTipo({
    empresa, tipoDestino: 'autonomo', planoDestino: START, usoReal: 1,
    motivo: 'virou autônomo', confirmacao: 'Vale do Cerrado',
  });
  assert.equal(planoIncompativel.ok, false);
});

test('migration 107 aditiva e job idempotente presentes', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '107_conversao_tipo_conta.sql'), 'utf8');
  assert.match(mig, /ADD COLUMN IF NOT EXISTS tipo_pendente/);
  assert.doesNotMatch(mig, /DROP TABLE|DELETE FROM/i);
  const job = fs.readFileSync(path.join(__dirname, '..', 'jobs', 'aplicarConversoesTipo.js'), 'utf8');
  assert.match(job, /tipo_pendente', empresa\.tipo_pendente/);
});
