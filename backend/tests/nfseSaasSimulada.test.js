'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const n = require('../services/fiscalSaas/nfseSaasSimulada');

// Fixtures fictícias de homologação (dígitos verificadores válidos, empresas inexistentes).
const PERFIL = {
  entidade: {
    id: 'entidade-teste', razao_social: 'Matopiba Teste LTDA', cnpj: '11.222.333/0001-81',
    inscricao_municipal: '12345', municipio_ibge: '2919553', uf: 'BA',
  },
  regime: 'simples_nacional', codigo_servico: '1.05',
  descricao_servico: 'Assinatura de software de gestão logística (teste)',
  aliquota_iss: 2, politica_trigger: 'pagamento_confirmado', versao: 1, vigente_desde: '2026-12-01',
};
const EVENTO = {
  origem_tipo: 'assinatura_saas', fatura_id: 'fatura-1', assinatura_id: 'assinatura-1',
  empresa_id: 'empresa-1', competencia: '2026-12', status_fatura: 'paga', valor: 499.9,
  tomador: { nome: 'Transportadora Teste LTDA', documento: '44.555.666/0001-81', email: 'fiscal@exemplo.test' },
};

test('perfil fiscal versionado: completo sem pendências; vazio nomeia cada decisão pendente', () => {
  const ok = n.normalizarPerfilFiscal(PERFIL);
  assert.deepEqual(ok.pendencias, []);
  assert.equal(ok.perfil.cnpj, '11222333000181');
  assert.equal(Object.isFrozen(ok.perfil), true);
  const vazio = n.normalizarPerfilFiscal({});
  const codigos = vazio.pendencias.map((p) => p.codigo);
  for (const c of ['entidade_id', 'entidade_cnpj', 'entidade_municipio_ibge', 'regime', 'codigo_servico', 'politica_trigger']) {
    assert.ok(codigos.includes(c), c);
  }
});

test('elegibilidade: fatura paga gera; não paga, frete e tomadora inválida não geram', () => {
  const { perfil } = n.normalizarPerfilFiscal(PERFIL);
  assert.equal(n.avaliarElegibilidade(EVENTO, perfil).elegivel, true);
  assert.equal(n.avaliarElegibilidade(EVENTO, perfil).valor_centavos, 49990);
  const naoPaga = n.avaliarElegibilidade({ ...EVENTO, status_fatura: 'aberta' }, perfil);
  assert.ok(naoPaga.pendencias.some((p) => p.codigo === 'fatura_nao_paga'));
  const frete = n.avaliarElegibilidade({ ...EVENTO, origem_tipo: 'frete' }, perfil);
  assert.ok(frete.pendencias.some((p) => p.codigo === 'origem_tipo'));
  const invalida = n.avaliarElegibilidade({ ...EVENTO, tomador: { nome: 'X', documento: '11.111.111/1111-11' } }, perfil);
  assert.ok(invalida.pendencias.some((p) => p.codigo === 'tomador_documento'));
});

test('solicitação: snapshot imutável, idempotente, sem segredos, ISS só estimativa rotulada', () => {
  const a = n.montarSolicitacao({ ...EVENTO, token: 'segredo', certificado_pfx: 'x' }, PERFIL);
  const b = n.montarSolicitacao(EVENTO, PERFIL);
  assert.equal(a.status, 'rascunho');
  assert.equal(a.chave_idempotencia, 'nfse-saas:entidade-teste:fatura-1:2026-12');
  assert.equal(a.chave_idempotencia, b.chave_idempotencia);
  assert.equal(a.snapshot_hash, b.snapshot_hash);
  assert.equal(JSON.stringify(a).includes('segredo'), false);
  assert.equal(Object.isFrozen(a.snapshot), true);
  assert.equal(Object.isFrozen(a.snapshot.receita), true);
  assert.equal(a.snapshot.receita.iss_estimado_centavos, 1000); // 2% de 49990, arredondado
  assert.match(a.snapshot.receita.iss_rotulo, /sem valor fiscal/);
  assert.match(a.mensagem, /HOMOLOGAÇÃO/);
  assert.equal(a.chave_acesso, null);
  assert.equal(a.xml_url, null);
});

test('gate fixo: produção e provedor real bloqueados mesmo com env de emissão real ligada', () => {
  const envLigada = { FISCAL_EMISSAO_REAL_ENABLED: 'true', NFSE_SAAS_EMISSAO_REAL_ENABLED: 'true' };
  const prod = n.montarSolicitacao(EVENTO, PERFIL, { ambiente: 'producao' });
  assert.equal(n.gateSimulacao(prod, envLigada).ok, false);
  assert.equal(n.executarSimulador(prod, envLigada).status, 'bloqueado');
  const real = n.montarSolicitacao(EVENTO, PERFIL, { provedor: 'emissor_contratado' });
  assert.equal(n.gateSimulacao(real, envLigada).codigo, 'provedor_real_nao_implantado');
  const homolog = n.montarSolicitacao(EVENTO, PERFIL);
  assert.equal(n.gateSimulacao(homolog, envLigada).ok, true);
});

