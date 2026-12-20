const statusTexto = (valor) => String(valor || '').trim().toLowerCase();

const STATUS_ATIVOS = new Set(['ativo', 'pendente', 'em_viagem', 'em_andamento']);
const STATUS_RASTREAMENTO_ATIVO = new Set(['ativo', 'em_viagem', 'em_andamento']);
const STATUS_FINAIS = new Set(['finalizado']);
const STATUS_CANCELADOS = new Set(['cancelado']);
const STATUS_OCORRENCIA_ABERTA = new Set(['aberta', 'em_analise']);
const STATUS_EPOD_OK = new Set(['validado']);
const STATUS_EPOD_ATENCAO = new Set(['registrado', 'parcial', 'rejeitado']);
const LOCALIZACAO_INTERVALO_CAPTURA_MS = 5 * 60 * 1000;
const LOCALIZACAO_HEARTBEAT_MS = 15 * 60 * 1000;
const LOCALIZACAO_TOLERANCIA_MS = 2 * LOCALIZACAO_INTERVALO_CAPTURA_MS;
const LOCALIZACAO_DESATUALIZADA_MS = LOCALIZACAO_HEARTBEAT_MS + LOCALIZACAO_TOLERANCIA_MS;

const contarPorFrete = (linhas) => {
  const mapa = new Map();
  for (const linha of linhas || []) {
    const freteId = linha?.frete_id;
    if (!freteId) continue;
    if (!mapa.has(freteId)) mapa.set(freteId, []);
    mapa.get(freteId).push(linha);
  }
  return mapa;
};

const numero = (valor) => {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
};

const dataValida = (valor) => {
  const d = new Date(valor || '');
  return Number.isNaN(d.getTime()) ? null : d;
};

const nomeMotorista = (frete) => {
  const mot = frete?.motoristas;
  if (Array.isArray(mot)) return mot[0]?.usuarios?.nome || null;
  return mot?.usuarios?.nome || null;
};

const dadosIncompletos = (frete) => {
  const faltantes = [];
  if (!frete?.motorista_id) faltantes.push('motorista');
  if (!String(frete?.origem || '').trim()) faltantes.push('origem');
  if (!String(frete?.destino || '').trim()) faltantes.push('destino');
  if (numero(frete?.valor_frete) === null || numero(frete?.valor_frete) <= 0) faltantes.push('valor do frete');
  return faltantes;
};

const resumirEpod = (epod, evidencias) => {
  if (!epod) {
    return {
      status: 'sem_epod',
      rotulo: 'Sem comprovante de entrega',
      pendente_real: false,
      sem_comprovacao: false,
      evidencias_total: 0,
      evidencias_pendentes: 0,
      evidencias_aprovadas: 0,
      evidencias_rejeitadas: 0,
    };
  }

  const lista = evidencias || [];
  const status = statusTexto(epod.status) || 'registrado';
  const evidenciasPendentes = lista.filter((e) => statusTexto(e.status) === 'pendente').length;
  return {
    status,
    rotulo: epod.status || 'registrado',
    pendente_real: STATUS_EPOD_ATENCAO.has(status) && !STATUS_EPOD_OK.has(status),
    sem_comprovacao: false,
    evidencias_total: lista.length,
    evidencias_pendentes: evidenciasPendentes,
    evidencias_aprovadas: lista.filter((e) => statusTexto(e.status) === 'aprovada').length,
    evidencias_rejeitadas: lista.filter((e) => statusTexto(e.status) === 'rejeitada').length,
    comprovado_em: epod.comprovado_em || null,
    validado_em: epod.validado_em || null,
  };
};

