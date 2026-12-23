'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const documentos = require('../services/shipperPortal/shipperDocumentService');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
function fake({ existente = null, rpcOutcome = null } = {}) {
  const uploads = []; const removidos = []; const rpcs = [];
  const tabelas = {
    shipper_portal_users: [{ id: 'user-x', shipper_org_id: 'org-x', email: 'x@e.test', nome: 'X', status: 'active' }],
    shipper_organizations: [{ id: 'org-x', status: 'active' }],
    shipper_carrier_relationships: [{ id: 'rel-1', shipper_org_id: 'org-x', empresa_id: 'emp-a', status: 'ACTIVE' }],
    shipper_transport_requests: [{ id: 'req-1', empresa_id: 'emp-a', shipper_org_id: 'org-x', relationship_id: 'rel-1', status: 'ACCEPTED' }],
    shipper_request_documents: existente ? [existente] : [],
  };
  function builder(nome) {
    const filtros = [];
    const b = {
      select() { return b; }, eq(c, v) { filtros.push([c, v]); return b; },
      in(c, v) { filtros.push([c, v]); return b; }, order() { return b; },
      insert(valores) { const linha = { created_at: '2026-01-01T00:00:00Z', status: 'ativo', ...valores };
        tabelas[nome].push(linha);
        return { select: () => ({ single: () => Promise.resolve({ data: linha, error: null }) }) }; },
      maybeSingle() { return Promise.resolve({ data: linhas()[0] || null, error: null }); },
      single() { return Promise.resolve({ data: linhas()[0] || null, error: null }); },
      then(r) { r({ data: linhas(), error: null, count: linhas().length }); },
    };
    function linhas() { return (tabelas[nome] || []).filter((row) => filtros.every(([c, v]) => Array.isArray(v) ? v.includes(row[c]) : row[c] === v)); }
    return b;
  }
  return { tabelas, uploads, removidos, rpcs,
    from: (n) => builder(n),
    rpc: async (nome, args) => { rpcs.push([nome, args]);
      if (rpcOutcome === 'limit') return { data: { outcome: 'limit' }, error: null };
      const linha = { id: args.p_id, request_id: args.p_request_id, enviado_por: args.p_enviado_por,
        client_request_id: args.p_client_request_id, nome_documento: args.p_nome_documento,
        descricao: args.p_descricao, tamanho_bytes: args.p_tamanho_bytes,
        conteudo_sha256: args.p_conteudo_sha256,
        created_at: '2026-01-01T00:00:00Z', status: 'ativo', mime_type: args.p_mime_type };
      if (rpcOutcome === 'throw-before-commit') throw new Error('socket timeout before commit');
      tabelas.shipper_request_documents.push(linha);
      if (rpcOutcome === 'throw-after-commit') throw new Error('socket timeout after commit');
      return { data: { outcome: 'inserted', documento: linha }, error: null }; },
    storage: { from: () => ({
      upload: async (p) => { uploads.push(p); return { error: null }; },
      remove: async (ps) => { removidos.push(...ps); return { error: null }; },
    }) } };
}
const arquivo = (buffer) => ({ buffer, mimetype: 'application/pdf', size: buffer.length, originalname: 'doc.pdf' });
const enviar = (sb, buffer, chave = 'k1', body = {}) => documentos.enviarDocumentoDaSolicitacao(sb, {
  portalUserId: 'user-x', requestId: 'req-1', arquivo: arquivo(buffer),
  body: { nome_documento: 'doc.pdf', client_request_id: chave, ...body },
});
const existenteDe = (buffer, over = {}) => ({ id: 'doc-1', request_id: 'req-1', enviado_por: 'user-x',
  client_request_id: 'k1', nome_documento: 'doc.pdf', descricao: null, mime_type: 'application/pdf',
  tamanho_bytes: buffer.length, status: 'ativo', conteudo_sha256: sha(buffer),
  created_at: '2026-01-01T00:00:00Z', ...over });

test('P0-4 mesmo nome/tamanho/MIME com bytes diferentes e mesma chave -> 409, sem sucesso falso', async () => {
  const a = Buffer.from('AAAA'); const b = Buffer.from('BBBB');
  await assert.rejects(enviar(fake({ existente: existenteDe(a) }), b),
    (e) => e.status === 409 && e.code === 'idempotency_conflict');
});
test('P0-4 mesmo conteúdo e mesma chave -> replay idempotente', async () => {
  const a = Buffer.from('AAAA');
  const r = await enviar(fake({ existente: existenteDe(a) }), Buffer.from('AAAA'));
  assert.equal(r.idempotent, true); assert.equal(r.id, 'doc-1');
});
test('P0-4 documento antigo sem hash nao comprova replay -> 409 conservador', async () => {
  const a = Buffer.from('AAAA');
  await assert.rejects(enviar(fake({ existente: existenteDe(a, { conteudo_sha256: null }) }), a),
    (e) => e.code === 'idempotency_conflict');
});
test('P0-4/P1-2 novo envio passa hash do servidor para RPC transacional', async () => {
  const sb = fake(); const a = Buffer.from('conteudo');
  await enviar(sb, a);
  assert.equal(sb.rpcs[0][0], 'shipper_register_request_document');
  assert.equal(sb.rpcs[0][1].p_conteudo_sha256, sha(a));
  assert.equal('p_limite' in sb.rpcs[0][1], false); // limite é do banco
});
test('P1-2 RPC limit (ultima vaga perdida entre processos) -> 409 e remove upload', async () => {
  const sb = fake({ rpcOutcome: 'limit' });
  await assert.rejects(enviar(sb, Buffer.from('x')), (e) => e.code === 'document_limit_reached');
  assert.equal(sb.removidos.length, 1);
});
test('P1-2 migration 149: advisory lock + contagem + insert na mesma funcao', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '149_portal_documento_hash_limite_transacional.sql'), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /conteudo_sha256/);
  assert.match(sql, /count\(\*\)/);
});

