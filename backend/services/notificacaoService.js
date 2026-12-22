const supabase = require('../config/supabase');
const pushService = require('./pushService');
const { loadEffectivePermissions } = require('./permissions/permissionResolver');
const { categoriaNotificacao, ehPlataforma } = require('./notificacaoEscopo');
const { membershipAlcancaUnidade } = require('./operationalScopeDomainService');

// Frente B item 2 — destinatário de notificação de empresa é quem tem a
// PERMISSÃO EFETIVA do evento (quem precisa saber/agir), não a classe legada
// tipo='admin' (todo interno a carrega: operador recebia lançamento pendente
// sem poder aprovar, financeiro recebia frota, etc. = spam + vazamento de
// existência). Motorista nunca entra no fan-out interno (contexto próprio é
// notificado nominalmente). Incidente/observabilidade continua super-admin
// (trava em criarNotificacao), nunca cliente.
const PERMISSAO_POR_TIPO_NOTIFICACAO = Object.freeze({
  frete_criado: 'freight.view',
  frete_finalizado: 'freight.view',
  frete_cancelado: 'freight.view',
  lancamento_decidido: 'launch.approve',
  lancamento_criado: 'launch.approve',
  epod_evidencia: 'documents.manage',
  ocorrencia_criada: 'freight.view',
  conta_vinculada: 'drivers.view',
  motorista_comissao_alterada: 'drivers.manage',
  dashboard_modelo_empresa: 'company.settings.manage',
  reforma_tributaria_configuracao: 'finance.tax.view',
  fiscal_documento: 'finance.tax.view',
  inadimplencia: 'finance.saas.view',
  estrutura_operacional: 'estrutura_operacional.gerenciar',
  torre_alerta: 'reports.operational.view',
  frete_aguardando_aprovacao: 'launch.approve',
  frete_aprovacao_decidida: 'freight.view',
  embarcador_solicitacao: 'shipper_portal.requests.review',
});

function permissaoDoEvento(tipo, permissaoExplicita) {
  if (permissaoExplicita) return permissaoExplicita;
  if (PERMISSAO_POR_TIPO_NOTIFICACAO[tipo]) return PERMISSAO_POR_TIPO_NOTIFICACAO[tipo];
  if (typeof tipo === 'string' && (tipo.startsWith('frota_') || tipo.startsWith('pendencia'))) return 'fleet.view';
  return null;
}

function logFalha(contexto, error) {
  console.error('[notificacaoService] Falha controlada', {
    contexto,
    codigo: error?.code || null,
    erro: error?.message || String(error),
  });
}

function metadataSegura(metadata) {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata
    : {};
}