// attention_code: categoria estruturada (§40) para filtros e IA, além do texto.
const decidirSituacao = ({ frete, ocorrenciasAbertas, epodResumo, faltantes }) => {
  const status = statusTexto(frete.status);
  const ocorrenciaAtraso = ocorrenciasAbertas.find((o) => statusTexto(o.tipo) === 'atraso');
  const ocorrenciaCritica = ocorrenciasAbertas.find((o) => ['avaria', 'recusa', 'extravio', 'divergencia'].includes(statusTexto(o.tipo)));

  if (STATUS_CANCELADOS.has(status)) {
    return {
      nivel: 'informativo',
      codigo: 'CANCELADO',
      situacao: 'Cancelado',
      motivo: 'Viagem cancelada: exibida somente para consulta.',
    };
  }

  if (ocorrenciaAtraso) {
    return {
      nivel: 'critico',
      codigo: 'OCORRENCIA_ATRASO',
      situacao: 'Atraso registrado',
      motivo: 'Há ocorrência de atraso aberta ou em análise.',
    };
  }

  if (ocorrenciaCritica) {
    return {
      nivel: 'critico',
      codigo: 'OCORRENCIA_CRITICA',
      situacao: 'Ocorrência crítica',
      motivo: `Há ocorrência de ${ocorrenciaCritica.tipo} aberta ou em análise.`,
    };
  }

  if (ocorrenciasAbertas.length > 0) {
    return {
      nivel: 'atencao',
      codigo: 'OCORRENCIA_ABERTA',
      situacao: 'Ocorrência aberta',
      motivo: 'Há ocorrência aberta ou em análise.',
    };
  }

  if (STATUS_FINAIS.has(status) && epodResumo.status === 'sem_epod') {
    return {
      nivel: 'informativo',
      codigo: 'SEM_COMPROVANTE',
      situacao: 'Sem comprovante',
      motivo: 'Viagem finalizada sem comprovante de entrega registrado.',
    };
  }

  if (STATUS_FINAIS.has(status) && STATUS_EPOD_ATENCAO.has(epodResumo.status)) {
    return {
      nivel: epodResumo.status === 'rejeitado' ? 'critico' : 'atencao',
      codigo: epodResumo.status === 'rejeitado' ? 'COMPROVANTE_RECUSADO' : 'COMPROVACAO_PENDENTE',
      situacao: epodResumo.status === 'rejeitado' ? 'Comprovante recusado' : 'Comprovação pendente',
      motivo: epodResumo.status === 'rejeitado'
        ? 'Comprovante de entrega recusado.'
        : 'Comprovante de entrega aguardando análise.',
    };
  }

  if (STATUS_ATIVOS.has(status) && faltantes.length > 0) {
    return {
      nivel: 'atencao',
      codigo: 'DADOS_INCOMPLETOS',
      situacao: 'Informações incompletas',
      motivo: `Campos pendentes: ${faltantes.join(', ')}.`,
    };
  }

  if (STATUS_FINAIS.has(status) && STATUS_EPOD_OK.has(epodResumo.status)) {
    return {
      nivel: 'ok',
      codigo: 'CONCLUIDO',
      situacao: 'Concluído',
      motivo: 'Viagem finalizada com comprovante de entrega aprovado.',
    };
  }

  if (STATUS_ATIVOS.has(status)) {
    return {
      nivel: 'ok',
      codigo: status === 'pendente' ? 'PENDENTE' : 'EM_ANDAMENTO',
      situacao: status === 'pendente' ? 'Pendente' : 'Em andamento',
      motivo: status === 'pendente' ? 'Viagem aguardando ativação operacional.' : 'Viagem em andamento, sem alertas.',
    };
  }

  return {
    nivel: 'informativo',
    codigo: 'INFORMATIVO',
    situacao: frete.status || 'Status nao informado',
    motivo: 'Viagem sem alertas operacionais.',
  };
};

const ordenarItens = (a, b) => {
  const peso = { critico: 0, atencao: 1, ok: 2, informativo: 3 };
  const pa = peso[a.nivel] ?? 9;
  const pb = peso[b.nivel] ?? 9;
  if (pa !== pb) return pa - pb;
  const idadeA = Math.max(0, ...((a.alertas || []).map((al) => al.idade_min || 0)));
  const idadeB = Math.max(0, ...((b.alertas || []).map((al) => al.idade_min || 0)));
  if (idadeB !== idadeA) return idadeB - idadeA;
  return String(b.data || '').localeCompare(String(a.data || ''));
};

