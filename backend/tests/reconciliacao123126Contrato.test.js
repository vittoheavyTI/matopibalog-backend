'use strict';
// Contrato A/B da reconciliação 123/126 (migration 128 proposta + erro
// honesto + leitura tolerante). Sem banco, sem produção, sem segredo real:
// lê migrations/rotas como texto e exercita o classificador e a
// normalização de linha legada.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.INTEGRATIONS_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const { classificarErroSchema, comDominioSchema } = require('../utils/schemaErro');
const {
  CATALOGO_EMPRESA, porServico, chaveLinhaEmpresa, normalizarLinhaEmpresa,
} = require('../services/integracoes/catalogoEmpresa');
const fiscalOp = require('../services/fiscal/operacional');

const raiz = path.join(__dirname, '..', '..');
const ler = (rel) => fs.readFileSync(path.join(raiz, rel), 'utf8');
const mig128 = ler('backend/migrations/128_reconciliacao_integracoes_fiscal_operacional.sql');
const mig123 = ler('backend/migrations/123_integracoes_api_empresa.sql');
const mig126 = ler('backend/migrations/126_fiscal_operacional_frete.sql');
const rotaIntegracoes = ler('backend/routes/integracoes.js');
const rotaFiscal = ler('backend/routes/fiscal.js');
// SQL executável, sem comentários (o cabeçalho cita o que NÃO fazer).
const sql128 = mig128.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');

test('erro honesto: tabela ausente é migration pendente; coluna/assinatura é schema divergente', () => {
  assert.equal(classificarErroSchema({ code: '42P01' }, 'integracoes').codigo, 'migration_123_pendente');
  assert.equal(classificarErroSchema({ code: 'PGRST205' }, 'fiscal_operacional').codigo, 'migration_126_pendente');
  assert.equal(classificarErroSchema({ code: '42703', message: 'column servico does not exist' }, 'integracoes').codigo,
    'schema_integracoes_divergente');
  assert.equal(classificarErroSchema({ code: 'PGRST204' }, 'integracoes').codigo, 'schema_integracoes_divergente');
  assert.equal(classificarErroSchema({ code: 'PGRST202' }, 'fiscal_operacional').codigo,
    'schema_fiscal_operacional_divergente');
  assert.equal(classificarErroSchema({ code: '42883' }, 'fiscal_operacional').codigo,
    'schema_fiscal_operacional_divergente');
  assert.equal(classificarErroSchema({ code: '42501' }, 'integracoes').codigo, 'schema_integracoes_sem_permissao');
  for (const classe of [
    classificarErroSchema({ code: '42703' }, 'integracoes'),
    classificarErroSchema({ code: 'PGRST202' }, 'fiscal_operacional'),
  ]) {
    assert.equal(classe.status, 503);
    assert.match(classe.message, /128/);
    assert.match(classe.message, /não reaplicar/);
  }
});

test('erro honesto não mascara erro comum só porque a mensagem cita a tabela', () => {
  // Antes: regex na mensagem transformava qualquer erro em "migration pendente".
  assert.equal(classificarErroSchema(
    { code: '23505', message: 'duplicate key on empresa_integracoes_api' }, 'integracoes'), null);
  assert.equal(classificarErroSchema(
    { code: '22P02', message: 'invalid input syntax for salvar_frete_fiscal_dados' }, 'fiscal_operacional'), null);
  assert.equal(classificarErroSchema({ message: 'empresa_integracoes_api' }, 'integracoes'), null);
  assert.equal(classificarErroSchema(null, 'integracoes'), null);
});

test('domínio marcado no erro vence o domínio da rota (configFiscal é 123 em rota 124)', () => {
  const err = comDominioSchema({ code: '42703' }, 'integracoes');
  assert.equal(classificarErroSchema(err, 'fiscal_documentos').codigo, 'schema_integracoes_divergente');
});

test('linha legada: provedor/ambiente viram config pública, hash nunca aparece e pede reentrada', () => {
  const def = porServico.get('fiscal_transporte');
  const linha = normalizarLinhaEmpresa(def, {
    id: 'x', empresa_id: 'e', provedor: 'fiscal_transporte', ambiente: 'homologacao',
    rotulo: 'Principal', escopo: 'empresa', segredo_hash: 'hash-irreversivel',
  });
  assert.equal(linha.servico, 'fiscal_transporte');
  assert.deepEqual(linha.config, { provedor: 'fiscal_transporte', ambiente: 'homologacao' });
  assert.equal(linha.status, 'requer_reentrada_segredo');
  assert.equal(linha.requer_reentrada_segredo, true);
  assert.equal('segredo_hash' in linha, false);
  assert.equal(JSON.stringify(linha).includes('hash-irreversivel'), false);
  // Config existente vence a coluna legada; segredo utilizável dispensa reentrada.
  const atual = normalizarLinhaEmpresa(def, {
    servico: 'fiscal_transporte', provedor: 'outro', ambiente: 'producao',
    config: { provedor: 'erp-x', ambiente: 'homologacao', token: 'enc:v1:abc' },
    status: 'configurado', segredo_hash: 'hash-antigo',
  });
  assert.equal(atual.config.provedor, 'erp-x');
  assert.equal(atual.config.ambiente, 'homologacao');
  assert.equal(atual.requer_reentrada_segredo, false);
  assert.equal(atual.status, 'configurado');
  assert.equal(normalizarLinhaEmpresa(def, null), null);
});