async function criarNotificacao({
  empresa_id = null,
  usuario_id,
  tipo,
  titulo,
  mensagem,
  entidade_tipo = null,
  entidade_id = null,
  metadata = {},
  dedupe_key = null,
  severity = null,
  alert_key = null,
  requires_ack = false,
}) {
  if (!usuario_id || !tipo || !titulo || !mensagem) {
    logFalha('payload_invalido', new Error('usuario_id, tipo, titulo e mensagem sao obrigatorios'));
    return null;
  }

  const chaveDedupe = dedupe_key ? `${usuario_id}:${dedupe_key}` : null;

  // Trava na origem: notificação de incidente/Saúde da Operação só para
  // super-admin — nunca cliente/gestor, mesmo se um chamador errar o destino.
  const meta = metadataSegura(metadata);
  if (meta.modulo === 'observabilidade'
    || (typeof meta.link === 'string' && meta.link.startsWith('/saude-operacao'))) {
    try {
      const { data: destinatario } = await supabase
        .from('usuarios').select('is_super_admin').eq('id', usuario_id).maybeSingle();
      if (destinatario?.is_super_admin !== true) return null;
    } catch (_) {
      return null; // fail-closed: sem confirmar super-admin, não entrega
    }
  }

  try {
    if (chaveDedupe) {
      const { data: existente, error: buscaError } = await supabase
        .from('notificacoes')
        .select('id, usuario_id, empresa_id, tipo, titulo, mensagem, referencia_tipo, referencia_id, lida, metadata, created_at, read_at')
        .eq('dedupe_key', chaveDedupe)
        .maybeSingle();
      if (buscaError) throw buscaError;
      if (existente) return existente;
    }

    const linha = {
      usuario_id,
      empresa_id,
      tipo,
      titulo,
      mensagem,
      referencia_tipo: entidade_tipo,
      referencia_id: entidade_id,
      metadata: { ...metadataSegura(metadata), categoria: categoriaNotificacao({ tipo, empresa_id, metadata }) },
      dedupe_key: chaveDedupe,
    };
    // Severidade/ciência (migration 108): só entra quando informado; antes
    // da migration, o insert tenta com e repete sem (nunca perde o aviso).
    const comSeveridade = severity || alert_key || requires_ack
      ? { ...linha, severity, alert_key, requires_ack: requires_ack === true }
      : linha;
    let { data, error } = await supabase
      .from('notificacoes')
      .insert(comSeveridade)
      .select('id, usuario_id, empresa_id, tipo, titulo, mensagem, referencia_tipo, referencia_id, lida, metadata, created_at, read_at')
      .single();
    if (error && comSeveridade !== linha
        && (error.code === 'PGRST204' || error.code === '42703' || /severity|alert_key|requires_ack/i.test(error.message || ''))) {
      ({ data, error } = await supabase
        .from('notificacoes')
        .insert(linha)
        .select('id, usuario_id, empresa_id, tipo, titulo, mensagem, referencia_tipo, referencia_id, lida, metadata, created_at, read_at')
        .single());
    }

    if (error) throw error;

    // Push best-effort a partir da notificacao recem-criada (fonte da verdade).
    // Fire-and-forget: nunca await de forma que atrase/quebre o fluxo principal;
    // o proprio pushService engole qualquer falha e ignora se o Firebase nao
    // estiver configurado. So dispara para insert novo (dedupe existente sai antes).
    pushService.enviarParaUsuario(usuario_id, {
      titulo,
      mensagem,
      data: {
        notificacao_id: data.id,
        tipo,
        referencia_tipo: entidade_tipo,
        referencia_id: entidade_id,
        // Chamada de frete com app fechado: o handler do app le oferta_id/
        // entidade_id + expires_at para tocar identificado e parar no prazo.
        entidade_id,
        ...(tipo === 'freight_call_offer' ? { oferta_id: entidade_id } : {}),
        ...(metadata?.expires_at ? { expires_at: metadata.expires_at } : {}),
        ...(tipo === 'freight_call_offer' && metadata?.call_id
          ? { call_id: metadata.call_id } : {}),
        ...(tipo === 'freight_call_offer' && metadata?.tentativa_numero
          ? { tentativa_numero: metadata.tentativa_numero } : {}),
      },
    }).catch(() => {});

    return data;
  } catch (error) {
    // Uma corrida no mesmo evento pode atingir o indice unico. O evento principal
    // continua valido; a notificacao duplicada e simplesmente descartada.
    if (error?.code !== '23505') logFalha(tipo, error);
    return null;
  }
}

async function criarParaUsuario(usuario_id, dados) {
  return criarNotificacao({ ...dados, usuario_id });
}

// somenteAdmins é legado: mantido como alias que resolve a permissão pelo
// tipo do evento. Sem permissão conhecida, ninguém recebe (fail-closed).
// D4 (Frente D): com unidade informada e controle por escopo enforced,
// destinatário precisa alcançar a unidade (membership GLOBAL/LOCAL/
// REGIONAL). Legado/configured mantém o fan-out da empresa inteira; sem
// unidade informada é evento de empresa, comportamento atual. Erro ao
// verificar = fail-closed (ninguém recebe) em vez de vazar p/ outra filial.
async function filtrarPorUnidade(empresa_id, destinatarios, unidadeOperacionalId) {
  if (!unidadeOperacionalId || !destinatarios.length) return destinatarios;
  const { data: empresa, error: empresaError } = await supabase
    .from('empresas').select('id, operational_scope_mode').eq('id', empresa_id).maybeSingle();
  if (empresaError) throw empresaError;
  if ((empresa?.operational_scope_mode || 'legacy') !== 'enforced') return destinatarios;
  const ids = destinatarios.filter((u) => u.is_super_admin !== true).map((u) => u.id);
  if (!ids.length) return destinatarios;
  const [membershipsRes, regionalRes] = await Promise.all([
    supabase.from('usuario_operacional_memberships')
      .select('usuario_id, empresa_id, unidade_operacional_id, regiao_operacional_id, scope_level, status')
      .eq('empresa_id', empresa_id).in('usuario_id', ids),
    supabase.from('regiao_operacional_unidades')
      .select('regiao_id, empresa_id, unidade_operacional_id, status')
      .eq('empresa_id', empresa_id),
  ]);
  if (membershipsRes.error) throw membershipsRes.error;
  if (regionalRes.error) throw regionalRes.error;
  const porUsuario = new Map();
  for (const m of membershipsRes.data || []) {
    if (!porUsuario.has(m.usuario_id)) porUsuario.set(m.usuario_id, []);
    porUsuario.get(m.usuario_id).push(m);
  }
  return destinatarios.filter((usuario) => usuario.is_super_admin === true
    || membershipAlcancaUnidade(porUsuario.get(usuario.id) || [], regionalRes.data || [], unidadeOperacionalId));
}

