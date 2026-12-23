'use strict';

// P0-4/P1-2 — idempotência do upload de documento do Portal do Embarcador.
//
// O defeito: a chave (client_request_id) não estava amarrada ao arquivo.
// Reusar a mesma chave com OUTRO arquivo devolvia o documento antigo como
// "sucesso idempotente" e o arquivo novo sumia sem erro; corrida no insert
// (23505 do índice único) virava 500; e o limite de documentos era contado
// antes do upload sem serialização, então envios simultâneos passavam do teto.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const documentos = require('../services/shipperPortal/shipperDocumentService');

const USER = 'user-x';
const ORG = 'org-x';
const EMP = 'empresa-a';
const REL = 'rel-ax';
const REQ = 'req-1';

// Stub que honra filtros, count, insert com índice único (request_id,
// enviado_por, client_request_id) e storage — sem isso o teste provaria só
// o mock, não a regra.
function makeSupabase({ docs = [], uploadDelayMs = 0, onInsert = null } = {}) {
  const tabelas = {
    shipper_portal_users: [{ id: USER, shipper_org_id: ORG, email: 'x@e.test', nome: 'X', status: 'active' }],
    shipper_organizations: [{ id: ORG, status: 'active' }],
    shipper_carrier_relationships: [{ id: REL, shipper_org_id: ORG, empresa_id: EMP, status: 'ACTIVE' }],
    shipper_transport_requests: [{
      id: REQ, empresa_id: EMP, shipper_org_id: ORG, relationship_id: REL,
      reference_code: 'SOL-1', status: 'ACCEPTED', cargo_name: 'Soja', destination_name: 'Porto',
    }],
    shipper_request_documents: docs,
  };
  const storage = { uploads: [], removidos: [] };

  function builder(nome) {
    const filtros = [];
    let countHead = false;
    let inserindo = null;
    const b = {
      select(_cols, opts) { if (opts?.count) countHead = true; return b; },
      eq(col, val) { filtros.push([col, val, 'eq']); return b; },
      in(col, vals) { filtros.push([col, vals, 'in']); return b; },
      order() { return b; },
      maybeSingle() { return Promise.resolve({ data: linhas()[0] || null, error: null }); },
      single() {
        if (inserindo) return Promise.resolve(inserir());
        return Promise.resolve({ data: linhas()[0] || null, error: null });
      },
      insert(row) { inserindo = row; return b; },
      then(resolve) {
        if (countHead) return resolve({ data: null, count: linhas().length, error: null });
        return resolve({ data: linhas(), error: null });
      },
    };
    function linhas() {
      return (tabelas[nome] || []).filter((row) => filtros.every(([col, val, op]) => (
        op === 'in' ? val.includes(row[col]) : row[col] === val
      )));
    }
    function inserir() {
      if (onInsert) {
        const forcado = onInsert(inserindo, tabelas);
        if (forcado) return forcado;
      }
      const duplicado = inserindo.client_request_id && (tabelas[nome] || []).some((row) => (
        row.request_id === inserindo.request_id
        && row.enviado_por === inserindo.enviado_por
        && row.client_request_id === inserindo.client_request_id
      ));
      if (duplicado) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
      }
      const row = { created_at: '2026-01-02T00:00:00Z', status: 'ativo', ...inserindo };
      tabelas[nome].push(row);
      return { data: row, error: null };
    }
    return b;
  }

  return {
    tabelas,
    from: (n) => builder(n),
    // RPC 149 (stub fiel): mesma chave -> replay/conflict com o vencedor;
    // limite 10 -> limit; senão insere com hash. onInsert força o erro 23505
    // (corrida entre processos em que o índice único responde).
    rpc: async (_nome, args) => {
      const row = {
        id: args.p_id, request_id: args.p_request_id, empresa_id: args.p_empresa_id,
        shipper_org_id: args.p_shipper_org_id, nome_documento: args.p_nome_documento,
        descricao: args.p_descricao, storage_path: args.p_storage_path,
        mime_type: args.p_mime_type, tamanho_bytes: args.p_tamanho_bytes,
        conteudo_sha256: args.p_conteudo_sha256, enviado_por: args.p_enviado_por,
        client_request_id: args.p_client_request_id,
        created_at: '2026-01-02T00:00:00Z', status: 'ativo',
      };
      if (onInsert) {
        const forcado = onInsert(row, tabelas);
        if (forcado) return { data: null, error: forcado.error };
      }
      const existente = args.p_client_request_id && tabelas.shipper_request_documents.find((d) => (
        d.request_id === args.p_request_id && d.enviado_por === args.p_enviado_por
        && d.client_request_id === args.p_client_request_id));
      if (existente) {
        const mesmo = existente.status === 'ativo'
          && existente.conteudo_sha256 === args.p_conteudo_sha256
          && existente.nome_documento === args.p_nome_documento
          && (existente.descricao || null) === (args.p_descricao || null)
          && existente.mime_type === args.p_mime_type
          && Number(existente.tamanho_bytes) === Number(args.p_tamanho_bytes);
        return { data: { outcome: mesmo ? 'replay' : 'conflict', documento: existente }, error: null };
      }
      const ativos = tabelas.shipper_request_documents.filter((d) => d.request_id === args.p_request_id && d.status === 'ativo').length;
      if (ativos >= documentos.MAX_DOCS_POR_SOLICITACAO) return { data: { outcome: 'limit' }, error: null };
      tabelas.shipper_request_documents.push(row);
      return { data: { outcome: 'inserted', documento: row }, error: null };
    },
    storage: {
      uploads: storage.uploads,
      removidos: storage.removidos,
      from: () => ({
        upload: async (path) => {
          storage.uploads.push(path);
          if (uploadDelayMs) await new Promise((r) => setTimeout(r, uploadDelayMs));
          return { error: null };
        },
        remove: async (paths) => { storage.removidos.push(...paths); return { error: null }; },
        createSignedUrl: async (path) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
      }),
    },
  };
}