const rotulosLocalizacao = {
  atualizada: 'Localizacao atualizada',
  aguardando_atualizacao: 'Aguardando atualizacao',
  desatualizada: 'Localizacao desatualizada',
  aguardando_primeira: 'Aguardando primeira localizacao',
  interrompida: 'Localizacao interrompida',
  gps_desativado: 'GPS desativado',
  permissao_nao_concedida: 'Permissao nao concedida',
  sem_conexao: 'Sem conexao',
  rastreamento_encerrado: 'Rastreamento encerrado',
};

const montarLocalizacao = ({ frete, loc, estado, agora = new Date(Date.now()) }) => {
  const agoraMs = (agora instanceof Date ? agora : new Date(agora)).getTime();
  const status = statusTexto(frete.status);
  const rastreamentoAtivo = STATUS_RASTREAMENTO_ATIVO.has(status);
  const capturedAt = loc?.captured_at || null;
  const receivedAt = loc?.received_at || null;
  const estadoValor = statusTexto(estado?.estado);
  const estadoAtualizadoEm = dataValida(estado?.atualizado_em);
  const recebidaEm = dataValida(receivedAt || capturedAt);
  const estadoFoiSuperado = estadoAtualizadoEm && recebidaEm && recebidaEm > estadoAtualizadoEm;

  let chave = estadoValor || null;
  if (!rastreamentoAtivo) {
    chave = STATUS_FINAIS.has(status) || STATUS_CANCELADOS.has(status) ? 'rastreamento_encerrado' : null;
  } else if (estadoFoiSuperado || chave === 'atualizada') {
    chave = capturedAt ? 'atualizada' : 'aguardando_primeira';
  } else if (!chave && capturedAt) {
    chave = 'atualizada';
  } else if (!chave) {
    chave = 'aguardando_primeira';
  }

  if (rastreamentoAtivo && capturedAt && chave === 'atualizada') {
    const base = recebidaEm || dataValida(capturedAt);
    if (base && agoraMs - base.getTime() > LOCALIZACAO_DESATUALIZADA_MS) {
      chave = 'desatualizada';
    } else if (base && agoraMs - base.getTime() > LOCALIZACAO_HEARTBEAT_MS) {
      chave = 'aguardando_atualizacao';
    }
  }

  const atencao = rastreamentoAtivo && [
    'desatualizada',
    'interrompida',
    'gps_desativado',
    'permissao_nao_concedida',
    'sem_conexao',
  ].includes(chave);

  const capturadaEm = dataValida(capturedAt);
  const relogioFuturo = Boolean(capturadaEm && capturadaEm.getTime() > agoraMs + 5 * 60 * 1000);
  const idadeMin = capturadaEm ? Math.max(0, Math.round((agoraMs - capturadaEm.getTime()) / 60000)) : null;
  const precisaoM = numero(loc?.accuracy_m);
  const confianca = relogioFuturo ? 'sem_confianca'
    : !capturadaEm ? 'sem_sinal'
    : precisaoM != null && precisaoM > 100 ? 'baixa'
    : idadeMin != null && idadeMin > 25 ? 'baixa'
    : 'boa';
  return {
    confianca,
    relogio_futuro: relogioFuturo,
    idade_min: idadeMin,
    idade_seg: capturadaEm ? Math.max(0, Math.round((agoraMs - capturadaEm.getTime()) / 1000)) : null,
    bateria_pct: numero(loc?.bateria_pct),
    carregando: typeof loc?.carregando === 'boolean' ? loc.carregando : null,
    velocidade_kmh: numero(loc?.velocidade_kmh),
    latitude: numero(loc?.latitude),
    longitude: numero(loc?.longitude),
    ultima_enviada_em: capturedAt,
    recebida_em: receivedAt,
    captured_at: capturedAt,
    received_at: receivedAt,
    accuracy_m: numero(loc?.accuracy_m),
    ativa: rastreamentoAtivo && Boolean(capturedAt) && chave === 'atualizada',
    estado: chave,
    rotulo: chave ? rotulosLocalizacao[chave] || chave : null,
    detalhe: estado?.detalhe || null,
    atualizado_em: estado?.atualizado_em || null,
    nivel_alerta: atencao ? 'atencao' : 'informativo',
  };
};


