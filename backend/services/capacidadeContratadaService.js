'use strict';

// Lote 5 (2026-12-14) — capacidade contratada como limite REAL de uso.
// O que conta: MOTORISTAS utilizáveis (usuarios.tipo='motorista', ativo,
// status_cadastro pendente/aprovado — planoLimiteService). Caminhões/veículos
// NÃO contam: nenhum gate de frota usa esta quantidade e o rótulo da tela diz
// só "motoristas" (antes "motoristas/caminhões" prometia o que não contava).
// Cobrança segue por capacidade CONTRATADA (base + extras), nunca por uso real.
// Funções puras: a rota carrega empresa/plano/uso e passa os dados prontos.

const { categoriaCompativelComTipo } = require('../utils/planoCategoria');

const TETO_NEGOCIACAO_PADRAO = 40;
const TIPOS_CONTA = Object.freeze(['autonomo', 'transportadora']);

// Teto de negociação do PLANO (limite_negociacao da migration 038); NULL = 40.
function tetoNegociacao(plano) {
  const doPlano = plano && plano.limite_negociacao;
  if (typeof doPlano === 'number' && Number.isInteger(doPlano) && doPlano >= 1) return doPlano;
  if (typeof doPlano === 'string' && /^\d+$/.test(doPlano.trim())) return Number(doPlano);
  return TETO_NEGOCIACAO_PADRAO;
}

function inteiroPositivo(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null;
}

// Limite efetivo do gate: quantidade contratada manda; sem ela (legado sem
// backfill da 044) cai para a capacidade inclusa e, por último, para o
// limite_motoristas — sempre DECLARANDO a fonte, nunca em silêncio.
// Plano sob negociação sem quantidade contratada: sem teto de tabela (o
// contrato negociado define; gate não inventa limite).
function resolverLimiteEfetivo({ empresa, plano } = {}) {
  const contratada = inteiroPositivo(empresa && empresa.quantidade_contratada);
  if (contratada) return { limite: contratada, fonte: 'quantidade_contratada', ilimitado: false };
  if (plano && plano.requer_negociacao === true) {
    return { limite: null, fonte: 'negociacao_sem_quantidade', ilimitado: true };
  }
  const inclusa = inteiroPositivo(plano && plano.capacidade_inclusa);
  if (inclusa) return { limite: inclusa, fonte: 'capacidade_inclusa', ilimitado: false };
  const legado = plano && plano.limite_motoristas;
  if (legado === null || legado === undefined) {
    return { limite: null, fonte: 'sem_limite', ilimitado: true };
  }
  const n = inteiroPositivo(legado);
  if (n) return { limite: n, fonte: 'limite_motoristas', ilimitado: false };
  return { limite: null, fonte: 'sem_limite', ilimitado: true };
}

// Uso real × contratado para a tela e para as decisões abaixo.
function resumirUso({ quantidadeContratada, usoReal } = {}) {
  const contratada = inteiroPositivo(quantidadeContratada);
  const uso = Number.isInteger(usoReal) && usoReal >= 0 ? usoReal : null;
  if (contratada === null || uso === null) {
    return { quantidade_contratada: contratada, uso_real: uso, vagas_disponiveis: null, acima_do_contratado: false, excedente: 0 };
  }
  return {
    quantidade_contratada: contratada,
    uso_real: uso,
    vagas_disponiveis: Math.max(0, contratada - uso),
    acima_do_contratado: uso > contratada,
    excedente: Math.max(0, uso - contratada),
  };
}