function arquivo(over = {}) {
  return {
    originalname: 'nota.pdf', mimetype: 'application/pdf',
    buffer: Buffer.from('conteudo'), size: 8, ...over,
  };
}

function enviar(supabase, { file = arquivo(), body = {} } = {}) {
  file = { ...file, size: file.buffer.length };
  return documentos.enviarDocumentoDaSolicitacao(supabase, {
    portalUserId: USER, requestId: REQ, arquivo: file,
    body: { nome_documento: file.originalname, client_request_id: 'chave-1', ...body },
  });
}

function docExistente(over = {}) {
  return {
    id: 'doc-1', request_id: REQ, empresa_id: EMP, shipper_org_id: ORG,
    nome_documento: 'nota.pdf', descricao: null, storage_path: 'p/nota.pdf',
    mime_type: 'application/pdf', tamanho_bytes: 8, status: 'ativo',
    conteudo_sha256: sha(Buffer.from('conteudo')),
    client_request_id: 'chave-1', enviado_por: USER,
    created_at: '2026-01-01T00:00:00Z', ...over,
  };
}

test('P0-4 mesma chave + mesmo arquivo → idempotente, sem novo upload', async () => {
  const supabase = makeSupabase({ docs: [docExistente()] });
  const r = await enviar(supabase);
  assert.equal(r.id, 'doc-1');
  assert.equal(r.idempotent, true);
  assert.equal(supabase.storage.uploads.length, 0);
});

test('P0-4 mesma chave + arquivo diferente → 409, sem upload e sem devolver o antigo', async () => {
  const supabase = makeSupabase({ docs: [docExistente()] });
  await assert.rejects(
    enviar(supabase, { file: arquivo({ originalname: 'outro.pdf', buffer: Buffer.from('outro-conteudo-maior') }) }),
    (e) => e.status === 409 && e.code === 'idempotency_conflict',
  );
  assert.equal(supabase.storage.uploads.length, 0);
  assert.equal(supabase.tabelas.shipper_request_documents.length, 1);
});