async function criarParaEmpresa(empresa_id, dados, { somenteAdmins = false, permissao = null, excluir_usuario_id = null, unidade_operacional_id = null } = {}) {
  if (!empresa_id) return [];
  const permissaoEvento = permissaoDoEvento(dados?.tipo, permissao);
  if ((somenteAdmins || permissao) && !permissaoEvento) {
    logFalha('empresa_sem_permissao_evento', new Error(`tipo=${dados?.tipo || '?'}`));
    return [];
  }

  try {
    let query = supabase
      .from('usuarios')
      .select('id, tipo, is_super_admin')
      .eq('empresa_id', empresa_id)
      .eq('status', 'ativo');

    if (permissaoEvento) query = query.eq('tipo', 'admin');
    // Evita notificar quem executou a acao (ex.: o admin que criou o frete no painel).
    if (excluir_usuario_id) query = query.neq('id', excluir_usuario_id);

    const { data: usuarios, error } = await query;
    if (error) throw error;

    let destinatarios = usuarios || [];
    // Escopo (2026-12-14): operacional de cliente não entra na caixa/push do
    // super-admin, mesmo se ele for admin da empresa — ele vê o resumo
    // agrupado no feed da empresa e só recebe direto o que é plataforma,
    // escalonado ou SLA estourando (categoriaNotificacao). Nada some: a
    // empresa continua recebendo normalmente. Alerta da Torre escalado
    // (metadata.escalado) é plataforma e chega ao super-admin.
    if (!ehPlataforma({ tipo: dados?.tipo, empresa_id, metadata: dados?.metadata })) {
      destinatarios = destinatarios.filter((usuario) => usuario.is_super_admin !== true);
    }
    if (permissaoEvento) {
      const avaliados = await Promise.all(destinatarios.map(async (usuario) => {
        if (usuario.is_super_admin === true) return usuario;
        try {
          const eff = await loadEffectivePermissions(supabase, {
            uid: usuario.id, tipo: 'admin', empresa_id,
          });
          return eff?.permissions?.[permissaoEvento] === true ? usuario : null;
        } catch (_) {
          return null; // fail-closed por destinatário
        }
      }));
      destinatarios = avaliados.filter(Boolean);
    }

    destinatarios = await filtrarPorUnidade(
      empresa_id, destinatarios, unidade_operacional_id || dados?.unidade_operacional_id || null,
    );

    const resultados = await Promise.all(destinatarios.map((usuario) =>
      criarParaUsuario(usuario.id, { ...dados, empresa_id })
    ));
    return resultados.filter(Boolean);
  } catch (error) {
    logFalha('empresa', error);
    return [];
  }
}

async function notificarFreteCriado(frete, { actorId = null } = {}) {
  const paraMotorista = criarParaUsuario(frete.motorista_id, {
    empresa_id: frete.empresa_id,
    tipo: 'frete_criado',
    titulo: 'Frete criado',
    mensagem: `Seu frete de ${frete.origem} para ${frete.destino} foi criado.`,
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `frete_criado:${frete.id}`,
  });
  // O painel dos admins tambem recebe o evento (menos quem criou, para nao notificar a propria acao).
  const paraAdmins = criarParaEmpresa(frete.empresa_id, {
    tipo: 'frete_criado',
    titulo: 'Novo frete criado',
    mensagem: `Frete de ${frete.origem} para ${frete.destino} foi criado.`,
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `frete_criado_admin:${frete.id}`,
  }, { permissao: 'freight.view', excluir_usuario_id: actorId, unidade_operacional_id: frete.unidade_operacional_id || null });
  const [, resultadoAdmins] = await Promise.all([paraMotorista, paraAdmins]);
  return resultadoAdmins;
}

