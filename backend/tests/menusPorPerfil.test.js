'use strict';
// Auditoria de menus por perfil (2026-12-22): menu, rota direta e API usam a
// mesma permissão efetiva. Seed antigo amplo no banco NÃO concede menu fora
// da função; liberação explícita da empresa (override/liberadas) preserva
// empresa de uma pessoa que acumulou funções.
const test = require('node:test');
const assert = require('node:assert/strict');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');
const { computeEffectivePermissions } = require('../services/permissions/permissionResolver');

// Chave que abre cada menu (Sidebar/App/API coerentes).
const MENU = {
  gerenciamento: 'freight.view', frota: 'fleet.view',
  solicitacoes: 'shipper_portal.requests.review', campanhas: 'campaign.view',
  rede: 'partner_network.view', torre: 'reports.operational.view',
  mesa: 'freight.create', historico: 'reports.financial.view',
  auditoria: 'audit.view', motoristas: 'drivers.view',
  assinaturas: 'documents.manage', usuarios: 'users.view',
  faturas: 'finance.saas.view', fiscal: 'finance.tax.view',
  configuracoes: 'company.settings.view',
};
const TODAS = Object.values(MENU);

function efetivo(stableKey, extra = {}) {
  // Template do banco com seed amplo (todas as chaves de menu marcadas).
  const permissions = Object.fromEntries(TODAS.map((k) => [k, true]));
  return computeEffectivePermissions({
    user: { id: 'u1', tipo: 'admin', empresa_id: 'e1' },
    template: { stable_key: stableKey, permissions, liberadas: extra.liberadas || {} },
    overrides: extra.overrides || {},
    entitlements: { fleet: true, operation_campaign: true, partner_network: true, painel_administrador: true },
  }).permissions;
}
const ve = (p, menu) => p[MENU[menu]] === true;

test('comercial: Mesa/Gerenciamento/Solicitações/Frota/Motoristas leitura; sem Torre/Assinaturas/Configurações', () => {
  const p = efetivo('comercial');
  for (const m of ['gerenciamento', 'frota', 'solicitacoes', 'mesa', 'motoristas']) assert.equal(ve(p, m), true, m);
  for (const m of ['torre', 'assinaturas', 'configuracoes', 'usuarios', 'faturas', 'fiscal', 'historico', 'auditoria']) assert.equal(ve(p, m), false, m);
});

test('operador e gerentes: Torre/Mesa da operação; sem Assinaturas/Configurações', () => {
  for (const k of ['operador', 'gerente_frota', 'gerente_filial', 'gerente_regional', 'gerente_nacional']) {
    const p = efetivo(k);
    assert.equal(ve(p, 'torre'), true, `${k} torre`);
    assert.equal(ve(p, 'assinaturas'), false, `${k} assinaturas`);
    assert.equal(ve(p, 'configuracoes'), false, `${k} configuracoes`);
  }
});

test('financeiro: fiscal/faturas/histórico; sem Torre/Configurações/Mesa', () => {
  const p = efetivo('financeiro');
  for (const m of ['fiscal', 'faturas', 'historico', 'gerenciamento', 'motoristas']) assert.equal(ve(p, m), true, m);
  for (const m of ['torre', 'configuracoes', 'mesa', 'assinaturas', 'frota']) assert.equal(ve(p, m), false, m);
});

test('gestor: comanda operação e vê Configurações; fiscal operacional é do Financeiro', () => {
  const p = efetivo('gestor');
  for (const m of ['torre', 'mesa', 'configuracoes', 'assinaturas', 'usuarios']) assert.equal(ve(p, m), true, m);
  assert.equal(p['finance.operational.view'], false);
  assert.equal(ve(p, 'faturas'), false);
});

test('analistas: só fila/conversas (+usuários no Sênior); sem menus internos da empresa', () => {
  for (const k of ['analista_suporte', 'analista_junior_suporte_ti', 'analista_pleno_suporte_ti', 'analista_senior_gerente_suporte_ti']) {
    const p = efetivo(k);
    for (const m of ['gerenciamento', 'torre', 'motoristas', 'configuracoes', 'auditoria', 'mesa', 'frota']) {
      assert.equal(ve(p, m), false, `${k} ${m}`);
    }
  }
  assert.equal(ve(efetivo('analista_senior_gerente_suporte_ti'), 'usuarios'), true);
});

test('administrador mantém tudo; embarcador interno não vê nada', () => {
  const adm = efetivo('administrador');
  for (const m of Object.keys(MENU)) assert.equal(ve(adm, m), true, m);
  const emb = efetivo('embarcador');
  for (const m of Object.keys(MENU)) assert.equal(ve(emb, m), false, m);
});

test('exceção liberada preserva empresa de uma pessoa (override e perfil editado)', () => {
  const porOverride = efetivo('comercial', { overrides: { 'reports.operational.view': 'allow' } });
  assert.equal(ve(porOverride, 'torre'), true);
  const porPerfil = efetivo('comercial', { liberadas: { 'company.settings.view': true } });
  assert.equal(ve(porPerfil, 'configuracoes'), true);
  const negado = efetivo('comercial', { overrides: { 'reports.operational.view': 'deny' }, liberadas: { 'reports.operational.view': true } });
  assert.equal(ve(negado, 'torre'), false);
});

test('baseline novo não nasce com menu fora da função', () => {
  const fora = {
    comercial: ['company.settings.view', 'documents.manage', 'reports.operational.view'],
    operador: ['company.settings.view', 'documents.manage'],
    gerente_frota: ['company.settings.view', 'documents.manage'],
    gerente_filial: ['company.settings.view', 'documents.manage'],
    gerente_regional: ['company.settings.view', 'documents.manage'],
    gerente_nacional: ['company.settings.view', 'documents.manage'],
    financeiro: ['company.settings.view', 'reports.operational.view'],
    gestor: ['finance.operational.view'],
  };
  for (const [k, chaves] of Object.entries(fora)) {
    for (const c of chaves) assert.ok(!TEMPLATE_BASELINE_ALLOW[k].includes(c), `${k} sem ${c}`);
  }
});