test('chave da linha legada só casa provedor exatamente igual a serviço do catálogo', () => {
  assert.equal(chaveLinhaEmpresa({ servico: 'asaas_empresa', provedor: 'asaas' }), 'asaas_empresa');
  assert.equal(chaveLinhaEmpresa({ provedor: 'asaas_empresa' }), 'asaas_empresa');
  assert.equal(chaveLinhaEmpresa({ provedor: 'asaas' }), null);
  assert.equal(chaveLinhaEmpresa({ provedor: 'desconhecido' }), null);
  assert.equal(chaveLinhaEmpresa(null), null);
});

test('migration 128 é aditiva: sem DROP de coluna/tabela/função e sem converter segredo_hash', () => {
  assert.doesNotMatch(sql128, /DROP\s+(TABLE|COLUMN|FUNCTION|INDEX)/i);
  assert.doesNotMatch(sql128, /DELETE\s+FROM|TRUNCATE/i);
  // segredo_hash só é lido para marcar reentrada; nunca entra em config.
  assert.match(sql128, /status = 'requer_reentrada_segredo'/);
  assert.doesNotMatch(sql128, /jsonb_build_object\([^)]*segredo_hash/);
  assert.doesNotMatch(sql128, /config\s*=\s*[^;]*segredo_hash/);
  assert.match(mig128, /PROPOSTA — NÃO APLICADA/);
});

test('migration 128 adiciona todas as colunas do contrato 123/126 que faltarem', () => {
  const colunas = [
    // 123
    'servico text', "config jsonb NOT NULL DEFAULT '{}'::jsonb",
    "status text NOT NULL DEFAULT 'configurado'", 'ultimo_teste_em timestamptz',
    'ultimo_teste_status text', 'ultimo_teste_mensagem text', 'atualizado_por uuid',
    'acao text', 'resultado text', "detalhes jsonb NOT NULL DEFAULT '{}'::jsonb",
    'usuario_id uuid',
    // 126
    'frete_id uuid', "tomador jsonb NOT NULL DEFAULT '{}'::jsonb",
    "remetente jsonb NOT NULL DEFAULT '{}'::jsonb",
    "destinatario jsonb NOT NULL DEFAULT '{}'::jsonb",
    "carga jsonb NOT NULL DEFAULT '{}'::jsonb",
    "origem jsonb NOT NULL DEFAULT '{}'::jsonb",
    "destino jsonb NOT NULL DEFAULT '{}'::jsonb",
    "itens jsonb NOT NULL DEFAULT '[]'::jsonb",
    "impostos jsonb NOT NULL DEFAULT '{}'::jsonb",
    'codigo_servico text', 'natureza_operacao text', 'responsavel text',
    'responsavel_usuario_id uuid', 'tipo_evento text',
    'motorista_id uuid', "documento_ids jsonb NOT NULL DEFAULT '[]'::jsonb",
    'status_entrega jsonb', 'reenvios integer NOT NULL DEFAULT 0',
    'ultimo_erro text', 'criado_por uuid',
  ];
  for (const coluna of colunas) {
    assert.ok(sql128.includes(`ADD COLUMN IF NOT EXISTS ${coluna}`), coluna);
  }
  for (const tabela of [
    'empresa_integracoes_api', 'empresa_integracoes_api_auditoria',
    'frete_fiscal_dados', 'frete_fiscal_dados_eventos', 'fiscal_pacotes_motorista',
  ]) {
    assert.ok(sql128.includes(`CREATE TABLE IF NOT EXISTS public.${tabela}`), tabela);
    assert.ok(sql128.includes(`ALTER TABLE public.${tabela} ENABLE ROW LEVEL SECURITY`), tabela);
  }
});