async function notificarViagemFinalizada(frete, { actorId = null } = {}) {
  const paraMotorista = criarParaUsuario(frete.motorista_id, {
    empresa_id: frete.empresa_id,
    tipo: 'frete_finalizado',
    titulo: 'Frete finalizado',
    mensagem: `Seu frete de ${frete.origem} para ${frete.destino} foi finalizado.`,
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `frete_finalizado:${frete.id}`,
  });
  const paraAdmins = criarParaEmpresa(frete.empresa_id, {
    tipo: 'frete_finalizado',
    titulo: 'Frete finalizado',
    mensagem: `Frete de ${frete.origem} para ${frete.destino} foi finalizado.`,
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `frete_finalizado_admin:${frete.id}`,
  }, { permissao: 'freight.view', excluir_usuario_id: actorId, unidade_operacional_id: frete.unidade_operacional_id || null });
  const [, resultadoAdmins] = await Promise.all([paraMotorista, paraAdmins]);
  return resultadoAdmins;
}

async function notificarLancamentoCriado(lancamento, tipo) {
  if (lancamento.status !== 'pendente') return [];
  const label = { despesa: 'Despesa', abastecimento: 'Abastecimento', vale: 'Vale' }[tipo] || 'Lancamento';
  return criarParaEmpresa(lancamento.empresa_id, {
    tipo: 'lancamento_criado',
    titulo: 'Novo lancamento pendente',
    mensagem: `${label} aguardando aprovacao.`,
    entidade_id: lancamento.id,
    entidade_tipo: tipo,
    dedupe_key: `lancamento_criado:${tipo}:${lancamento.id}`,
  }, { permissao: 'launch.approve', unidade_operacional_id: lancamento.unidade_operacional_id || null });
}

// Lancamento criado PELO PAINEL (admin) que impacta o motorista. O fluxo padrao
// so avisa quem aprova (notificarLancamentoCriado, launch.approve) e, quando nasce
// aprovado, nem isso — entao o motorista nunca era avisado. Aqui informamos o
// motorista. Nao duplica com o fluxo de aprovacao/rejeicao (notificarLancamento-
// Resolvido), que so ocorre depois, na acao de resolver o lancamento.
async function notificarLancamentoParaMotorista(lancamento, tipo) {
  if (!lancamento || !lancamento.motorista_id) return null;
  return criarParaUsuario(lancamento.motorista_id, {
    empresa_id: lancamento.empresa_id,
    tipo: 'lancamento_criado',
    titulo: 'Novo lancamento registrado',
    mensagem: 'Um lancamento foi registrado no seu frete.',
    entidade_id: lancamento.id,
    entidade_tipo: tipo,
    dedupe_key: `lancamento_motorista:${tipo}:${lancamento.id}`,
  });
}

async function notificarLancamentoResolvido(lancamento, tipo, aprovado) {
  const acao = aprovado ? 'aprovado' : 'rejeitado';
  const label = { despesa: 'Despesa', abastecimento: 'Abastecimento', vale: 'Vale' }[tipo] || 'Lancamento';
  return criarParaUsuario(lancamento.motorista_id, {
    empresa_id: lancamento.empresa_id,
    tipo: aprovado ? 'lancamento_aprovado' : 'lancamento_rejeitado',
    titulo: `${label} ${acao}`,
    mensagem: `Seu lancamento foi ${acao}.`,
    entidade_id: lancamento.id,
    entidade_tipo: tipo,
    dedupe_key: `lancamento_${acao}:${tipo}:${lancamento.id}`,
  });
}