test('simulador determinístico: autorizado_simulado, série SIM, sem chave/XML/DANFSe, DPS não assinada', () => {
  const doc = n.montarSolicitacao(EVENTO, PERFIL);
  const r1 = n.executarSimulador(doc, {});
  const r2 = n.executarSimulador(doc, {});
  assert.equal(r1.status, 'autorizado_simulado');
  assert.equal(r1.numero, r2.numero);
  assert.equal(r1.protocolo, r2.protocolo);
  assert.equal(r1.serie, 'SIM');
  assert.equal(r1.chave_acesso, null);
  assert.equal(r1.xml_url, null);
  assert.equal(r1.danfse_url, null);
  assert.match(r1.mensagem, /Nenhum órgão/);
  assert.equal(r1.dps.assinada, false);
  assert.equal(r1.dps.transmitida, false);
  assert.equal(r1.dps.valores.valor_servico_centavos, 49990);
});

test('processar respeita estados; pendência não enfileira nem autoriza', () => {
  const doc = n.montarSolicitacao(EVENTO, PERFIL);
  const { documento } = n.processarSimulacao(doc, {});
  assert.equal(documento.status, 'autorizado_simulado');
  assert.equal(documento.serie, 'SIM');
  const incompleto = n.montarSolicitacao({ ...EVENTO, status_fatura: 'aberta' }, PERFIL);
  assert.equal(incompleto.status, 'aguardando_dados');
  assert.equal(n.executarSimulador(incompleto, {}).status, 'aguardando_dados');
  assert.equal(n.podeTransicionar('cancelado_simulado', 'na_fila'), false);
  assert.throws(() => n.transicionar(documento, 'na_fila'), /inválida/);
});

test('outbox em memória: dedupe por chave, lease e backoff', () => {
  const outbox = n.criarOutboxMemoria();
  const doc = n.montarSolicitacao(EVENTO, PERFIL);
  assert.equal(outbox.enfileirar(doc).duplicado, false);
  assert.equal(outbox.enfileirar(doc).duplicado, true);
  assert.equal(outbox.tamanho(), 1);
  const agora = new Date('2026-12-17T12:00:00Z');
  assert.ok(outbox.reivindicar(doc.chave_idempotencia, 60, agora));
  assert.equal(outbox.reivindicar(doc.chave_idempotencia, 60, agora), null); // lease vigente
  outbox.concluir(doc.chave_idempotencia, { ...doc, status: 'erro_temporario' });
  assert.ok(outbox.obter(doc.chave_idempotencia).proxima_tentativa_em);
  assert.ok(n.proximaTentativa(1, agora) > agora.toISOString());
});

test('reconciliação aponta ausente, duplicada e divergências sem ajustar nada', () => {
  const doc = n.montarSolicitacao(EVENTO, PERFIL);
  assert.equal(n.reconciliar(EVENTO, [doc]).conciliado, true);
  assert.ok(n.reconciliar(EVENTO, []).divergencias.some((d) => d.codigo === 'nota_ausente'));
  assert.ok(n.reconciliar(EVENTO, [doc, doc]).divergencias.some((d) => d.codigo === 'nota_duplicada'));
  assert.ok(n.reconciliar({ ...EVENTO, valor: 100 }, [doc]).divergencias.some((d) => d.codigo === 'valor_divergente'));
  assert.ok(n.reconciliar({ ...EVENTO, competencia: '2026-11' }, [doc]).divergencias.some((d) => d.codigo === 'competencia_divergente'));
});

test('cancelamento e substituição simulados exigem motivo e preservam histórico', () => {
  const { documento } = n.processarSimulacao(n.montarSolicitacao(EVENTO, PERFIL), {});
  assert.throws(() => n.solicitarCancelamentoSimulado(documento, ''), /Motivo/);
  const solicitado = n.solicitarCancelamentoSimulado(documento, 'Cobrança estornada (teste)');
  assert.equal(n.confirmarCancelamentoSimulado(solicitado).status, 'cancelado_simulado');
  const { original, nova } = n.substituirSimulado(documento, { ...EVENTO, valor: 399.9 }, PERFIL, 'Valor corrigido (teste)');
  assert.equal(original.status, 'substituido_simulado');
  assert.equal(nova.substitui_chave, documento.chave_idempotencia);
  assert.notEqual(nova.chave_idempotencia, documento.chave_idempotencia);
  assert.equal(nova.snapshot.receita.valor_centavos, 39990);
});

test('fundação não contém rede, banco, DDL nem emissão real', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '../services/fiscalSaas/nfseSaasSimulada.js'), 'utf8');
  for (const proibido of ['fetch(', 'https.request', 'supabase', 'CREATE TABLE', 'ALTER TABLE', '.pfx', 'xml_url: `https']) {
    assert.equal(fonte.includes(proibido), false, proibido);
  }
  assert.match(fonte, /HOMOLOGAÇÃO/);
  assert.match(fonte, /FISCAL_LEGAL_ENTITY_GATE/);
});
