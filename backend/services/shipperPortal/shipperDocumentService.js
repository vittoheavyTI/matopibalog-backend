'use strict';

// shipperDocumentService — documentos e comprovantes na fronteira externa.
//
// Regra que organiza tudo aqui (§57/§59): o portal expõe por WHITELIST, nunca
// "a linha inteira menos os campos sensíveis". São três — e só três — origens
// possíveis para um arquivo aparecer ao embarcador:
//
//   1. ele mesmo enviou           -> shipper_request_documents
//   2. a transportadora liberou   -> shipper_document_shares (FRETE_DOCUMENTO)
//   3. comprovante liberado       -> shipper_document_shares (EPOD_EVIDENCIA)
//
// Nada aparece por padrão. Um documento interno de frete continua interno até
// alguém autorizado criar a linha de compartilhamento (§63).
//
// SIGNED URL (§66/§97): a URL assinada só é emitida DEPOIS da checagem de
// fronteira sobre o objeto concreto. Não existe caminho neste arquivo em que
// `createSignedUrl` seja chamado antes de provar que o objeto pertence ao
// embarcador autenticado.

const crypto = require('crypto');
const {
  ShipperPortalError, loadPortalContext, requireOwnedRequest, requireRelationship, throwDb,
} = require('./shipperBoundaryService');

const BUCKET_PORTAL = 'fretes-documentos';
const BUCKET_EVIDENCIAS = 'fretes-evidencias';
const SIGNED_URL_TTL_SECONDS = 300;
const MAX_DOCS_POR_SOLICITACAO = 10; // deve igualar v_limite da migration 149
// Fail-closed: RPC transacional é obrigatória salvo decisão explícita pré-149
// via SHIPPER_PORTAL_DOCUMENT_RPC_MODE=legacy. Falha de descoberta/cache
// (PGRST202/42883) NUNCA contorna a proteção silenciosamente.
const rpcObrigatoria = () => process.env.SHIPPER_PORTAL_DOCUMENT_RPC_MODE !== 'legacy';
// Estados da solicitação que aceitam documento — MESMA lista da RPC (149).
const STATUS_QUE_ACEITAM_DOCUMENTO = ['DRAFT', 'SUBMITTED', 'CHANGES_REQUESTED', 'ACCEPTED'];
// NULL, '' e só-espaços são o MESMO payload (espelho do nullif(btrim()) da
// 149): sem isto, retry com descricao '' contra linha gravada NULL (ou o
// contrário) viraria 409 falso — ou, pior, sucesso falso no sentido inverso.
const normalizarDescricao = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