// Decisão de contratar uma quantidade nova.
//  - acima do teto de negociação do plano → não aplica (sob proposta);
//  - plano sem preço de extra e quantidade > capacidade inclusa → não acomoda
//    (nunca cai em silêncio para o preço base);
//  - abaixo do uso real → só com confirmação explícita + motivo: os motoristas
//    existentes NÃO são removidos/bloqueados, mas nenhum novo entra até o uso
//    caber no contratado (gate). Sem confirmação, 422 orientando.
function avaliarContratacao({ quantidade, usoReal, plano, confirmarAbaixoDoUso = false, motivo = null } = {}) {
  const q = inteiroPositivo(quantidade);
  if (!q) return { ok: false, status: 422, codigo: 'quantidade_invalida', message: 'quantidade_contratada deve ser um inteiro >= 1.' };
  const teto = tetoNegociacao(plano);
  if (q > teto) {
    return {
      ok: false, status: 422, codigo: 'requer_negociacao', requer_negociacao: true, teto_negociacao: teto,
      message: `Acima de ${teto} motoristas contratados a contratação é sob negociação. Fale com o comercial.`,
    };
  }
  const inclusa = inteiroPositivo(plano && plano.capacidade_inclusa) || inteiroPositivo(plano && plano.limite_motoristas);
  const temExtra = plano && plano.preco_motorista_extra != null && Number(plano.preco_motorista_extra) > 0;
  if (inclusa && q > inclusa && !temExtra) {
    return {
      ok: false, status: 422, codigo: 'plano_nao_acomoda', capacidade_inclusa: inclusa,
      message: 'Este plano não acomoda essa quantidade de motoristas (sem preço de motorista extra). Selecione um plano de empresa adequado — o valor não cai para o preço base em silêncio.',
    };
  }
  const uso = resumirUso({ quantidadeContratada: q, usoReal });
  if (uso.acima_do_contratado) {
    const motivoLimpo = typeof motivo === 'string' ? motivo.trim() : '';
    if (confirmarAbaixoDoUso !== true || !motivoLimpo) {
      return {
        ok: false, status: 422, codigo: 'abaixo_do_uso', ...uso,
        message: `A empresa já usa ${uso.uso_real} motorista(s) e a quantidade pedida é ${q}. Contratar abaixo do uso exige confirmação explícita e motivo; nenhum motorista existente é removido, mas novos só entram quando o uso couber no contratado.`,
      };
    }
    return { ok: true, quantidade: q, teto_negociacao: teto, abaixo_do_uso: true, ...uso };
  }
  return { ok: true, quantidade: q, teto_negociacao: teto, abaixo_do_uso: false, ...uso };
}

// Troca de plano revalida a capacidade: o plano novo precisa acomodar a
// quantidade já contratada (e o uso real não pode ficar acima dela sem a
// mesma confirmação do contratar-abaixo-do-uso). Sem quantidade contratada,
// a capacidade inclusa do plano novo vira o limite — declarado, não silencioso.
function revalidarTrocaPlano({ empresa, planoNovo, usoReal, confirmarAbaixoDoUso = false, motivo = null } = {}) {
  if (!planoNovo) return { ok: true, sem_plano: true };
  const contratada = inteiroPositivo(empresa && empresa.quantidade_contratada);
  if (!contratada) {
    const inclusa = inteiroPositivo(planoNovo.capacidade_inclusa) || inteiroPositivo(planoNovo.limite_motoristas);
    return { ok: true, quantidade_contratada: null, limite_resultante: inclusa, fonte: inclusa ? 'capacidade_inclusa' : 'sem_limite' };
  }
  const decisao = avaliarContratacao({
    quantidade: contratada, usoReal, plano: planoNovo, confirmarAbaixoDoUso, motivo,
  });
  if (!decisao.ok) {
    return {
      ...decisao,
      codigo: decisao.codigo === 'abaixo_do_uso' ? 'troca_plano_abaixo_do_uso' : decisao.codigo,
      message: `Troca de plano bloqueada: ${decisao.message}`,
    };
  }
  return { ok: true, quantidade_contratada: contratada, limite_resultante: contratada, fonte: 'quantidade_contratada', abaixo_do_uso: decisao.abaixo_do_uso === true };
}