// ── Lote 6 / Torre lote 1 (precisão): TODOS os alertas ativos por entidade,
// com severidade S1–S4 e idade — um nível só mascarava simultaneidade
// (atraso + comprovante recusado + GPS morto mostravam 1 problema).
const SEVERIDADE_PESO = { S1: 0, S2: 1, S3: 2, S4: 3 };
const NIVEL_POR_SEVERIDADE = { S1: 'critico', S2: 'atencao', S3: 'atencao', S4: 'informativo' };
const STATUS_CONHECIDOS = new Set([...STATUS_ATIVOS, ...STATUS_FINAIS, ...STATUS_CANCELADOS]);

function idadeMinutos(desde, agora) {
  const d = dataValida(desde);
  if (!d) return null;
  return Math.max(0, Math.round((agora.getTime() - d.getTime()) / 60000));
}

function construirAlertas({ frete, ocorrenciasAbertas, epodResumo, faltantes, localizacao, agora }) {
  const status = statusTexto(frete.status);
  const alertas = [];
  const add = (regra, severidade, titulo, motivo, desde) => {
    alertas.push({
      regra, severidade, nivel: NIVEL_POR_SEVERIDADE[severidade], titulo, motivo,
      desde: desde || null, idade_min: idadeMinutos(desde, agora),
      chave: `${regra}:frete:${frete.id}`,
    });
  };
  if (STATUS_CANCELADOS.has(status)) return alertas;
  if (!STATUS_CONHECIDOS.has(status)) {
    add('status_desconhecido', 'S3', 'Status desconhecido',
      `Status "${frete.status || 'não informado'}" não é reconhecido — qualidade de dado a corrigir, não informativo.`, frete.data);
  }
  for (const ocorrencia of ocorrenciasAbertas) {
    const tipo = statusTexto(ocorrencia.tipo);
    const desde = ocorrencia.ocorrido_em || ocorrencia.created_at || frete.data;
    const idade = idadeMinutos(desde, agora);
    if (tipo === 'atraso') {
      add('ocorrencia_atraso', idade != null && idade >= 120 ? 'S1' : 'S2', 'Atraso registrado',
        'Há ocorrência de atraso aberta ou em análise.', desde);
    } else if (['avaria', 'recusa', 'extravio', 'divergencia'].includes(tipo)) {
      add('ocorrencia_critica', 'S1', 'Ocorrência crítica',
        `Há ocorrência de ${ocorrencia.tipo} aberta ou em análise.`, desde);
    } else {
      add('ocorrencia_aberta', idade != null && idade >= 24 * 60 ? 'S2' : 'S3', 'Ocorrência aberta',
        'Há ocorrência aberta ou em análise.', desde);
    }
  }
  if (STATUS_FINAIS.has(status) && epodResumo.status === 'sem_epod') {
    const idade = idadeMinutos(frete.data, agora);
    add('sem_comprovante', idade != null && idade >= 7 * 24 * 60 ? 'S2' : 'S3', 'Sem comprovante',
      'Viagem finalizada sem comprovante de entrega registrado.', frete.data);
  }
  if (STATUS_FINAIS.has(status) && STATUS_EPOD_ATENCAO.has(epodResumo.status)) {
    const desde = epodResumo.comprovado_em || frete.data;
    const idade = idadeMinutos(desde, agora);
    if (epodResumo.status === 'rejeitado') {
      add('comprovante_recusado', 'S2', 'Comprovante recusado', 'Comprovante de entrega recusado.', desde);
    } else {
      add('comprovacao_pendente', idade != null && idade >= 48 * 60 ? 'S2' : 'S3', 'Comprovação pendente',
        'Comprovante de entrega aguardando análise.', desde);
    }
  }
  if (STATUS_ATIVOS.has(status) && faltantes.length > 0) {
    add('dados_incompletos', 'S3', 'Informações incompletas', `Campos pendentes: ${faltantes.join(', ')}.`, frete.data);
  }
  if (localizacao && localizacao.nivel_alerta === 'atencao') {
    const idade = localizacao.idade_min;
    add('localizacao_atencao', idade != null && idade >= 120 ? 'S1' : 'S2',
      localizacao.rotulo || 'Localização precisa de atenção',
      localizacao.detalhe || 'O compartilhamento de localização precisa de atenção.',
      localizacao.ultima_enviada_em);
  }
  if (localizacao && localizacao.relogio_futuro) {
    add('localizacao_sem_confianca', 'S3', 'Localização sem confiança',
      'O relógio do aparelho está no futuro; a posição não é tratada como atualizada.',
      localizacao.ultima_enviada_em);
  }
  alertas.sort((a, b) => (SEVERIDADE_PESO[a.severidade] - SEVERIDADE_PESO[b.severidade])
    || ((b.idade_min || 0) - (a.idade_min || 0)));
  return alertas;
}