const EXTENSAO_POR_MIME = {
  'application/pdf': 'pdf',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function userId(user) {
  return user?.uid || user?.id || null;
}

// ---- lado do embarcador: enviar documento da solicitação -------------------

// Serialização por solicitação NESTE processo (P1-2): a sequência
// contar → subir arquivo → inserir não é atômica no PostgREST, então dois
// envios simultâneos liam a mesma contagem e estouravam o limite de
// documentos (e o mesmo client_request_id subia dois arquivos para um
// insert falhar 23505). A fila por solicitação fecha essa janela aqui;
// entre processos, quem arbitra a mesma chave é o índice único
// (request_id, enviado_por, client_request_id) + a releitura no 23505.
const filasDeEnvioPorSolicitacao = new Map();
async function removerUploadOrfao(supabase, storagePath, requestId, motivo) {
  try {
    const { error } = await supabase.storage.from(BUCKET_PORTAL).remove([storagePath]);
    if (error) throw error;
  } catch (e) {
    console.error('[shipperPortal:documento:cleanup] falha ao remover órfão', { request_id: requestId, storage_path: storagePath, motivo, erro: e?.message || String(e) });
  }
}

async function enviarDocumentoDaSolicitacao(supabase, args) {
  const chave = String(args?.requestId || '');
  const anterior = filasDeEnvioPorSolicitacao.get(chave) || Promise.resolve();
  let liberar;
  const atual = new Promise((resolve) => { liberar = resolve; });
  const fila = anterior.then(() => atual);
  filasDeEnvioPorSolicitacao.set(chave, fila);
  await anterior;
  try {
    return await enviarDocumentoDaSolicitacaoInterno(supabase, args);
  } finally {
    liberar();
    if (filasDeEnvioPorSolicitacao.get(chave) === fila) {
      filasDeEnvioPorSolicitacao.delete(chave);
    }
  }
}

async function buscarDocumentoPorChave(supabase, { requestId, portalUserId, clientRequestId }) {
  const { data, error } = await supabase
    .from('shipper_request_documents')
    .select('id, nome_documento, descricao, created_at, status, mime_type, tamanho_bytes, conteudo_sha256')
    .eq('request_id', requestId).eq('enviado_por', portalUserId)
    .eq('client_request_id', clientRequestId).maybeSingle();
  if (error && ['42703', 'PGRST204'].includes(error.code)) {
    const legado = await supabase.from('shipper_request_documents')
      .select('id, nome_documento, descricao, created_at, status, mime_type, tamanho_bytes')
      .eq('request_id', requestId).eq('enviado_por', portalUserId)
      .eq('client_request_id', clientRequestId).maybeSingle();
    throwDb(legado.error, 'Não foi possível verificar o envio do documento.');
    return legado.data ? { ...legado.data, conteudo_sha256: null } : null;
  }
  throwDb(error, 'Não foi possível verificar o envio do documento.');
  return data || null;
}

// Reconciliação por ID após timeout/erro de transporte da RPC. Uma resposta
// perdida não prova rollback: a transação pode ter gravado a linha antes da
// conexão cair. A consulta é somente leitura e não presume ausência em caso
// de falha.
async function buscarDocumentoPorId(supabase, documentoId) {
  const { data, error } = await supabase
    .from('shipper_request_documents')
    .select('id, nome_documento, descricao, created_at, status, mime_type, tamanho_bytes, conteudo_sha256')
    .eq('id', documentoId).maybeSingle();
  throwDb(error, 'Não foi possível reconciliar o envio do documento.');
  return data || null;
}

// Replay só é idempotente se for o MESMO payload (P0-4). Mesma chave com
// outro arquivo/dados é conflito 409 — devolver o documento antigo como
// sucesso faria o arquivo novo sumir sem erro nenhum. Documento cancelado
// também não é replay válido: a chave precisa ser aposentada pelo cliente.
function conferirReplay(existente, { nome, descricao, mimeType, tamanhoBytes, conteudoSha256 }) {
  if (!existente) return null;
  // P0-4: identidade é o CONTEÚDO (SHA-256 calculado no servidor). Nome/
  // tamanho/MIME iguais com bytes diferentes NÃO é replay. Documento antigo
  // sem hash gravado não comprova igualdade -> conflito conservador (nunca
  // sucesso falso descartando o arquivo novo).
  const mesmoPayload = existente.status === 'ativo'
    && existente.nome_documento === nome
    && normalizarDescricao(existente.descricao) === normalizarDescricao(descricao)
    && existente.mime_type === mimeType
    && Number(existente.tamanho_bytes) === Number(tamanhoBytes)
    && Boolean(existente.conteudo_sha256)
    && existente.conteudo_sha256 === conteudoSha256;
  if (!mesmoPayload) {
    throw new ShipperPortalError(
      'Esta identificação de envio já foi usada para outro arquivo. Selecione o arquivo novamente para enviá-lo.',
      { status: 409, code: 'idempotency_conflict' },
    );
  }
  return { ...projetarDocumentoDoEmbarcador(existente), idempotent: true };
}

async function enviarDocumentoDaSolicitacaoInterno(supabase, { portalUserId, requestId, arquivo, body = {} }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  // Fronteira ANTES de qualquer escrita ou upload.
  const request = await requireOwnedRequest(supabase, context, requestId);
  if (!STATUS_QUE_ACEITAM_DOCUMENTO.includes(request.status)) {
    throw new ShipperPortalError('Esta solicitação não aceita novos documentos no estado atual.', {
      status: 409, code: 'request_not_accepting_documents',
    });
  }

  if (!arquivo) {
    throw new ShipperPortalError('Selecione um arquivo para enviar.', { status: 400, code: 'file_required' });
  }
  const extensao = EXTENSAO_POR_MIME[arquivo.mimetype];
  if (!extensao) {
    throw new ShipperPortalError('Formato de arquivo não permitido. Use PDF, XML ou imagem (JPEG, PNG, WebP).', {
      status: 415, code: 'invalid_file_type',
    });
  }

  const nome = typeof body.nome_documento === 'string' && body.nome_documento.trim()
    ? body.nome_documento.trim().slice(0, 120)
    : (arquivo.originalname || 'Documento').slice(0, 120);
  const clientRequestId = typeof body.client_request_id === 'string' && body.client_request_id.trim()
    ? body.client_request_id.trim().slice(0, 120) : null;

  // Payload ÚNICO (P0-4): consulta de replay, upload, RPC e insert direto
  // leem TODOS deste objeto — nenhum caminho recalcula nome/descricao/mime/
  // tamanho/hash por conta própria e diverge dos demais. Tamanho é o do
  // buffer realmente hasheado/enviado, não um metadado do cliente.
  const payload = {
    nome,
    descricao: normalizarDescricao(body.descricao)?.slice(0, 500) || null,
    mimeType: arquivo.mimetype,
    tamanhoBytes: arquivo.buffer.length,
    conteudoSha256: crypto.createHash('sha256').update(arquivo.buffer).digest('hex'),
    clientRequestId,
  };

  // Idempotência ANTES do upload: um retry de rede não pode gerar dois arquivos
  // no storage nem duas linhas. Mesma chave com payload diferente → 409.
  if (clientRequestId) {
    const existente = await buscarDocumentoPorChave(supabase, { requestId, portalUserId, clientRequestId });
    const replay = conferirReplay(existente, payload);
    if (replay) return replay;
  }

  const { count, error: countError } = await supabase
    .from('shipper_request_documents')
    .select('id', { count: 'exact', head: true })
    .eq('request_id', requestId).eq('status', 'ativo');
  throwDb(countError, 'Não foi possível verificar os documentos já enviados.');
  if ((count || 0) >= MAX_DOCS_POR_SOLICITACAO) {
    throw new ShipperPortalError(`Limite de ${MAX_DOCS_POR_SOLICITACAO} documentos por solicitação atingido.`, {
      status: 409, code: 'document_limit_reached',
    });
  }

  const docId = crypto.randomUUID();
  // O caminho carrega a empresa e a solicitação: fica auditável e alinhado com
  // o particionamento já usado pelos documentos internos.
  const storagePath = `${request.empresa_id}/portal/${request.shipper_org_id}/solicitacoes/${requestId}/${docId}.${extensao}`;

  const { error: uploadError } = await supabase.storage
    .from(BUCKET_PORTAL)
    .upload(storagePath, arquivo.buffer, { contentType: payload.mimeType, upsert: false });
  if (uploadError) {
    // Nunca devolvemos a exceção do storage ao usuário externo (§70).
    console.error('[shipperPortal:documento:upload] falha', {
      request_id: requestId, mime: payload.mimeType, size: payload.tamanhoBytes,
      erro: uploadError.message || String(uploadError),
    });
    throw new ShipperPortalError('O arquivo não pôde ser enviado. Tente novamente.', {
      status: 502, code: 'upload_failed',
    });
  }

  // P1-2: registro transacional no banco (migration 149): advisory lock por
  // solicitação + contagem do limite + insert na MESMA transação — duas
  // instâncias disputando a última vaga não estouram o limite. Insert direto
  // SÓ no modo legacy explícito pré-149 (fail-closed: ver rpcObrigatoria).
  let inserido = null;
  let insertError = null;
  if (rpcObrigatoria() && typeof supabase.rpc !== 'function') {
    await removerUploadOrfao(supabase, storagePath, requestId, 'compensacao');
    throw new ShipperPortalError('Não foi possível registrar o documento enviado. Tente novamente.', { status: 502, code: 'document_rpc_unavailable' });
  }
  if (typeof supabase.rpc === 'function') {
    let rpc;
    try {
      rpc = await supabase.rpc('shipper_register_request_document', {
        p_id: docId, p_request_id: requestId, p_empresa_id: request.empresa_id,
        p_shipper_org_id: request.shipper_org_id, p_nome_documento: payload.nome,
        p_descricao: payload.descricao, p_storage_path: storagePath,
        p_mime_type: payload.mimeType, p_tamanho_bytes: payload.tamanhoBytes,
        p_conteudo_sha256: payload.conteudoSha256, p_enviado_por: portalUserId,
        p_client_request_id: payload.clientRequestId,
      });
    } catch (e) {
      // Promise rejeitada também é resultado ambíguo: não assumir rollback.
      rpc = { data: null, error: { code: 'RPC_OUTCOME_UNKNOWN', message: e?.message || String(e) } };
    }

    const erroDeFuncaoAusente = rpc?.error && ['PGRST202', '42883'].includes(rpc.error.code);
    // Estes SQLSTATEs são rejeições transacionais explícitas da função:
    // PostgreSQL reverteu a chamada, então a compensação é segura e os
    // códigos HTTP específicos continuam preservados abaixo.
    const erroTransacionalConhecido = rpc?.error && ['42501', '22023', '23514', '23P01'].includes(rpc.error.code);
    const respostaAmbigua = !erroDeFuncaoAusente && !erroTransacionalConhecido && (rpc?.error || !rpc?.data);
    if (erroTransacionalConhecido) {
      // Compensação única no bloco insertError abaixo (não remover duas vezes).
      insertError = rpc.error;
    } else if (respostaAmbigua) {
      let confirmado = null;
      let falhaConsulta = null;
      try {
        confirmado = await buscarDocumentoPorId(supabase, docId);
      } catch (e) {
        falhaConsulta = e;
      }
      if (confirmado) {
        const replay = conferirReplay(confirmado, payload);
        if (replay) return replay; // a linha aponta para ESTE upload: preservar.
      }
      // A mesma chave pode ter sido concluída por outra instância enquanto
      // esta chamada perdia a resposta. Só removemos nosso upload quando há
      // prova de que existe um registro vencedor distinto.
      if (clientRequestId && !falhaConsulta) {
        try {
          const vencedor = await buscarDocumentoPorChave(supabase, { requestId, portalUserId, clientRequestId });
          if (vencedor) {
            await removerUploadOrfao(supabase, storagePath, requestId, 'rpc_reconciliada_com_vencedor');
            const replay = conferirReplay(vencedor, payload);
            if (replay) return replay;
          }
        } catch (e) {
          if (e instanceof ShipperPortalError && e.code === 'idempotency_conflict') throw e;
          falhaConsulta = e;
        }
      }
      console.error('[shipperPortal:documento:rpc] resultado ambíguo; upload preservado para reconciliação', {
        request_id: requestId, documento_id: docId, storage_path: storagePath,
        rpc_code: rpc?.error?.code || 'empty_response',
        erro_consulta: falhaConsulta?.message || null,
      });
      throw new ShipperPortalError('Não foi possível confirmar o registro do documento. O arquivo foi preservado para verificação; tente novamente mais tarde.', {
        status: 502, code: 'document_rpc_outcome_unknown',
      });
    }

    if (!erroTransacionalConhecido && erroDeFuncaoAusente) {
      if (rpcObrigatoria()) {
        insertError = rpc.error; // fail-closed; função não foi executada.
      }
    } else if (!erroTransacionalConhecido) {
      const r = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
      if (r?.outcome === 'limit') {
        await removerUploadOrfao(supabase, storagePath, requestId, 'compensacao');
        throw new ShipperPortalError(`Limite de ${MAX_DOCS_POR_SOLICITACAO} documentos por solicitação atingido.`, {
          status: 409, code: 'document_limit_reached',
        });
      }
      if (r?.outcome === 'conflict' || r?.outcome === 'replay') {
        await removerUploadOrfao(supabase, storagePath, requestId, 'compensacao');
        const vencedor = r.documento || await buscarDocumentoPorChave(supabase, { requestId, portalUserId, clientRequestId });
        const replay = conferirReplay(vencedor, payload);
        if (replay) return replay;
      }
      if (r?.outcome !== 'inserted' || !r.documento) {
        // A RPC respondeu, mas sem contrato reconhecido. Não apagar o objeto:
        // pode haver commit cuja resposta veio incompleta/incompatível.
        console.error('[shipperPortal:documento:rpc] outcome inválido; upload preservado', {
          request_id: requestId, documento_id: docId, outcome: r?.outcome || null,
        });
        throw new ShipperPortalError('Não foi possível confirmar o registro do documento. O arquivo foi preservado para verificação.', {
          status: 502, code: 'document_rpc_outcome_unknown',
        });
      }
      inserido = r.documento;
    }
  }
  if (!inserido && !insertError) {
    const direto = await supabase
      .from('shipper_request_documents')
      .insert({
        id: docId,
        request_id: requestId,
        empresa_id: request.empresa_id,
        shipper_org_id: request.shipper_org_id,
        nome_documento: payload.nome,
        descricao: payload.descricao,
        storage_path: storagePath,
        mime_type: payload.mimeType,
        tamanho_bytes: payload.tamanhoBytes,
        conteudo_sha256: payload.conteudoSha256,
        enviado_por: portalUserId,
        client_request_id: clientRequestId,
      })
      .select('id, nome_documento, descricao, created_at, status, mime_type').single();
    inserido = direto.data; insertError = direto.error;
    // Coluna ainda não migrada: regrava sem hash (replay futuro será 409
    // conservador até a migration 149, nunca sucesso falso).
    if (insertError && ['42703', 'PGRST204'].includes(insertError.code)) {
      const semHash = await supabase.from('shipper_request_documents').insert({
        id: docId, request_id: requestId, empresa_id: request.empresa_id,
        shipper_org_id: request.shipper_org_id, nome_documento: payload.nome, descricao: payload.descricao,
        storage_path: storagePath, mime_type: payload.mimeType,
        tamanho_bytes: payload.tamanhoBytes, enviado_por: portalUserId,
        client_request_id: clientRequestId,
      }).select('id, nome_documento, descricao, created_at, status, mime_type').single();
      inserido = semHash.data; insertError = semHash.error;
    }
  }

  if (insertError) {
    // Compensação: o arquivo já subiu mas a linha falhou. Remover evita órfão
    // no bucket — e a ausência da linha já garante que ninguém o alcança.
    await removerUploadOrfao(supabase, storagePath, requestId, 'compensacao');
    // Corrida entre processos (P1-2): outro envio com a mesma chave gravou
    // primeiro e o índice único respondeu 23505. Relê o vencedor em vez de
    // devolver 500: mesmo payload → idempotente; payload diferente → 409.
    if (insertError.code === '23505' && clientRequestId) {
      const vencedor = await buscarDocumentoPorChave(supabase, { requestId, portalUserId, clientRequestId });
      const replay = conferirReplay(vencedor, payload);
      if (replay) return replay;
    }
    // Erros de fronteira/parâmetro da RPC têm status próprio — não viram 500.
    if (insertError.code === '42501') {
      throw new ShipperPortalError('Esta solicitação não aceita novos documentos no estado atual.', {
        status: 409, code: 'request_not_accepting_documents',
      });
    }
    if (['23514', '23P01'].includes(insertError.code)) {
      throw new ShipperPortalError('O documento não pôde ser registrado por uma regra de integridade. Selecione o arquivo novamente.', {
        status: 409, code: 'document_constraint_violation',
      });
    }
    if (insertError.code === '22023') {
      throw new ShipperPortalError('Dados do documento inválidos. Selecione o arquivo novamente.', {
        status: 400, code: 'document_invalid_params',
      });
    }
    throwDb(insertError, 'Não foi possível registrar o documento enviado.');
  }

  return projetarDocumentoDoEmbarcador(inserido);
}

function projetarDocumentoDoEmbarcador(row) {
  return {
    id: row.id,
    origem: 'ENVIADO_POR_MIM',
    nome: row.nome_documento,
    descricao: row.descricao || null,
    enviado_em: row.created_at,
    // Tipo do arquivo para a tela decidir entre pré-visualizar e baixar. É
    // metadado do próprio documento do embarcador — `storage_path` JAMAIS entra
    // na projeção (§67).
    mime_type: row.mime_type || null,
  };
}

function projetarCompartilhado(row) {
  return {
    id: row.id,
    origem: row.source_kind === 'EPOD_EVIDENCIA' ? 'COMPROVANTE' : 'ENVIADO_PELA_TRANSPORTADORA',
    nome: row.titulo,
    descricao: null,
    enviado_em: row.shared_at,
  };
}

// Lista tudo que o embarcador pode ver de UMA solicitação: o que ele enviou e o
// que a transportadora liberou. Duas consultas, ambas já restritas à fronteira.
async function listarDocumentosDaSolicitacao(supabase, { portalUserId, requestId }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  await requireOwnedRequest(supabase, context, requestId);

  const [meus, compartilhados] = await Promise.all([
    supabase.from('shipper_request_documents')
      .select('id, nome_documento, descricao, created_at, status, mime_type')
      .eq('request_id', requestId).eq('status', 'ativo')
      .order('created_at', { ascending: false }),
    supabase.from('shipper_document_shares')
      .select('id, source_kind, titulo, shared_at')
      .eq('request_id', requestId)
      .eq('shipper_org_id', context.shipperOrgId)
      .in('relationship_id', context.relationshipIds)
      .eq('status', 'ACTIVE')
      .order('shared_at', { ascending: false }),
  ]);
  throwDb(meus.error, 'Não foi possível carregar seus documentos.');
  throwDb(compartilhados.error, 'Não foi possível carregar os documentos da transportadora.');

  return {
    enviados_por_mim: (meus.data || []).map(projetarDocumentoDoEmbarcador),
    da_transportadora: (compartilhados.data || [])
      .filter((s) => s.source_kind === 'FRETE_DOCUMENTO').map(projetarCompartilhado),
    comprovantes: (compartilhados.data || [])
      .filter((s) => s.source_kind === 'EPOD_EVIDENCIA').map(projetarCompartilhado),
  };
}

// Todos os arquivos do embarcador, de todos os pedidos, em uma lista só.
//
// Existe porque a pessoa procura um comprovante PELO ARQUIVO ("cadê o canhoto
// da entrega?"), não pelo pedido que o originou — e antes isso obrigava a
// lembrar em qual pedido ele estava. A fronteira é a MESMA das outras leituras:
// organização do embarcador + relacionamentos ativos, aplicada no servidor.
// Nenhuma origem nova de arquivo é introduzida aqui: continuam as três de
// sempre, e `storage_path` segue fora da projeção (§67).
async function listarTodosOsDocumentos(supabase, { portalUserId, relationshipId = null }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  // P0-1 (Fase 0): com transportadora selecionada, a lista é SÓ dela — filtro
  // no servidor via requireRelationship (404 p/ vínculo de outro embarcador).
  // Sem seleção, todas as do próprio embarcador (mesma regra das operações).
  const relationshipIds = relationshipId
    ? [requireRelationship(context, relationshipId).id]
    : context.relationshipIds;

  // Os pedidos do embarcador, para dar nome e referência a cada arquivo.
  const { data: requests, error: reqError } = await supabase
    .from('shipper_transport_requests')
    .select('id, reference_code, cargo_name, destination_name')
    .eq('shipper_org_id', context.shipperOrgId)
    .in('relationship_id', relationshipIds);
  throwDb(reqError, 'Não foi possível carregar seus pedidos.');

  const requestIds = (requests || []).map((r) => r.id);
  if (!requestIds.length) return { itens: [] };
  const pedidoPorId = new Map((requests || []).map((r) => [r.id, r]));

  const [meus, compartilhados] = await Promise.all([
    supabase.from('shipper_request_documents')
      .select('id, request_id, nome_documento, descricao, created_at, status, mime_type')
      .in('request_id', requestIds).eq('status', 'ativo')
      .order('created_at', { ascending: false }),
    supabase.from('shipper_document_shares')
      .select('id, request_id, source_kind, titulo, shared_at')
      .in('request_id', requestIds)
      .eq('shipper_org_id', context.shipperOrgId)
      .in('relationship_id', relationshipIds)
      .eq('status', 'ACTIVE')
      .order('shared_at', { ascending: false }),
  ]);
  throwDb(meus.error, 'Não foi possível carregar seus documentos.');
  throwDb(compartilhados.error, 'Não foi possível carregar os documentos da transportadora.');

  const comPedido = (doc, requestId) => {
    const pedido = pedidoPorId.get(requestId);
    return {
      ...doc,
      request_id: requestId,
      pedido_referencia: pedido?.reference_code || null,
      pedido_titulo: pedido ? `${pedido.cargo_name} · ${pedido.destination_name}` : null,
    };
  };

  const itens = [
    ...(meus.data || []).map((row) => comPedido(
      { ...projetarDocumentoDoEmbarcador(row), mime_type: row.mime_type || null }, row.request_id,
    )),
    ...(compartilhados.data || []).map((row) => comPedido(projetarCompartilhado(row), row.request_id)),
  ].sort((a, b) => String(b.enviado_em).localeCompare(String(a.enviado_em)));

  return { itens };
}

// Emissão da URL assinada. Este é o ponto onde um erro de fronteira viraria
// IDOR, então a checagem é explícita e vem ANTES da assinatura, em todos os
// caminhos.
async function urlAssinadaParaEmbarcador(supabase, { portalUserId, documentoId, tipo, relationshipId = null }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  // P0-2 (Fase 0): contexto ativo informado restringe a emissão — documento da
  // transportadora A não gera URL com B selecionada, mesmo conhecendo o id.
  const relationshipIds = relationshipId
    ? [requireRelationship(context, relationshipId).id]
    : context.relationshipIds;

  if (tipo === 'MEU') {
    // Documento que o próprio embarcador enviou: precisa ser da organização
    // dele E de uma solicitação dentro da fronteira.
    const { data: doc, error } = await supabase
      .from('shipper_request_documents')
      .select('id, storage_path, request_id, shipper_org_id, status, mime_type')
      .eq('id', documentoId)
      .eq('shipper_org_id', context.shipperOrgId)
      .eq('status', 'ativo')
      .maybeSingle();
    throwDb(error, 'Não foi possível abrir o documento.');
    if (!doc) throw naoEncontrado();
    // Confirma a solicitação também — se o relacionamento foi revogado, o
    // documento deixa de ser alcançável mesmo pertencendo à organização.
    const pedido = await requireOwnedRequest(supabase, context, doc.request_id);
    if (!relationshipIds.includes(pedido.relationship_id)) throw naoEncontrado();
    return assinar(supabase, BUCKET_PORTAL, doc.storage_path, doc.mime_type);
  }

  // Documento/comprovante liberado pela transportadora. A autoridade é a linha
  // de compartilhamento ATIVA — revogar corta o acesso aqui (§105).
  const { data: share, error } = await supabase
    .from('shipper_document_shares')
    .select('id, source_kind, frete_documento_id, epod_evidencia_id, status, request_id, empresa_id, frete_id')
    .eq('id', documentoId)
    .eq('shipper_org_id', context.shipperOrgId)
    .in('relationship_id', relationshipIds)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  throwDb(error, 'Não foi possível abrir o documento.');
  if (!share) throw naoEncontrado();

  // Defesa em profundidade (§23): as FKs já provam a cadeia na gravação, mas na
  // hora de assinar reconferimos empresa e frete do objeto. "A linha de
  // compartilhamento existe" não pode ser tratado como "tudo que ela referencia
  // continua válido" — o arquivo pode ter sido cancelado ou a evidência
  // reprovada depois do compartilhamento.
  if (share.source_kind === 'FRETE_DOCUMENTO') {
    const { data: doc, error: docError } = await supabase
      .from('frete_documentos').select('storage_path, status, mime')
      .eq('id', share.frete_documento_id)
      .eq('frete_id', share.frete_id)
      .eq('empresa_id', share.empresa_id)
      .maybeSingle();
    throwDb(docError, 'Não foi possível abrir o documento.');
    if (!doc || doc.status !== 'ativo') throw naoEncontrado();
    return assinar(supabase, BUCKET_PORTAL, doc.storage_path, doc.mime);
  }

  const { data: evid, error: evidError } = await supabase
    .from('frete_epod_evidencias').select('storage_path, status, mime')
    .eq('id', share.epod_evidencia_id)
    .eq('frete_id', share.frete_id)
    .eq('empresa_id', share.empresa_id)
    .maybeSingle();
  throwDb(evidError, 'Não foi possível abrir o comprovante.');
  // Dupla trava (§71/§72): mesmo compartilhada, uma evidência que deixou de
  // estar aprovada não é servida como comprovante final.
  if (!evid || evid.status !== 'aprovada') throw naoEncontrado();
  return assinar(supabase, BUCKET_EVIDENCIAS, evid.storage_path, evid.mime);
}

function naoEncontrado() {
  return new ShipperPortalError('Documento não encontrado.', { status: 404, code: 'document_not_found' });
}

// `mimeType` acompanha a URL para o portal decidir COMO mostrar o arquivo:
// imagem e PDF ganham pré-visualização embutida, o resto cai em download
// (VIS-08). É metadado do próprio objeto já validado acima — não abre fronteira
// nova nem revela `storage_path`.
async function assinar(supabase, bucket, storagePath, mimeType = null) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    throw new ShipperPortalError('Não foi possível abrir o arquivo agora. Tente novamente.', {
      status: 502, code: 'signed_url_failed',
    });
  }
  return {
    url: data.signedUrl,
    expira_em_segundos: SIGNED_URL_TTL_SECONDS,
    mime_type: mimeType || null,
  };
}