// ── Conversão guiada de tipo de conta (só super-admin, na rota) ─────────────
// Pré-checagens puras: destino válido e diferente, plano compatível com o
// destino (ou plano novo informado compatível), quantidade contratada
// compatível com o destino (autônomo = 1 motorista), conta não arquivada,
// confirmação digitada = nome da empresa, motivo obrigatório, vigência
// válida (hoje ou futura; passada não). NENHUMA cobrança real é disparada:
// a conversão só muda tipo/plano/quantidade e marca sync pendente na rota.
function avaliarConversaoTipo({
  empresa, tipoDestino, planoDestino = null, quantidadeDestino = null,
  usoReal = null, motivo = null, confirmacao = null, vigencia = null, hoje = new Date(),
} = {}) {
  const bloqueios = [];
  const avisos = [];
  const atual = empresa && empresa.tipo === 'autonomo' ? 'autonomo' : 'transportadora';
  if (!TIPOS_CONTA.includes(tipoDestino)) bloqueios.push('Tipo de destino inválido. Use "autonomo" ou "transportadora".');
  else if (tipoDestino === atual) bloqueios.push('A conta já é deste tipo; nada a converter.');
  if (empresa && empresa.arquivada_em) bloqueios.push('Conta arquivada não pode ser convertida; restaure antes.');
  const motivoLimpo = typeof motivo === 'string' ? motivo.trim() : '';
  if (motivoLimpo.length < 5) bloqueios.push('Informe o motivo da conversão (mínimo 5 caracteres).');
  const nome = String((empresa && empresa.nome) || '').trim();
  if (!confirmacao || String(confirmacao).trim().toLowerCase() !== nome.toLowerCase()) {
    bloqueios.push('Confirmação digitada não confere com o nome da empresa.');
  }
  let vigenciaData = null;
  if (vigencia) {
    const bruto = String(vigencia).trim();
    vigenciaData = /^\d{4}-\d{2}-\d{2}$/.test(bruto) ? new Date(`${bruto}T12:00:00`) : new Date(bruto);
    if (Number.isNaN(vigenciaData.getTime())) bloqueios.push('Data de vigência inválida.');
    else {
      const inicioHoje = new Date(hoje); inicioHoje.setHours(0, 0, 0, 0);
      if (vigenciaData < inicioHoje) bloqueios.push('A vigência não pode ser retroativa.');
    }
  }
  if (planoDestino && TIPOS_CONTA.includes(tipoDestino)
      && !categoriaCompativelComTipo(tipoDestino, planoDestino.categoria)) {
    bloqueios.push('O plano de destino não é compatível com o novo tipo de conta.');
  }
  if (!planoDestino && empresa && empresa.plano_id) {
    avisos.push('Sem plano de destino informado: a conta fica sem plano na conversão (nenhuma cobrança é gerada) até o super-admin vincular um plano compatível.');
  }
  let quantidade = inteiroPositivo(quantidadeDestino);
  if (tipoDestino === 'autonomo') {
    if (quantidade && quantidade !== 1) bloqueios.push('Conta autônoma contrata exatamente 1 motorista.');
    quantidade = 1;
    if (Number.isInteger(usoReal) && usoReal > 1) {
      bloqueios.push(`A conta usa ${usoReal} motoristas; para virar autônoma é preciso reduzir o uso para 1 antes (nenhum motorista é removido automaticamente).`);
    }
  } else if (tipoDestino === 'transportadora' && !quantidade) {
    quantidade = inteiroPositivo(empresa && empresa.quantidade_contratada) || 1;
    avisos.push(`Quantidade contratada mantida em ${quantidade} motorista(s); ajuste na capacidade contratada se precisar.`);
  }
  if (planoDestino && quantidade) {
    const decisao = avaliarContratacao({ quantidade, usoReal, plano: planoDestino, confirmarAbaixoDoUso: false });
    if (!decisao.ok && decisao.codigo !== 'abaixo_do_uso') bloqueios.push(decisao.message);
    if (!decisao.ok && decisao.codigo === 'abaixo_do_uso') bloqueios.push(decisao.message);
  }
  const imediata = !vigenciaData || vigenciaData <= new Date(hoje.getTime() + 24 * 60 * 60 * 1000 - 1);
  return {
    ok: bloqueios.length === 0,
    bloqueios,
    avisos,
    tipo_atual: atual,
    tipo_destino: tipoDestino || null,
    quantidade_destino: quantidade,
    vigencia: vigenciaData ? vigenciaData.toISOString() : null,
    imediata: bloqueios.length === 0 && imediata,
    cobranca_real: false,
  };
}

module.exports = {
  TETO_NEGOCIACAO_PADRAO,
  TIPOS_CONTA,
  tetoNegociacao,
  resolverLimiteEfetivo,
  resumirUso,
  avaliarContratacao,
  revalidarTrocaPlano,
  avaliarConversaoTipo,
};