function montarTorreControle({ fretes, ocorrencias, epods, evidencias, localizacoes, localizacaoEstados, financialVisibility = true, agora = new Date(Date.now()) }) {
  const ocorrPorFrete = contarPorFrete(ocorrencias);
  const epodPorFrete = new Map((epods || []).map((e) => [e.frete_id, e]));
  const evidPorFrete = contarPorFrete(evidencias);
  const locPorFrete = new Map((localizacoes || []).map((l) => [l.frete_id, l]));
  const estadoLocPorFrete = new Map((localizacaoEstados || []).map((l) => [l.frete_id, l]));

  const itens = (fretes || []).map((frete) => {
    const todasOcorrencias = ocorrPorFrete.get(frete.id) || [];
    const ocorrenciasAbertas = todasOcorrencias.filter((o) => STATUS_OCORRENCIA_ABERTA.has(statusTexto(o.status)));
    const faltantes = dadosIncompletos(frete);
    const epod = resumirEpod(epodPorFrete.get(frete.id), evidPorFrete.get(frete.id) || []);
    const status = statusTexto(frete.status);
    epod.sem_comprovacao = STATUS_FINAIS.has(status) && epod.status === 'sem_epod' && !STATUS_CANCELADOS.has(status);
    const decisao = decidirSituacao({ frete, ocorrenciasAbertas, epodResumo: epod, faltantes });
    const localizacao = montarLocalizacao({
      frete,
      loc: locPorFrete.get(frete.id),
      estado: estadoLocPorFrete.get(frete.id),
      agora,
    });
    const alertas = construirAlertas({
      frete, ocorrenciasAbertas, epodResumo: epod,
      faltantes: financialVisibility ? faltantes : faltantes.filter((f) => f !== 'valor do frete'),
      localizacao, agora,
    });
    const pior = alertas[0] || null;
    const decisaoComLocalizacao = pior
      ? {
          nivel: (pior.severidade === 'S1' || ['comprovante_recusado', 'ocorrencia_atraso'].includes(pior.regra)) ? 'critico' : 'atencao',
          codigo: pior.regra.toUpperCase(),
          situacao: pior.titulo,
          motivo: pior.motivo,
        }
      : decisao;

    // Privacidade financeira (§26/§27): valor do frete só quando autorizado. Sem
    // permissão, o campo é OMITIDO (não retornado 0/mascarado no cliente) e o campo
    // "valor do frete" também sai da lista de pendências (não sinaliza financeiro).
    const faltantesExpostos = financialVisibility ? faltantes : faltantes.filter((f) => f !== 'valor do frete');

    return {
      frete_id: frete.id,
      empresa_id: frete.empresa_id,
      motorista_id: frete.motorista_id || null,
      motorista_nome: nomeMotorista(frete),
      data: frete.data || null,
      origem: frete.origem || null,
      destino: frete.destino || null,
      placa: frete.placa || null,
      status: frete.status || null,
      // Peso sob a MESMA visibilidade do valor (Frente F): peso + valor
      // unitário deriva o bruto, então sem permissão o campo é omitido.
      ...(financialVisibility ? { valor_frete: numero(frete.valor_frete), toneladas: frete.toneladas == null ? null : numero(frete.toneladas) } : {}),
      financial_visibility: financialVisibility === true,
      nivel: decisaoComLocalizacao.nivel,
      severidade_maxima: pior ? pior.severidade : (decisaoComLocalizacao.nivel === 'ok' ? null : 'S4'),
      alertas,
      attention_code: decisaoComLocalizacao.codigo || 'INFORMATIVO',
      situacao: decisaoComLocalizacao.situacao,
      motivo: decisaoComLocalizacao.motivo,
      dados_incompletos: faltantesExpostos,
      ocorrencias: {
        total: todasOcorrencias.length,
        abertas: ocorrenciasAbertas.length,
        atraso_aberto: ocorrenciasAbertas.some((o) => statusTexto(o.tipo) === 'atraso'),
        tipos_abertos: ocorrenciasAbertas.map((o) => o.tipo).filter(Boolean),
      },
      epod,
      localizacao,
    };
  }).sort(ordenarItens);

  const resumo = resumirItensTorre(itens);

  return { resumo, itens };
}