test('149 valida vínculos/limite/search_path e só service_role', () => {
  const sql = fs.readFileSync(path.join(__dirname,'..','migrations','149_portal_documento_hash_limite_transacional.sql'),'utf8');
  assert.match(sql,/shipper_carrier_relationships[\s\S]*status = 'ACTIVE'/);
  assert.match(sql,/shipper_portal_users[\s\S]*status = 'active'/);
  assert.match(sql,/v_limite constant int := 10/); assert.doesNotMatch(sql,/p_limite/);
  assert.match(sql,/search_path = pg_catalog, public/);
  assert.match(sql,/REVOKE ALL[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(sql,/GRANT EXECUTE[\s\S]*TO service_role/);
});
test('cleanup Storage falho é registrado (não silencioso)', async () => {
  const sb=fake({rpcOutcome:'limit'});
  sb.storage.from=()=>({upload:async()=>({error:null}),remove:async()=>({error:new Error('storage down')})});
  const orig=console.error; let logged=''; console.error=(...a)=>{logged+=JSON.stringify(a)};
  try{ await assert.rejects(enviar(sb,Buffer.from('x')),(e)=>e.code==='document_limit_reached'); }
  finally{console.error=orig}
  assert.match(logged,/cleanup/);
});
test('P1-2 função RPC ausente falha fechado e compensa upload (sem execução possível)', async () => {
  const sb = fake();
  sb.rpc = async () => ({ data: null, error: { code: 'PGRST202', message: 'not found' } });
  await assert.rejects(enviar(sb, Buffer.from('x')));
  assert.equal(sb.tabelas.shipper_request_documents.length, 0);
  assert.equal(sb.removidos.length, 1);
});

test('P1-2 outcome RPC desconhecido/ausente preserva upload por resultado ambíguo', async () => {
  for (const rpc of [
    async () => ({ data: { outcome: '???' }, error: null }),
    async () => ({ data: null, error: null }),
  ]) {
    const sb = fake(); sb.rpc = rpc;
    await assert.rejects(enviar(sb, Buffer.from('x')),
      (e) => e.status === 502 && e.code === 'document_rpc_outcome_unknown');
    assert.equal(sb.tabelas.shipper_request_documents.length, 0);
    assert.equal(sb.uploads.length, 1);
    assert.equal(sb.removidos.length, 0);
  }
});
test('P1-2 erros transacionais conhecidos da RPC mantêm status 409/400 e compensam upload', async () => {
  for (const [code, status] of [['42501', 409], ['22023', 400], ['23514', 409], ['23P01', 409]]) {
    const sb = fake();
    sb.rpc = async () => ({ data: null, error: { code, message: 'rejeicao transacional' } });
    await assert.rejects(enviar(sb, Buffer.from('rejeitado')),
      (e) => e.status === status);
    assert.equal(sb.tabelas.shipper_request_documents.length, 0);
    assert.equal(sb.removidos.length, 1);
  }
});

test('P1-2 RPC confirma commit apesar de resposta perdida: preserva arquivo e retorna replay', async () => {
  const sb = fake({ rpcOutcome: 'throw-after-commit' });
  const r = await enviar(sb, Buffer.from('commit-confirmado'));
  assert.equal(r.id, sb.tabelas.shipper_request_documents[0].id);
  assert.equal(r.idempotent, true);
  assert.equal(sb.removidos.length, 0);
});

test('P1-2 RPC sem commit confirmado: preserva upload em vez de apagar sob dúvida', async () => {
  const sb = fake({ rpcOutcome: 'throw-before-commit' });
  await assert.rejects(enviar(sb, Buffer.from('resultado-incerto')),
    (e) => e.status === 502 && e.code === 'document_rpc_outcome_unknown');
  assert.equal(sb.tabelas.shipper_request_documents.length, 0);
  assert.equal(sb.uploads.length, 1);
  assert.equal(sb.removidos.length, 0);
});

test('P1-2 fallback direto só com legacy explícito pré-149', async () => {
  process.env.SHIPPER_PORTAL_DOCUMENT_RPC_MODE='legacy';
  try { const sb=fake(); sb.rpc=async()=>({data:null,error:{code:'PGRST202'}});
    const r=await enviar(sb,Buffer.from('x')); assert.ok(r.id);
  } finally { delete process.env.SHIPPER_PORTAL_DOCUMENT_RPC_MODE; }
});
test('149 estado solicitação e limite consistente com serviço', () => {
  const sql=fs.readFileSync(path.join(__dirname,'..','migrations','149_portal_documento_hash_limite_transacional.sql'),'utf8');
  assert.match(sql,/v_request\.status NOT IN \('DRAFT','SUBMITTED','CHANGES_REQUESTED','ACCEPTED'\)/);
  assert.deepEqual(documentos.STATUS_QUE_ACEITAM_DOCUMENTO,['DRAFT','SUBMITTED','CHANGES_REQUESTED','ACCEPTED']);
  assert.equal(documentos.MAX_DOCS_POR_SOLICITACAO,10);
});

test('149 idempotente: constraint via pg_constraint, indice unico, descricao normalizada, FOR UPDATE', () => {
  const sql = fs.readFileSync(path.join(__dirname,'..','migrations','149_portal_documento_hash_limite_transacional.sql'),'utf8');
  assert.match(sql,/ADD COLUMN IF NOT EXISTS conteudo_sha256 TEXT NULL;/); // sem CHECK inline
  assert.match(sql,/pg_constraint[\s\S]*shipper_request_documents_conteudo_sha256_check/);
  assert.match(sql,/CREATE UNIQUE INDEX IF NOT EXISTS shipper_request_documents_client_request_key[\s\S]*\(request_id, enviado_por, client_request_id\)[\s\S]*WHERE client_request_id IS NOT NULL/);
  assert.match(sql,/nullif\(btrim\(p_descricao\), ''\)/);
  assert.match(sql,/nullif\(btrim\(v_existing\.descricao\),''\) IS NOT DISTINCT FROM v_descricao/);
  assert.match(sql,/UPDATE public\.shipper_request_documents[\s\S]*SET descricao = NULL[\s\S]*btrim\(descricao\) = ''/);
  assert.match(sql,/FROM public\.shipper_transport_requests[\s\S]*FOR UPDATE/);
});
test('P0-4 descricao NULL vs vazia/blank e o mesmo payload (replay, nao 409)', async () => {
  const a = Buffer.from('AAAA');
  for (const [gravada, enviada] of [[null, ''], ['', null], ['   ', ''], [null, '  ']]) {
    const r = await enviar(fake({ existente: existenteDe(a, { descricao: gravada }) }), Buffer.from('AAAA'), 'k1', { descricao: enviada });
    assert.equal(r.idempotent, true, `gravada=${JSON.stringify(gravada)} enviada=${JSON.stringify(enviada)}`);
  }
  // descricao real diferente continua conflito
  await assert.rejects(
    enviar(fake({ existente: existenteDe(a, { descricao: 'uma' }) }), a, 'k1', { descricao: 'outra' }),
    (e) => e.code === 'idempotency_conflict');
});
test('P0-4 payload unico: RPC recebe descricao normalizada/tamanho do buffer/hash', async () => {
  const sb = fake(); const a = Buffer.from('conteudo-real');
  await enviar(sb, a, 'k9', { descricao: '   ' });
  const args = sb.rpcs[0][1];
  assert.equal(args.p_descricao, null);
  assert.equal(args.p_tamanho_bytes, a.length);
  assert.equal(args.p_conteudo_sha256, sha(a));
  assert.equal(args.p_nome_documento, 'doc.pdf');
  assert.equal(args.p_client_request_id, 'k9');
});
test('P0-4/P1-2 mesma chave + conteudo diferente CONCORRENTE -> um entra, outro 409', async () => {
  const sb = fake();
  const resultados = await Promise.allSettled([
    enviar(sb, Buffer.from('AAAA'), 'mesma'),
    enviar(sb, Buffer.from('BBBB'), 'mesma'),
  ]);
  assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
  const recusado = resultados.find((r) => r.status === 'rejected');
  assert.equal(recusado.reason.code, 'idempotency_conflict');
  assert.equal(sb.tabelas.shipper_request_documents.length, 1);
});
test('P1-2 solicitacao REJECTED/CANCELLED nao aceita documento (antes do upload)', async () => {
  for (const status of ['REJECTED', 'CANCELLED']) {
    const sb = fake();
    sb.tabelas.shipper_transport_requests[0].status = status;
    await assert.rejects(enviar(sb, Buffer.from('x')),
      (e) => e.status === 409 && e.code === 'request_not_accepting_documents');
    assert.equal(sb.uploads.length, 0);
  }
});
test('P1-2 legacy nao e acidental: valor parecido nao desliga a RPC obrigatoria', async () => {
  for (const valor of ['LEGACY', ' legacy', 'legacy ', '1', 'true']) {
    process.env.SHIPPER_PORTAL_DOCUMENT_RPC_MODE = valor;
    try {
      const sb = fake(); sb.rpc = async () => ({ data: null, error: { code: 'PGRST202' } });
      await assert.rejects(enviar(sb, Buffer.from('x')), undefined, `valor=${valor}`);
      assert.equal(sb.tabelas.shipper_request_documents.length, 0);
    } finally { delete process.env.SHIPPER_PORTAL_DOCUMENT_RPC_MODE; }
  }
});