// ---- lado da transportadora: compartilhar / revogar -----------------------

// O que a transportadora PODE oferecer ao embarcador de uma solicitação: os
// documentos e comprovantes dos fretes que nasceram daquela solicitação.
// Note a proveniência: partimos da solicitação, não de uma busca por empresa.
async function listarCompartilhaveis(supabase, { empresaId, requestId }) {
  const { data: request, error } = await supabase
    .from('shipper_transport_requests')
    .select('id, empresa_id, campaign_id, relationship_id, shipper_org_id')
    .eq('id', requestId).eq('empresa_id', empresaId).maybeSingle();
  throwDb(error, 'Não foi possível carregar a solicitação.');
  if (!request) {
    throw new ShipperPortalError('Solicitação não encontrada.', { status: 404, code: 'request_not_found' });
  }
  if (!request.campaign_id) return { documentos: [], comprovantes: [], ja_compartilhados: [] };

  const { data: vinculos, error: vinculoError } = await supabase
    .from('campaign_trip_freights').select('frete_id').eq('campaign_id', request.campaign_id);
  throwDb(vinculoError, 'Não foi possível carregar as viagens da operação.');
  const freteIds = [...new Set((vinculos || []).map((v) => v.frete_id).filter(Boolean))];
  if (!freteIds.length) return { documentos: [], comprovantes: [], ja_compartilhados: [] };

  const { data: docs, error: docsError } = await supabase
    .from('frete_documentos')
    .select('id, frete_id, empresa_id, tipo, nome_documento, nome_arquivo, created_at, status')
    .in('frete_id', freteIds).eq('status', 'ativo').eq('empresa_id', empresaId);
  throwDb(docsError, 'Não foi possível carregar os documentos.');

  // Somente evidências APROVADAS entram na lista de comprovantes ofertáveis
  // (§71/§72): rascunho, pendente ou rejeitada não são prova de entrega.
  // `frete_epod_evidencias` já carrega `frete_id` e `empresa_id`, então a
  // consulta parte direto dos fretes provados desta operação — sem passar pelo
  // ePOD e sem depender de o vínculo estar coerente.
  const { data: evid, error: evidError } = await supabase
    .from('frete_epod_evidencias')
    // Sem `tipo`: essa coluna não faz parte da cadeia versionada de migrations
    // (048/050), e o serviço não precisa dela — pedir uma coluna que pode não
    // existir quebraria a listagem inteira por nada.
    .select('id, frete_id, empresa_id, epod_id, created_at, status')
    .in('frete_id', freteIds).eq('empresa_id', empresaId).eq('status', 'aprovada');
  throwDb(evidError, 'Não foi possível carregar os comprovantes.');
  const evidencias = evid || [];

  const { data: jaCompartilhados, error: shareError } = await supabase
    .from('shipper_document_shares')
    .select('id, source_kind, frete_documento_id, epod_evidencia_id, titulo, status, shared_at')
    .eq('request_id', requestId).eq('status', 'ACTIVE');
  throwDb(shareError, 'Não foi possível carregar os compartilhamentos.');
  const docsCompartilhados = new Set((jaCompartilhados || []).map((s) => s.frete_documento_id).filter(Boolean));
  const evidCompartilhadas = new Set((jaCompartilhados || []).map((s) => s.epod_evidencia_id).filter(Boolean));

  return {
    // `frete_id` acompanha cada item porque é parte da proveniência que a
    // gravação do compartilhamento precisa registrar — o banco vai exigi-la.
    documentos: (docs || []).map((d) => ({
      id: d.id,
      frete_id: d.frete_id,
      titulo: d.nome_documento || d.nome_arquivo || d.tipo?.toUpperCase() || 'Documento',
      tipo: d.tipo,
      criado_em: d.created_at,
      compartilhado: docsCompartilhados.has(d.id),
    })),
    comprovantes: evidencias.map((e) => ({
      id: e.id,
      frete_id: e.frete_id,
      titulo: 'Comprovante de entrega',
      criado_em: e.created_at,
      compartilhado: evidCompartilhadas.has(e.id),
    })),
    ja_compartilhados: (jaCompartilhados || []).map((s) => ({
      id: s.id, titulo: s.titulo, origem: s.source_kind, desde: s.shared_at,
    })),
  };
}

