'use strict';

// Frente D (segurança, 2026-12-19) — vazamentos de escopo por unidade:
// D1 Torre sincronizar só resolve em escopo pleno; D2 GET/ciência/assumir/
// adiar recortados pela unidade do frete; D3 listar/excluir motorista com
// guarda de unidade; D4 notificação de empresa recortada por unidade.
// Legado/empresa inteira (sem controle enforced) mantém o comportamento.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  escopoPleno,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
  membershipAlcancaUnidade,
} = require('../services/operationalScopeDomainService');

const limitado = (units, extra = {}) => ({
  mode: 'LIMITED', allowed_unit_ids: units, effective_filter_unit_ids: [],
  include_legacy_unscoped: false, ...extra,
});

// D1: quem pode resolver alerta ausente da derivação.
test('D1 escopo pleno resolve; restrito e seleção de unidade não', () => {
  for (const mode of ['SUPER_ADMIN', 'SUPER_ALL', 'LEGACY_COMPANY', 'GLOBAL', 'GLOBAL_CORPORATE']) {
    assert.equal(escopoPleno({ mode, effective_filter_unit_ids: [] }), true, mode);
    // Unidade selecionada = derivação parcial, mesmo para global/legado.
    assert.equal(escopoPleno({ mode, effective_filter_unit_ids: ['uni-1'] }), false, mode);
  }
  assert.equal(escopoPleno(limitado(['uni-1'])), false);
  assert.equal(escopoPleno({ mode: 'NO_ACCESS' }), false);
  assert.equal(escopoPleno(null), false);
  assert.equal(precisaRecorteUnidade(limitado(['uni-1'])), true);
  assert.equal(precisaRecorteUnidade({ mode: 'LEGACY_COMPANY', effective_filter_unit_ids: [] }), false);
});

// D2/D3: acesso à unidade do alerta/motorista.
test('D2/D3 restrito só acessa a própria unidade; legado nulo só com include_legacy', () => {
  const scope = limitado(['uni-1']);
  assert.equal(podeAcessarUnidadeNoRecorte(scope, 'uni-1'), true);
  assert.equal(podeAcessarUnidadeNoRecorte(scope, 'uni-2'), false);
  assert.equal(podeAcessarUnidadeNoRecorte(scope, null), false);
  assert.equal(podeAcessarUnidadeNoRecorte(limitado(['uni-1'], { include_legacy_unscoped: true }), null), true);
  assert.equal(podeAcessarUnidadeNoRecorte({ mode: 'NO_ACCESS', allowed_unit_ids: ['uni-1'] }, 'uni-1'), false);
  assert.equal(podeAcessarUnidadeNoRecorte(null, 'uni-1'), false);
});

test('D2/D3 pleno acessa qualquer unidade; seleção restringe até o pleno', () => {
  assert.equal(podeAcessarUnidadeNoRecorte({ mode: 'LEGACY_COMPANY', effective_filter_unit_ids: [] }, 'uni-9'), true);
  assert.equal(podeAcessarUnidadeNoRecorte({ mode: 'GLOBAL', effective_filter_unit_ids: [] }, null), true);
  const selecionado = { mode: 'GLOBAL', allowed_unit_ids: ['uni-1', 'uni-2'], effective_filter_unit_ids: ['uni-1'], include_legacy_unscoped: true };
  assert.equal(podeAcessarUnidadeNoRecorte(selecionado, 'uni-1'), true);
  assert.equal(podeAcessarUnidadeNoRecorte(selecionado, 'uni-2'), false);
  assert.equal(podeAcessarUnidadeNoRecorte(selecionado, null), false);
});

// D4: membership do destinatário alcança a unidade do evento.
test('D4 membership GLOBAL/LOCAL/REGIONAL alcança; outra filial e sem membership não', () => {
  const regional = [{ regiao_id: 'reg-1', unidade_operacional_id: 'uni-1', status: 'ativo' }];
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'GLOBAL', status: 'ativo' }], [], 'uni-2'), true);
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', status: 'ativo' }], [], 'uni-1'), true);
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', status: 'ativo' }], [], 'uni-1'), false);
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'REGIONAL', regiao_operacional_id: 'reg-1', status: 'ativo' }], regional, 'uni-1'), true);
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'REGIONAL', regiao_operacional_id: 'reg-1', status: 'ativo' }], regional, 'uni-2'), false);
  assert.equal(membershipAlcancaUnidade([{ scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', status: 'inativo' }], [], 'uni-1'), false);
  assert.equal(membershipAlcancaUnidade([], [], 'uni-1'), false);
  // Sem unidade informada = evento de empresa, sem recorte.
  assert.equal(membershipAlcancaUnidade([], [], null), true);
});

// Fiação: guardas presentes nos pontos certos (antes de resolver/apagar).
function fonte(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

test('D1/D2 Torre: sincronizar resolve só pleno; leitura/ação recortadas', () => {
  const torre = fonte('routes/torre.js');
  assert.match(torre, /escopoPleno\(operationalScope\)/);
  // Frente K: listagem paginada recorta por unidade lote a lote (o limite
  // de 500 não vale mais antes do filtro); recorte segue em torreAlertService.
  assert.match(torre, /listarAlertasAbertos\(supabase, \{ empresaId: alvo, escaladosSuper, scope \}\)/);
  assert.match(fonte('services/torreAlertService.js'), /filtrarAlertasPorEscopo\(db, pagina, empresaId, scope\)/);
  assert.match(torre, /podeAcessarUnidadeNoRecorte\(scope, unidade\)/);
  // Notificação S1/S2 carrega a unidade do frete (D4).
  assert.match(torre, /unidade_operacional_id: unidadesFretes\.get/);
});

test('D3 admin: lista recortada e delete com guarda antes de apagar', () => {
  const admin = fonte('controllers/adminController.js');
  assert.match(admin, /precisaRecorteUnidade\(scope\)/);
  const guarda = admin.indexOf('motorista fora do seu escopo de unidade');
  const primeiroDelete = admin.indexOf("from('despesas').delete()");
  assert.ok(guarda > 0 && primeiroDelete > guarda, 'guarda de unidade antes do primeiro delete');
});

test('D4 notificações: recorte só com unidade e modo enforced', () => {
  const notif = fonte('services/notificacaoService.js');
  assert.match(notif, /filtrarPorUnidade\(/);
  assert.match(notif, /operational_scope_mode.*!== 'enforced'/s);
  assert.match(notif, /membershipAlcancaUnidade\(/);
});