function resumirItensTorre(itens = []) {
  return {
    fretes_total: itens.length,
    criticos: itens.filter((i) => i.nivel === 'critico').length,
    atencao: itens.filter((i) => i.nivel === 'atencao').length,
    ok: itens.filter((i) => i.nivel === 'ok').length,
    informativos: itens.filter((i) => i.nivel === 'informativo').length,
    em_andamento: itens.filter((i) => STATUS_ATIVOS.has(statusTexto(i.status))).length,
    finalizados: itens.filter((i) => STATUS_FINAIS.has(statusTexto(i.status))).length,
    cancelados: itens.filter((i) => STATUS_CANCELADOS.has(statusTexto(i.status))).length,
    ocorrencias_abertas: itens.reduce((acc, i) => acc + i.ocorrencias.abertas, 0),
    epods_pendentes: itens.filter((i) => !STATUS_CANCELADOS.has(statusTexto(i.status)) && i.epod.pendente_real).length,
    sem_comprovacao: itens.filter((i) => i.epod.sem_comprovacao).length,
    dados_incompletos: itens.filter((i) => i.dados_incompletos.length > 0).length,
    alertas_total: itens.reduce((acc, i) => acc + ((i.alertas || []).length), 0),
    por_severidade: {
      S1: itens.reduce((acc, i) => acc + (i.alertas || []).filter((a) => a.severidade === 'S1').length, 0),
      S2: itens.reduce((acc, i) => acc + (i.alertas || []).filter((a) => a.severidade === 'S2').length, 0),
      S3: itens.reduce((acc, i) => acc + (i.alertas || []).filter((a) => a.severidade === 'S3').length, 0),
      S4: itens.reduce((acc, i) => acc + (i.alertas || []).filter((a) => a.severidade === 'S4').length, 0),
    },
  };
}

module.exports = {
  montarTorreControle,
  construirAlertas,
  SEVERIDADE_PESO,
  montarLocalizacao,
  resumirItensTorre,
  statusTexto,
  LOCALIZACAO_INTERVALO_CAPTURA_MS,
  LOCALIZACAO_HEARTBEAT_MS,
  LOCALIZACAO_TOLERANCIA_MS,
  LOCALIZACAO_DESATUALIZADA_MS,
};