// Compartilhar é uma decisão explícita e registrada. Replay do mesmo
// compartilhamento converge em vez de estourar erro (§105).
async function compartilhar(supabase, { empresaId, user, requestId, body = {} }) {
  const sourceKind = String(body.source_kind || '').trim().toUpperCase();
  if (!['FRETE_DOCUMENTO', 'EPOD_EVIDENCIA'].includes(sourceKind)) {
    throw new ShipperPortalError('Tipo de documento inválido.', { status: 400, code: 'invalid_source_kind' });
  }
  const objetoId = String(body.objeto_id || '').trim();
  if (!objetoId) {
    throw new ShipperPortalError('Informe o documento a compartilhar.', { status: 400, code: 'missing_object' });
  }

  const { data: request, error } = await supabase
    .from('shipper_transport_requests')
    .select('id, empresa_id, campaign_id, relationship_id, shipper_org_id')
    .eq('id', requestId).eq('empresa_id', empresaId).maybeSingle();
  throwDb(error, 'Não foi possível carregar a solicitação.');
  if (!request) {
    throw new ShipperPortalError('Solicitação não encontrada.', { status: 404, code: 'request_not_found' });
  }

  // O objeto precisa PROVADAMENTE pertencer à operação que nasceu desta
  // solicitação. Sem esta checagem, um id de documento de outra empresa
  // poderia ser compartilhado só por ser conhecido.
  const elegiveis = await listarCompartilhaveis(supabase, { empresaId, requestId });
  const fonte = sourceKind === 'FRETE_DOCUMENTO'
    ? elegiveis.documentos.find((d) => d.id === objetoId)
    : elegiveis.comprovantes.find((c) => c.id === objetoId);
  if (!fonte) {
    throw new ShipperPortalError('Este documento não pertence a esta operação.', {
      status: 404, code: 'document_not_eligible',
    });
  }

  const jaAtivo = await supabase
    .from('shipper_document_shares')
    .select('id')
    .eq('relationship_id', request.relationship_id)
    .eq('status', 'ACTIVE')
    .eq(sourceKind === 'FRETE_DOCUMENTO' ? 'frete_documento_id' : 'epod_evidencia_id', objetoId)
    .maybeSingle();
  if (jaAtivo.data) return { id: jaAtivo.data.id, ja_estava_compartilhado: true };

  // Proveniência COMPLETA na linha (HIGH-02). A checagem de elegibilidade acima
  // continua valendo como primeira barreira e mensagem amigável; estas colunas
  // são o que permite ao BANCO recusar sozinho uma combinação impossível.
  const { data, error: insertError } = await supabase
    .from('shipper_document_shares')
    .insert({
      empresa_id: empresaId,
      shipper_org_id: request.shipper_org_id,
      relationship_id: request.relationship_id,
      request_id: requestId,
      campaign_id: request.campaign_id,
      frete_id: fonte.frete_id,
      source_kind: sourceKind,
      frete_documento_id: sourceKind === 'FRETE_DOCUMENTO' ? objetoId : null,
      epod_evidencia_id: sourceKind === 'EPOD_EVIDENCIA' ? objetoId : null,
      titulo: (body.titulo && String(body.titulo).trim().slice(0, 160)) || fonte.titulo,
      shared_by: userId(user),
    })
    .select('id').single();
  if (insertError && insertError.code === '23503') {
    // Violação de FK aqui significa que a cadeia de proveniência não fecha —
    // é o banco recusando o que a aplicação deixou passar.
    throw new ShipperPortalError('Este documento não pertence a esta operação.', {
      status: 409, code: 'document_provenance_invalid',
    });
  }
  throwDb(insertError, 'Não foi possível compartilhar o documento.');
  return { id: data.id, ja_estava_compartilhado: false };
}

