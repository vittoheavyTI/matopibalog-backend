'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fiscal = require('../services/fiscal/reformaTributariaService');
const {
  TEMPLATE_KEYS, TEMPLATE_BASELINE_ALLOW, PERMISSION_KEYS,
} = require('../services/permissions/permissionRegistry');

test('fases da transição: 2026 teste, 2027 CBS plena, 2029-2032 fatores, 2033 extinção', () => {
  assert.equal(fiscal.fasePorAno(2026).id, 'teste_2026');
  assert.equal(fiscal.fasePorAno(2027).id, 'cbs_plena_2027_2028');
  assert.equal(fiscal.fasePorAno(2028).id, 'cbs_plena_2027_2028');
  assert.equal(fiscal.fasePorAno(2030).id, 'transicao_2029_2032');
  assert.equal(fiscal.fasePorAno(2033).id, 'pleno_2033');
  assert.equal(fiscal.icmsIssFatorDoAno(2027), 1);
  assert.equal(fiscal.icmsIssFatorDoAno(2029), 0.9);
  assert.equal(fiscal.icmsIssFatorDoAno(2032), 0.6);
  assert.equal(fiscal.icmsIssFatorDoAno(2033), 0);
  assert.throws(() => fiscal.fasePorAno(2025), /Ano de vigência inválido/);
});

test('alíquotas: 2026 CBS 0,9/IBS 0,1; 2027 referência menos 0,1 e IBS 0,05+0,05', () => {
  const a2026 = fiscal.aliquotasDoAno(2026);
  assert.deepEqual(
    { cbs: a2026.cbs, e: a2026.ibsEstadual, m: a2026.ibsMunicipal },
    { cbs: 0.9, e: 0.1, m: 0 },
  );
  const a2027 = fiscal.aliquotasDoAno(2027);
  assert.equal(a2027.cbs, 11.2); // referência TCU 11,3 - 0,1 (art. 347)
  assert.equal(a2027.ibsEstadual, 0.05);
  assert.equal(a2027.ibsMunicipal, 0.05);
  // 2029+: IBS de referência ainda não parametrizado = pendente, não inventado
  const a2029 = fiscal.aliquotasDoAno(2029);
  assert.equal(a2029.ibsEstadual, null);
  assert.ok(a2029.pendentes.includes('ibsEstadualReferencia2029'));
});

test('perfil e parâmetros: validação pt-BR e rejeição de valores inválidos', () => {
  const perfil = fiscal.normalizarPerfil({ regime: 'lucro_presumido', uf: 'ba', cnaePrincipal: '4930-2/02', emiteCte: true });
  assert.equal(perfil.uf, 'BA');
  assert.equal(perfil.emiteCte, true);
  assert.throws(() => fiscal.normalizarPerfil({ regime: 'inventado' }), /Regime tributário desconhecido/);
  assert.throws(() => fiscal.normalizarPerfil({ uf: 'XX' }), /UF inválida/);
  assert.throws(() => fiscal.normalizarPerfil({ cnaePrincipal: 'abc' }), /CNAE principal inválido/);
  assert.throws(() => fiscal.normalizarParametros({ cbsReferencia2027: 150 }), /cbsReferencia2027 inválido/);
  const params = fiscal.normalizarParametros({ aliquotaIcmsFrete: '12' });
  assert.equal(params.aliquotaIcmsFrete, 12);
  assert.equal(params.cbsReferencia2027, 11.3); // padrão TCU preservado
});

test('simulador 2027 regime regular: débitos, créditos e diferença rotulados como estimativa', () => {
  const r = fiscal.simularImpactoFrete(
    { ano: 2027, valorFrete: 10000, custosCreditaveis: 4000, valorAutonomo: 2000, margemAtualPct: 15 },
    { regime: 'lucro_presumido' },
    {
      ...fiscal.PARAMETROS_PADRAO,
      aliquotaPisCofinsAtual: 3.65, aliquotaIcmsFrete: 12,
      percentualCustosCreditaveis: 80, creditoPresumidoAutonomoCbs: 5,
    },
  );
  assert.equal(r.estimativa, true);
  assert.equal(r.debitos.cbs, 1120);
  assert.equal(r.debitos.ibsEstadual, 5);
  assert.equal(r.debitos.pisCofins, 0); // extinto em 2027
  assert.equal(r.debitos.icmsIssResidual, 1200); // ICMS integral até 2028
  assert.ok(r.creditos.total > 0);
  assert.equal(r.cargaAtualEstimada, 1565);
  assert.ok(r.diferencaEstimada > 0);
  assert.ok(r.precoSugeridoManterLiquido > 10000);
  assert.ok(r.margemNovaEstimadaPct < 15);
  assert.ok(r.avisos.some((a) => /não é apuração/.test(a)));
});