test('migration 128: backfill só com mapa exato do catálogo, duplicidade aborta, grants e reload', () => {
  for (const def of CATALOGO_EMPRESA) {
    assert.ok(sql128.includes(`'${def.servico}'`), def.servico);
  }
  assert.match(sql128, /SET servico = provedor\s+WHERE servico IS NULL AND provedor IN \(/);
  assert.match(sql128, /reconciliacao_128_duplicidades_integracoes/);
  assert.match(sql128, /reconciliacao_128_duplicidades_frete_fiscal/);
  assert.match(sql128, /GRANT SELECT, INSERT, UPDATE ON TABLE public\.empresa_integracoes_api/);
  assert.match(sql128, /GRANT SELECT, INSERT ON TABLE public\.empresa_integracoes_api_auditoria/);
  assert.match(sql128, /NOTIFY pgrst, 'reload schema'/);
});

test('RPCs da 128 têm exatamente a assinatura que o código chama', () => {
  assert.match(sql128, /salvar_empresa_integracao_api\(\s*p_empresa_id uuid, p_servico text, p_config jsonb, p_usuario_id uuid,\s*p_acao text, p_resultado text, p_detalhes jsonb DEFAULT '\{\}'::jsonb,\s*p_status text DEFAULT 'configurado', p_teste_status text DEFAULT NULL,\s*p_teste_mensagem text DEFAULT NULL\s*\)/);
  assert.match(sql128, /salvar_frete_fiscal_dados\(\s*p_empresa_id uuid, p_frete_id uuid, p_dados jsonb, p_usuario_id uuid\s*\)/);
  // Mesma assinatura nas migrations originais (reconciliação não muda contrato).
  assert.match(mig123, /salvar_empresa_integracao_api\(/);
  assert.match(mig126, /p_dados jsonb/);
  // Chamadas nas rotas usam os mesmos nomes de parâmetro.
  for (const nome of ['p_empresa_id', 'p_servico', 'p_config', 'p_usuario_id',
    'p_acao', 'p_resultado', 'p_detalhes', 'p_status', 'p_teste_status', 'p_teste_mensagem']) {
    assert.ok(rotaIntegracoes.includes(`${nome}:`), nome);
  }
  for (const nome of ['p_empresa_id', 'p_frete_id', 'p_dados', 'p_usuario_id']) {
    assert.ok(rotaFiscal.includes(`${nome}:`), nome);
  }
  // Escrita dupla legada e validações da RPC.
  assert.match(sql128, /column_name = 'provedor'/);
  assert.match(sql128, /column_name = 'escopo'/);
  assert.match(sql128, /frete_nao_encontrado/);
  assert.match(sql128, /dados_fiscais_invalidos/);
  assert.match(sql128, /GRANT EXECUTE ON FUNCTION public\.salvar_frete_fiscal_dados\(uuid,uuid,jsonb,uuid\)\s+TO service_role/);
});

test('rotas usam o classificador honesto e não engolem erro de leitura A/B', () => {
  assert.match(rotaIntegracoes, /responderErroSchema\(res, err, 'integracoes'/);
  assert.match(rotaFiscal, /responderErroSchema\(res, err, 'fiscal_operacional'/);
  assert.doesNotMatch(rotaIntegracoes, /empresa_integracoes_api\|salvar_empresa_integracao_api/);
  assert.doesNotMatch(rotaFiscal, /frete_fiscal_dados\|salvar_frete_fiscal/);
  // configFiscal e webhook propagam erro marcado como domínio 123.
  assert.match(rotaFiscal, /if \(error\) throw comDominioSchema\(error, 'integracoes'\)/);
  assert.match(rotaFiscal, /if \(erroLinha\) throw comDominioSchema\(erroLinha, 'integracoes'\)/);
  assert.match(rotaFiscal, /segredo_integracao_requer_reentrada/);
  // Leituras de dados fiscais propagam erro em vez de pendência falsa.
  assert.match(rotaFiscal, /if \(erroDados\) throw comDominioSchema\(erroDados, 'fiscal_operacional'\)/);
  assert.doesNotMatch(rotaFiscal, /const \{ data: dados \} = await supabase\.from\('frete_fiscal_dados'\)/);
  // Catálogo indexa linha legada pela chave tolerante.
  assert.match(rotaIntegracoes, /chaveLinhaEmpresa\(l\)/);
  assert.match(rotaIntegracoes, /requer_reentrada_segredo/);
});

test('normalizarDados entrega exatamente as 12 chaves que a RPC p_dados extrai', () => {
  const dados = fiscalOp.normalizarDados({ responsavel_usuario_id: 'não-uuid', extra: 'x' });
  assert.deepEqual(Object.keys(dados).sort(), [
    'carga', 'codigo_servico', 'destinatario', 'destino', 'impostos', 'itens',
    'natureza_operacao', 'origem', 'remetente', 'responsavel',
    'responsavel_usuario_id', 'tomador',
  ]);
  assert.equal(dados.responsavel_usuario_id, null);
  for (const chave of Object.keys(dados)) {
    assert.ok(sql128.includes(`v_dados->'${chave}'`) || sql128.includes(`v_dados->>'${chave}'`), chave);
  }
});