// Aprovação do gestor (configurável por empresa): lançamento aguardando avisa
// só quem pode aprovar (launch.approve), menos quem lançou. Motorista NÃO é
// avisado nesta etapa — só depois da aprovação.
async function notificarAprovacaoSolicitada({ empresa_id, origem, destino, entidade_tipo, entidade_id, actorId = null, unidade_operacional_id = null }) {
  return criarParaEmpresa(empresa_id, {
    tipo: 'frete_aguardando_aprovacao',
    titulo: 'Frete aguardando aprovação',
    mensagem: `Frete de ${origem} para ${destino} aguardando aprovação do gestor.`,
    entidade_id,
    entidade_tipo,
    dedupe_key: `frete_aguardando_aprovacao:${entidade_tipo}:${entidade_id}`,
    metadata: { link: '/mesa-frete?etapa=gestor' },
  }, { permissao: 'launch.approve', excluir_usuario_id: actorId, unidade_operacional_id });
}

// Decisão do gestor: avisa quem lançou (nominal) e os demais aprovadores,
// menos quem decidiu. Recusa carrega o motivo.
async function notificarAprovacaoDecidida({ empresa_id, origem, destino, entidade_tipo, entidade_id, solicitanteId = null, aprovado, motivo = null, observacao = null, actorId = null, gestorNome = null, unidade_operacional_id = null }) {
  const acao = aprovado ? 'aprovado' : 'recusado';
  const mensagem = aprovado
    ? `Frete de ${origem} para ${destino} aprovado${gestorNome ? ` por ${gestorNome}` : ' pelo gestor'}.${observacao ? ` Observação do gestor: ${observacao}` : ''}`
    : `Frete de ${origem} para ${destino} recusado${gestorNome ? ` por ${gestorNome}` : ' pelo gestor'}.${motivo ? ` Motivo: ${motivo}` : ''}`;
  const tarefas = [criarParaEmpresa(empresa_id, {
    tipo: 'frete_aprovacao_decidida',
    titulo: `Frete ${acao} pelo gestor`,
    mensagem,
    entidade_id,
    entidade_tipo,
    dedupe_key: `frete_aprovacao_decidida:${entidade_tipo}:${entidade_id}`,
    metadata: { link: '/mesa-frete?etapa=gestor' },
  }, { permissao: 'launch.approve', excluir_usuario_id: actorId, unidade_operacional_id })];
  if (solicitanteId && solicitanteId !== actorId) {
    tarefas.push(criarParaUsuario(solicitanteId, {
      empresa_id,
      tipo: 'frete_aprovacao_decidida',
      titulo: `Seu frete foi ${acao}`,
      mensagem,
      entidade_id,
      entidade_tipo,
      dedupe_key: `frete_aprovacao_decidida_solicitante:${entidade_tipo}:${entidade_id}`,
      metadata: { link: '/mesa-frete' },
    }));
  }
  return Promise.all(tarefas);
}

// ── ePOD (comprovação de entrega) ──────────────────────────────────────────
// Motorista envia uma evidência → avisa os admins da empresa (menos quem agiu).
async function notificarEpodEvidenciaEnviada(frete, evidenciaId, { actorId = null } = {}) {
  if (!frete || !frete.empresa_id) return [];
  return criarParaEmpresa(frete.empresa_id, {
    tipo: 'epod_evidencia',
    titulo: 'Nova comprovação de entrega',
    mensagem: 'Nova comprovação de entrega aguardando validação.',
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `epod_evid_enviada:${evidenciaId}`,
  }, { permissao: 'documents.manage', excluir_usuario_id: actorId, unidade_operacional_id: frete.unidade_operacional_id || null });
}

// Admin aprova uma evidência → avisa o motorista do frete.
async function notificarEpodEvidenciaAprovada(frete, evidenciaId) {
  if (!frete || !frete.motorista_id) return null;
  return criarParaUsuario(frete.motorista_id, {
    empresa_id: frete.empresa_id,
    tipo: 'epod_aprovada',
    titulo: 'Comprovante aprovado',
    mensagem: 'Comprovante de entrega aprovado.',
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `epod_evid_aprovada:${evidenciaId}`,
  });
}