test('simulador: Simples puro não gera débito separado; 2026 é destaque de teste', () => {
  const simples = fiscal.simularImpactoFrete(
    { ano: 2027, valorFrete: 5000 }, { regime: 'simples_nacional' }, fiscal.PARAMETROS_PADRAO,
  );
  assert.equal(simples.debitos.cbs, null);
  assert.equal(simples.cargaNovaLiquidaEstimada, null);
  assert.ok(simples.avisos.some((a) => /dentro do DAS/.test(a)));

  const teste = fiscal.simularImpactoFrete(
    { ano: 2026, valorFrete: 5000 }, { regime: 'lucro_real' },
    { ...fiscal.PARAMETROS_PADRAO, aliquotaPisCofinsAtual: 9.25, aliquotaIcmsFrete: 12 },
  );
  assert.equal(teste.debitos.cbs, 45);
  assert.equal(teste.debitos.ibsEstadual, 5);
  assert.equal(teste.debitos.pisCofins, 462.5); // segue integral em 2026
  assert.ok(teste.avisos.some((a) => /ano de teste/.test(a)));
});

test('destaque de documento preparado sem emissão (gate fiscal fechado)', () => {
  const d = fiscal.montarDestaqueDocumento(
    { tipo: 'CT-e', ano: 2027, valorOperacao: 10000 },
    { regime: 'lucro_presumido' }, fiscal.PARAMETROS_PADRAO,
  );
  assert.equal(d.cbs.valor, 1120);
  assert.equal(d.ibsEstadual.valor, 5);
  assert.equal(d.emissao, 'bloqueada_gate_fiscal');
  assert.match(d.localOperacao, /art\. 11, VII/);
  assert.throws(
    () => fiscal.montarDestaqueDocumento({ tipo: 'NF-e', ano: 2027, valorOperacao: 0 }),
    /valor da operação/,
  );
});

test('calendário: marcos oficiais com status por proximidade', () => {
  const cal = fiscal.calendarioComStatus(new Date('2026-12-12T12:00:00Z'));
  const jan2027 = cal.find((i) => i.data === '2027-01-01');
  assert.equal(jan2027.status, 'proximo');
  assert.match(jan2027.titulo, /PIS\/Pasep e Cofins extintos/);
  assert.equal(cal.find((i) => i.data === '2026-08-03').status, 'passado');
  assert.equal(cal.find((i) => i.data === '2033-01-01').status, 'futuro');
  for (const item of cal) assert.ok(item.fonte && item.acao, item.data);
});

test('persistência: fallback pré-migration e auditoria antes/depois', async () => {
  const semTabela = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '42P01', message: 'relation does not exist' } }) }) }),
    }),
  };
  const leitura = await fiscal.obterConfiguracao(semTabela, { empresaId: 'e1' });
  assert.equal(leitura.available, false);
  assert.equal(leitura.parametros.cbsReferencia2027, 11.3);
  await assert.rejects(
    fiscal.salvarConfiguracao(semTabela, { empresaId: 'e1', perfil: {}, parametros: {} }),
    /migration 096/,
  );

  const inseridos = [];
  const comTabela = {
    from: (tabela) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: (linha) => ({
        select: () => ({
          single: async () => ({
            data: { perfil: linha.perfil, parametros: linha.parametros, updated_at: '2026-12-12', updated_by: linha.updated_by },
            error: null,
          }),
        }),
      }),
      insert: async (linha) => { inseridos.push({ tabela, linha }); return { error: null }; },
    }),
  };
  const salvo = await fiscal.salvarConfiguracao(comTabela, {
    empresaId: 'e1', actorId: 'u1',
    perfil: { regime: 'simples_hibrido', uf: 'BA' },
    parametros: { aliquotaIcmsFrete: 12 },
  });
  assert.equal(salvo.perfil.regime, 'simples_hibrido');
  assert.equal(inseridos.length, 1);
  assert.equal(inseridos[0].tabela, 'empresa_configuracao_fiscal_events');
  assert.equal(inseridos[0].linha.actor_id, 'u1');
  assert.equal(inseridos[0].linha.new_config.parametros.aliquotaIcmsFrete, 12);
});

test('permissões finance.tax.* registradas e concedidas aos perfis certos', () => {
  assert.ok(PERMISSION_KEYS.includes('finance.tax.view'));
  assert.ok(PERMISSION_KEYS.includes('finance.tax.manage'));
  for (const k of [TEMPLATE_KEYS.ADMINISTRADOR, TEMPLATE_KEYS.FINANCEIRO]) {
    assert.ok(TEMPLATE_BASELINE_ALLOW[k].includes('finance.tax.view'), k);
    assert.ok(TEMPLATE_BASELINE_ALLOW[k].includes('finance.tax.manage'), k);
  }
  // Poda 2026-12-20: Gestor/Comercial sem tributação (é do Financeiro/Admin).
  for (const k of [TEMPLATE_KEYS.GESTOR, TEMPLATE_KEYS.COMERCIAL]) {
    assert.ok(!TEMPLATE_BASELINE_ALLOW[k].includes('finance.tax.view'), k);
    assert.ok(!TEMPLATE_BASELINE_ALLOW[k].includes('finance.tax.manage'), k);
  }
  assert.ok(!TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.MOTORISTA].includes('finance.tax.view'));
});

test('migration 096 paridade: tabelas, RLS e seed de permissões', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '096_reforma_tributaria_preparo.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.empresa_configuracao_fiscal /);
  assert.match(sql, /empresa_configuracao_fiscal_events/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /'finance\.tax\.view'/);
  assert.match(sql, /'finance\.tax\.manage'/);
  assert.match(sql, /'administrador', 'gestor', 'financeiro'/);
  assert.match(sql, /ON CONFLICT \(template_id, permission_key\)/);
});