// Documentos que o EMBARCADOR enviou, vistos pelo lado da transportadora
// (HIGH-05). Sem isto, o operador recebia anexos que não conseguia abrir — o
// que torna o envio de documento pelo portal inútil na prática.
//
// Projeção por whitelist também aqui: `storage_path` nunca sai.
async function listarDocumentosDoEmbarcador(supabase, { empresaId, requestId }) {
  const { data: request, error } = await supabase
    .from('shipper_transport_requests').select('id')
    .eq('id', requestId).eq('empresa_id', empresaId).maybeSingle();
  throwDb(error, 'Não foi possível carregar a solicitação.');
  if (!request) {
    throw new ShipperPortalError('Solicitação não encontrada.', { status: 404, code: 'request_not_found' });
  }

  const { data, error: docsError } = await supabase
    .from('shipper_request_documents')
    .select('id, nome_documento, descricao, mime_type, tamanho_bytes, created_at')
    .eq('request_id', requestId).eq('empresa_id', empresaId).eq('status', 'ativo')
    .order('created_at', { ascending: false });
  throwDb(docsError, 'Não foi possível carregar os documentos do embarcador.');

  return {
    itens: (data || []).map((d) => ({
      id: d.id,
      nome: d.nome_documento,
      descricao: d.descricao || null,
      tipo_arquivo: d.mime_type || null,
      tamanho_bytes: d.tamanho_bytes || null,
      enviado_em: d.created_at,
    })),
  };
}