// Admin rejeita uma evidência → avisa o motorista, com o motivo quando houver.
async function notificarEpodEvidenciaRejeitada(frete, evidenciaId, motivo) {
  if (!frete || !frete.motorista_id) return null;
  const detalhe = motivo && String(motivo).trim() ? ` Motivo: ${String(motivo).trim()}` : '';
  return criarParaUsuario(frete.motorista_id, {
    empresa_id: frete.empresa_id,
    tipo: 'epod_rejeitada',
    titulo: 'Comprovante rejeitado',
    mensagem: `Comprovante rejeitado. Envie uma nova evidência.${detalhe}`,
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `epod_evid_rejeitada:${evidenciaId}`,
  });
}

// ── Ocorrências logísticas ─────────────────────────────────────────────────
async function notificarOcorrenciaCriada(frete, ocorrenciaId, { actorId = null } = {}) {
  if (!frete || !frete.empresa_id) return [];
  return criarParaEmpresa(frete.empresa_id, {
    tipo: 'ocorrencia_criada',
    titulo: 'Nova ocorrência no frete',
    mensagem: 'Uma ocorrência foi registrada em um frete.',
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `ocorrencia_criada:${ocorrenciaId}`,
  }, { permissao: 'freight.view', excluir_usuario_id: actorId, unidade_operacional_id: frete.unidade_operacional_id || null });
}

// Admin resolve → avisa quem abriu a ocorrência (se não for o próprio autor da ação).
async function notificarOcorrenciaResolvida(frete, ocorrencia, { actorId = null } = {}) {
  const destino = ocorrencia?.criado_por;
  if (!frete || !destino || destino === actorId) return null;
  return criarParaUsuario(destino, {
    empresa_id: frete.empresa_id,
    tipo: 'ocorrencia_resolvida',
    titulo: 'Ocorrência resolvida',
    mensagem: 'Uma ocorrência do seu frete foi resolvida.',
    entidade_id: frete.id,
    entidade_tipo: 'frete',
    dedupe_key: `ocorrencia_resolvida:${ocorrencia.id}`,
  });
}

// ── Eventos operacionais (Frota, Central de Pendências) ────────────────────
// Toda inserção/mudança de operador notifica os responsáveis sem spam:
// internos ativos com a permissão do evento (menos quem executou a ação) e, quando
// houver, o motorista diretamente afetado. Anti-spam: dedupe_key por evento
// (entidade + ação + versão), autor nunca notificado da própria ação e
// push apenas no insert novo (criarNotificacao). A notificação carrega
// metadata com link de resolução e referência à trilha de auditoria (§12),
// para conferência no relatório de auditoria de operadores.
async function notificarEventoOperacional({
  empresa_id,
  actor_id = null,
  motorista_id = null,
  tipo,
  titulo,
  mensagem,
  entidade_tipo = null,
  entidade_id = null,
  event_key,
  link = '/frota',
  unidade_operacional_id = null,
}) {
  if (!empresa_id || !tipo || !event_key) return [];
  const dados = {
    tipo,
    titulo,
    mensagem,
    entidade_tipo,
    entidade_id,
    dedupe_key: `operacional:${event_key}`,
    metadata: { link, modulo: 'frota', auditoria: 'operator_audit_events' },
  };
  const tarefas = [
    criarParaEmpresa(empresa_id, dados, { permissao: permissaoDoEvento(tipo), excluir_usuario_id: actor_id, unidade_operacional_id: unidade_operacional_id || null }),
  ];
  if (motorista_id && motorista_id !== actor_id) {
    tarefas.push(
      criarParaUsuario(motorista_id, { ...dados, empresa_id }).then((n) => (n ? [n] : []))
    );
  }
  const resultados = await Promise.all(tarefas);
  return resultados.flat();
}

module.exports = {
  criarNotificacao,
  criarParaUsuario,
  criarParaEmpresa,
  notificarFreteCriado,
  notificarViagemFinalizada,
  notificarLancamentoCriado,
  notificarLancamentoParaMotorista,
  notificarLancamentoResolvido,
  notificarAprovacaoSolicitada,
  notificarAprovacaoDecidida,
  notificarEpodEvidenciaEnviada,
  notificarEpodEvidenciaAprovada,
  notificarEpodEvidenciaRejeitada,
  notificarOcorrenciaCriada,
  notificarOcorrenciaResolvida,
  notificarEventoOperacional,
  PERMISSAO_POR_TIPO_NOTIFICACAO,
  permissaoDoEvento,
  categoriaNotificacao,
  filtrarPorUnidade,
};