test('P0-4 mesma chave + mesma identidade mas descrição diferente → 409', async () => {
  const supabase = makeSupabase({ docs: [docExistente({ descricao: 'primeira' })] });
  await assert.rejects(
    enviar(supabase, { body: { descricao: 'segunda' } }),
    (e) => e.status === 409 && e.code === 'idempotency_conflict',
  );
});

test('P1-2 corrida 23505 no insert → relê o vencedor e devolve idempotente (órfão removido)', async () => {
  // A leitura inicial não vê nada; entre ela e o insert, o "outro processo"
  // grava a mesma chave com o mesmo payload. O insert bate no índice único.
  const supabase = makeSupabase({
    onInsert: (_row, tabelas) => {
      tabelas.shipper_request_documents.push(docExistente({ id: 'doc-vencedor' }));
      return { data: null, error: { code: '23505', message: 'duplicate key' } };
    },
  });
  const r = await enviar(supabase);
  assert.equal(r.id, 'doc-vencedor');
  assert.equal(r.idempotent, true);
  assert.equal(supabase.storage.uploads.length, 1);
  assert.deepEqual(supabase.storage.removidos, supabase.storage.uploads);
});

test('P1-2 corrida 23505 com payload diferente do vencedor → 409 (órfão removido)', async () => {
  const supabase = makeSupabase({
    onInsert: (_row, tabelas) => {
      tabelas.shipper_request_documents.push(docExistente({ id: 'doc-vencedor', nome_documento: 'outro.pdf', tamanho_bytes: 999, conteudo_sha256: sha(Buffer.from('vencedor')) }));
      return { data: null, error: { code: '23505', message: 'duplicate key' } };
    },
  });
  await assert.rejects(enviar(supabase), (e) => e.status === 409 && e.code === 'idempotency_conflict');
  assert.deepEqual(supabase.storage.removidos, supabase.storage.uploads);
});

test('P1-2 limite de documentos sob concorrência: 9 ativos + 2 simultâneos → só 1 entra', async () => {
  const docs = Array.from({ length: 9 }, (_, i) => docExistente({
    id: `doc-${i}`, client_request_id: `chave-${i}`, nome_documento: `doc-${i}.pdf`,
  }));
  const supabase = makeSupabase({ docs, uploadDelayMs: 25 });
  const resultados = await Promise.allSettled([
    enviar(supabase, {
      file: arquivo({ originalname: 'a.pdf' }),
      body: { nome_documento: 'a.pdf', client_request_id: 'chave-a' },
    }),
    enviar(supabase, {
      file: arquivo({ originalname: 'b.pdf' }),
      body: { nome_documento: 'b.pdf', client_request_id: 'chave-b' },
    }),
  ]);
  const ok = resultados.filter((r) => r.status === 'fulfilled');
  const recusados = resultados.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, 'exatamente um envio pode ocupar a última vaga');
  assert.equal(recusados.length, 1);
  assert.equal(recusados[0].reason.status, 409);
  assert.equal(recusados[0].reason.code, 'document_limit_reached');
  assert.equal(
    supabase.tabelas.shipper_request_documents.filter((d) => d.status === 'ativo').length,
    documentos.MAX_DOCS_POR_SOLICITACAO,
  );
});

test('P1-2 mesma chave simultânea (duplo envio) → um documento, um upload, outro idempotente', async () => {
  const supabase = makeSupabase({ uploadDelayMs: 25 });
  const [r1, r2] = await Promise.all([enviar(supabase), enviar(supabase)]);
  assert.equal(r1.id, r2.id);
  assert.equal([r1, r2].filter((r) => r.idempotent).length, 1);
  assert.equal(supabase.tabelas.shipper_request_documents.length, 1);
  assert.equal(supabase.storage.uploads.length, 1);
});