// URL assinada para a transportadora abrir um documento enviado pelo embarcador.
// A fronteira aqui é o tenant + a solicitação: o documento precisa pertencer a
// uma solicitação DESTA empresa.
async function urlAssinadaParaTransportadora(supabase, { empresaId, requestId, documentoId }) {
  const { data: doc, error } = await supabase
    .from('shipper_request_documents')
    .select('id, storage_path, status, request_id, empresa_id, mime_type')
    .eq('id', documentoId)
    .eq('request_id', requestId)
    .eq('empresa_id', empresaId)
    .eq('status', 'ativo')
    .maybeSingle();
  throwDb(error, 'Não foi possível abrir o documento.');
  if (!doc) throw naoEncontrado();
  return assinar(supabase, BUCKET_PORTAL, doc.storage_path, doc.mime_type);
}

async function revogarCompartilhamento(supabase, { empresaId, user, shareId }) {
  const { data, error } = await supabase
    .from('shipper_document_shares')
    .update({ status: 'REVOKED', revoked_at: new Date().toISOString(), revoked_by: userId(user) })
    .eq('id', shareId).eq('empresa_id', empresaId).eq('status', 'ACTIVE')
    .select('id, status').maybeSingle();
  throwDb(error, 'Não foi possível revogar o compartilhamento.');
  if (!data) {
    throw new ShipperPortalError('Este compartilhamento não está ativo ou não foi encontrado.', {
      status: 404, code: 'share_not_found',
    });
  }
  return data;
}

module.exports = {
  enviarDocumentoDaSolicitacao,
  listarDocumentosDaSolicitacao,
  listarTodosOsDocumentos,
  urlAssinadaParaEmbarcador,
  listarCompartilhaveis,
  compartilhar,
  revogarCompartilhamento,
  listarDocumentosDoEmbarcador,
  urlAssinadaParaTransportadora,
  EXTENSAO_POR_MIME,
  MAX_DOCS_POR_SOLICITACAO,
  STATUS_QUE_ACEITAM_DOCUMENTO,
  SIGNED_URL_TTL_SECONDS,
};
