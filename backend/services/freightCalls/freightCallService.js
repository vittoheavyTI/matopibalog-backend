'use strict';

// freightCallService — chamada de frete estilo Uber para o frete AVULSO.
//
// Fluxo (pedido do Jordão): lançado o frete e calculado o peso total, o sistema
// define quantos caminhões são necessários pela capacidade das carretas
// vinculadas aos motoristas aprovados e ativos (todos já nascem ativados para
// a chamada, sem seletor "Disponível para fretes" no app) e chama os
// motoristas; vários aceitam até preencher as vagas,
// os demais perdem a oferta. O Dispatch V1 (campaign/dispatchService) continua
// sendo só de campanha (uma viagem planejada, um vencedor) — aqui são N vagas
// para um frete avulso, sem campanha/plano/viagem planejada.
//
// Fracionamento + multi-coleta + equipamento (planejamento do Jordão):
// demanda maior que um veículo gera vagas; coletas em fazendas/locais
// diferentes (pontos_coleta [{nome, endereco, peso_kg}], peso total = soma)
// são distribuídas entre os veículos que aceitam — cada fração
// ({ponto_nome, endereco, peso_kg, sequencia}) fica gravada na oferta,
// rastreável e consolidando na chamada-mãe (peso_atribuido_kg/
// peso_restante_kg na listagem). A atribuição atômica é da RPC de aceite;
// aqui a MESMA regra (alocarFracoes/distribuirFracoes, puras) gera a
// distribuição sugerida do preview. Equipamento/carreta pedido filtra os
// candidatos: exigido = só compatíveis; preferencial = compatíveis primeiro
// na ordenação do cálculo (comparação sem acento/caixa). Chamada sem pontos
// e sem equipamento se comporta exatamente como antes.
//
// Divisão de responsabilidades (mesmo padrão do Dispatch V1):
//   * a DECISÃO atômica (aceite/recusa concorrentes + atribuição de frações)
//     vive nas RPCs Postgres da migration 129 (freight_call_accept/
//     freight_call_decline, SECURITY DEFINER, service_role-only, lock na
//     linha da chamada);
//   * este serviço calcula caminhões (função pura testável), lista candidatos,
//     cria chamada+ofertas, converge cada aceite para o Frete canônico via
//     freightCreationService.createFreight (forcedId determinístico da oferta,
//     idempotente/retryable) e notifica best-effort (notificacaoService + SSE).
//
// Pré-migration 129: qualquer rota daqui responde 503
// freight_call_schema_missing — nunca 500 genérico nem quebra silenciosa.

const crypto = require('node:crypto');
const notificacaoService = require('../notificacaoService');
const freteEmailFio = require('../fretes/freteEmailFioService');
const { createFreight } = require('../freights/freightCreationService');
const { ehSchemaAprovacaoAusente, AprovacaoSchemaError } = require('../freights/aprovacaoGestor');
const rechamadaManual = require('./rechamadaManual');
const {
  ehColuna139Ausente,
  avaliarDisponibilidade,
  textoMotivo: textoMotivoDisponibilidade,
  buscarMotoristaDisponibilidade,
  verificarDisponibilidadeMotorista,
} = require('./disponibilidadeMotorista');

// SSE best-effort (mesmo bus do dispatchRealtimeSignal); ausência do módulo
// nunca impede a chamada — polling/refresh do cliente cobrem.
let realtimeBus = null;
try {
  realtimeBus = require('../realtimeBus');
} catch { realtimeBus = null; }

class FreightCallError extends Error {
  constructor(message, { status = 400, code = 'freight_call_error', details = null } = {}) {
    super(message);
    this.name = 'FreightCallError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// 'sem_motoristas': encerrada porque ninguém mais pode preencher as vagas
// (todas as ofertas restantes recusadas, nenhuma pendente) — distinto de
// 'cancelada' (operador). Persistido a partir da migration 133; antes dela
// o CHECK da 129 rejeita o valor e o estado é derivado na leitura
// (status_efetivo em resumirChamada), sem mascarar como cancelamento.
const STATUS_CHAMADA = Object.freeze(['aberta', 'preenchida', 'cancelada', 'expirada', 'sem_motoristas', 'aguardando_aprovacao', 'recusada']);
const VALIDADE_PADRAO_MINUTOS = 30;
const VALIDADE_MAXIMA_MINUTOS = 24 * 60;

// ---------------------------------------------------------------------------
// Erros de schema/banco
// ---------------------------------------------------------------------------

// Códigos REAIS de objeto ausente (Postgres + PostgREST). Fora desta lista,
// NENHUM erro vira "schema ausente" só porque a mensagem cita a tabela/RPC:
// permission denied (42501) em freight_call_accept é problema de GRANT/RLS,
// não migration faltando — classificar como schema ausente mandava o operador
// caçar a migration 129 já aplicada e escondia a causa (caso aceite/Pedro).
const CODIGOS_SCHEMA_AUSENTE = new Set(['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);
const PADRAO_SCHEMA_AUSENTE = /freight_calls|freight_call_offers|freight_call_accept|freight_call_decline|disponivel_para_fretes|disponivel_desde|capacidade_carga_kg|tipo_carreta|pontos_coleta|fracoes/i;

// Colunas da migration 132 (valor por tonelada/comissão/autônomo externo).
// Ausência delas é OUTRO diagnóstico (132 pendente), nunca "129 não aplicada".
const COLUNAS_132_CHAMADA = ['modalidade_valor', 'valor_unitario', 'escopo_motoristas', 'origem_latitude', 'origem_longitude'];
const COLUNAS_132_OFERTA = ['motorista_empresa_id', 'vinculo_tipo', 'distancia_origem_km', 'toneladas_estimadas', 'valor_bruto_estimado', 'mostrar_valor', 'comissao_percentual', 'valor_motorista_estimado'];
const PADRAO_COLUNA_132 = new RegExp([...COLUNAS_132_CHAMADA, ...COLUNAS_132_OFERTA].join('|'), 'i');

function textoErroDb(error) {
  return [error?.message, error?.details, error?.hint].filter(Boolean).join(' ');
}

function ehSchemaAusente(error) {
  if (!error || !CODIGOS_SCHEMA_AUSENTE.has(error.code)) return false;
  // Código de ausência + objeto da chamada citado. Código de ausência de
  // OUTRA tabela/coluna não é a migration 129 — segue como erro de banco
  // com código/mensagem logados, sem diagnóstico inventado.
  return PADRAO_SCHEMA_AUSENTE.test(textoErroDb(error));
}

function ehColuna132Ausente(error) {
  if (!error || !['42703', 'PGRST204'].includes(error.code)) return false;
  return PADRAO_COLUNA_132.test(textoErroDb(error));
}

// Mensagem de banco para LOG do servidor (nunca para o cliente): corta e
// remove o que pode ser dado pessoal/segredo embutido (e-mail, sequências
// longas de dígitos, token). Nome de tabela/coluna/função fica — é o que
// permite diagnosticar grant × objeto ausente sem abrir o Supabase.
function sanitizarMensagemDb(error) {
  return String(error?.message || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\b(?:bearer|token|senha|password)\s*[:=]?\s*\S+/gi, '[redigido]')
    .replace(/\d{6,}/g, '[numero]')
    .slice(0, 300);
}

function logarErroDb(error, contexto) {
  console.error(
    `[freightCallService] erro de banco ao ${contexto}: code=${error?.code || 'sem_codigo'} message=${sanitizarMensagemDb(error) || '(sem mensagem)'}`,
  );
}

function erroSchemaAusente() {
  return new FreightCallError(
    'Chamada de frete ainda não ativada: a migration 129 (chamada de frete) ainda não foi aplicada.',
    { status: 503, code: 'freight_call_schema_missing' },
  );
}

function erroSchema139Ausente() {
  return new FreightCallError(
    'Sua disponibilidade ainda não pôde ser salva no servidor: a migration 139 (disponibilidade do motorista) ainda não foi aplicada. A preferência ficou só neste aparelho e será reenviada quando o servidor estiver pronto.',
    {
      status: 503,
      code: 'freight_call_schema_139_missing',
      details: { migration: 139, sincronizado: false },
    },
  );
}

function erroSchema132Ausente() {
  return new FreightCallError(
    'Valor por tonelada e autônomo externo ainda não ativados: a migration 132 ainda não foi aplicada. Chamada com valor fixo para a frota própria continua disponível.',
    { status: 503, code: 'freight_call_schema_132_missing' },
  );
}

function throwDb(error, contexto = 'processar a chamada de frete') {
  if (!error) return;
  logarErroDb(error, contexto);
  if (ehColuna139Ausente(error)) throw erroSchema139Ausente();
  if (ehColuna132Ausente(error)) throw erroSchema132Ausente();
  if (ehSchemaAusente(error)) throw erroSchemaAusente();
  throw new FreightCallError(`Erro de banco ao ${contexto}.`, {
    status: 500,
    code: 'freight_call_database_error',
    details: { db_code: error.code || null },
  });
}

function semColunas(linha, colunas) {
  const copia = { ...linha };
  for (const coluna of colunas) delete copia[coluna];
  return copia;
}

// ---------------------------------------------------------------------------
// Cálculo de caminhões (PURO — sem banco, testável isolado)
// ---------------------------------------------------------------------------
//
// Regra (documentada para o painel/app e para auditoria):
//   1. Candidatos são ordenados por capacidade DESC; capacidade desconhecida
//      (null/<=0) vai por último e NÃO entra em soma nenhuma — nunca se
//      inventa capacidade por tipo de veículo.
//   2. Seleciona-se, nessa ordem, até a soma das capacidades conhecidas cobrir
//      o peso total. Cobriu => caminhoes_necessarios = nº de selecionados e
//      suficiente = true (capacidade_selecionada_kg pode passar do peso: é a
//      sobra natural do último caminhão).
//   3. Não cobriu, mas há capacidade conhecida: todos os conhecidos entram na
//      seleção e caminhoes_necessarios = selecionados +
//      ceil(déficit / maior capacidade conhecida) — ou seja, estima-se quantos
//      caminhões A MAIS, do tamanho do maior disponível, faltam chamar.
//      suficiente = false.
//   4. Nenhuma capacidade conhecida: caminhoes_necessarios = null,
//      suficiente = false, estimativa_sem_capacidade = true. Quem cria a
//      chamada usa 1 vaga nesse caso (flag devolvida na resposta) — chamar um
//      motorista é melhor que travar o fluxo, e o gestor vê o aviso.
// Desempate estável por motorista_id (resultado determinístico).
// Equipamento preferencial (opts.equipamento, sem exigir): compatíveis vêm
// primeiro na ordenação — inclusive na seleção — e, dentro de cada grupo,
// vale a regra de capacidade acima. Equipamento exigido é filtro anterior
// ao cálculo (preview/criar), não entra aqui.

function capacidadeConhecida(candidato) {
  const n = Number(candidato?.capacidade_kg);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Comparação de equipamento sem acento/caixa/espaço duplicado: 'Baú', 'bau' e
// ' BAÚ ' são o mesmo equipamento; 'Graneleiro' não casa com 'Graneleira'
// (sem stemming — texto livre do gestor/motorista, casamento exato
// normalizado para nunca chamar carreta errada por aproximação).
function normalizarEquipamento(texto) {
  if (texto === null || texto === undefined) return '';
  return String(texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function equipamentoCompativel(equipamentoCandidato, equipamentoPedido) {
  const pedido = normalizarEquipamento(equipamentoPedido);
  if (!pedido) return false;
  return normalizarEquipamento(equipamentoCandidato) === pedido;
}

// Texto de equipamento como gravado/exibido (preserva a grafia de quem
// informou; a normalização é só para comparar).
function textoEquipamento(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim().slice(0, 80);
  return texto || null;
}

function calcularCaminhoes(pesoKg, candidatos = [], { equipamento = null, ordenarProximidade = false } = {}) {
  const peso = Number(pesoKg);
  if (!Number.isFinite(peso) || peso <= 0) {
    throw new FreightCallError('Informe o peso total da carga em kg (maior que zero).', {
      status: 422, code: 'peso_total_invalido',
    });
  }
  const equipamentoPedido = textoEquipamento(equipamento);

  const ordenados = [...(candidatos || [])]
    .map((c) => ({
      ...c,
      capacidade_kg: capacidadeConhecida(c),
      equipamento: textoEquipamento(c.equipamento),
      equipamento_compativel: equipamentoPedido
        ? equipamentoCompativel(c.equipamento, equipamentoPedido)
        : null,
    }))
    .sort((a, b) => {
      if (ordenarProximidade) {
        const da = a.distancia_origem_km === null || a.distancia_origem_km === undefined ? Infinity : Number(a.distancia_origem_km);
        const db = b.distancia_origem_km === null || b.distancia_origem_km === undefined ? Infinity : Number(b.distancia_origem_km);
        if (da !== db) return da - db;
      }
      if (equipamentoPedido && a.equipamento_compativel !== b.equipamento_compativel) {
        return a.equipamento_compativel ? -1 : 1;
      }
      const ca = a.capacidade_kg === null ? -1 : a.capacidade_kg;
      const cb = b.capacidade_kg === null ? -1 : b.capacidade_kg;
      if (cb !== ca) return cb - ca;
      return String(a.motorista_id || '').localeCompare(String(b.motorista_id || ''));
    });

  const conhecidos = ordenados.filter((c) => c.capacidade_kg !== null);
  const capacidadeDisponivelKg = conhecidos.reduce((soma, c) => soma + c.capacidade_kg, 0);

  let capacidadeSelecionadaKg = 0;
  let selecionados = 0;
  for (const candidato of ordenados) {
    if (capacidadeSelecionadaKg >= peso) break;
    if (candidato.capacidade_kg === null) continue;
    candidato.selecionado_no_calculo = true;
    capacidadeSelecionadaKg += candidato.capacidade_kg;
    selecionados += 1;
  }
  for (const candidato of ordenados) {
    if (candidato.selecionado_no_calculo === undefined) candidato.selecionado_no_calculo = false;
  }

  const suficiente = capacidadeSelecionadaKg >= peso;
  let caminhoesNecessarios;
  let estimativaSemCapacidade = false;
  if (suficiente) {
    caminhoesNecessarios = selecionados;
  } else if (conhecidos.length > 0) {
    const maiorCapacidade = Math.max(...conhecidos.map((c) => c.capacidade_kg));
    const deficit = peso - capacidadeSelecionadaKg;
    caminhoesNecessarios = selecionados + Math.ceil(deficit / maiorCapacidade);
  } else {
    caminhoesNecessarios = null;
    estimativaSemCapacidade = true;
  }

  return {
    peso_total_kg: peso,
    caminhoes_necessarios: caminhoesNecessarios,
    capacidade_disponivel_kg: capacidadeDisponivelKg,
    capacidade_selecionada_kg: capacidadeSelecionadaKg,
    suficiente,
    estimativa_sem_capacidade: estimativaSemCapacidade,
    equipamento: equipamentoPedido,
    candidatos: ordenados,
  };
}

// ---------------------------------------------------------------------------
// Pontos de coleta + fracionamento (PURO — espelha a RPC freight_call_accept)
// ---------------------------------------------------------------------------
//
// Regra de alocação (idêntica no SQL da migration 129, seção 5):
//   1. pontos percorridos na ordem enviada (sequencia = posição 1-based);
//   2. saldo do ponto = peso_kg − já atribuído nas frações das ofertas
//      aceitas anteriores (casamento por sequencia, não por nome);
//   3. aloca min(saldo, capacidade restante do aceitante), ponto a ponto —
//      um ponto pode fracionar entre caminhões;
//   4. capacidade desconhecida (null): aloca o saldo inteiro do primeiro
//      ponto com saldo e para; se for a última vaga, aloca todo o restante
//      (senão o peso ficaria órfão com a chamada preenchida). Capacidade
//      conhecida nunca é estourada, nem na última vaga — o restante fica
//      visível (peso_restante_kg) para nova chamada.

const PONTOS_COLETA_MAX = 50;
const PESO_MAX_KG = 1000000;

function arredondar2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const MODALIDADES_VALOR = Object.freeze(['valor_fixo_caminhao', 'valor_por_tonelada']);
const ESCOPOS_MOTORISTAS = Object.freeze(['frota_propria', 'externo_autonomo', 'frota_e_externo']);

function normalizarModalidadeValor(valor) {
  const modalidade = valor || 'valor_fixo_caminhao';
  if (!MODALIDADES_VALOR.includes(modalidade)) throw new FreightCallError('Modalidade de valor inválida.', {status:422,code:'modalidade_valor_invalida'});
  return modalidade;
}
function normalizarEscopoMotoristas(valor) {
  const escopo = valor || 'frota_propria';
  if (!ESCOPOS_MOTORISTAS.includes(escopo)) throw new FreightCallError('Escopo de motoristas inválido.', {status:422,code:'escopo_motoristas_invalido'});
  return escopo;
}
function coordenada(valor,min,max,campo){
 if(valor===null||valor===undefined||valor==='') return null;
 const n=Number(valor); if(!Number.isFinite(n)||n<min||n>max) throw new FreightCallError('Coordenada inválida.',{status:422,code:`${campo}_invalida`});
 return n;
}
function distanciaKm(aLat,aLng,bLat,bLng){
 if([aLat,aLng,bLat,bLng].some(v=>v===null||v===undefined)) return null;
 const rad=x=>x*Math.PI/180, dLat=rad(bLat-aLat), dLng=rad(bLng-aLng);
 const h=Math.sin(dLat/2)**2+Math.cos(rad(aLat))*Math.cos(rad(bLat))*Math.sin(dLng/2)**2;
 return arredondar2(6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h)));
}
// Remuneração exibida é por motorista: externo vê o bruto integral;
// vinculado só vê valor se paga comissão (e vê a comissão, não o bruto);
// vinculado sem comissão não recebe nenhum valor na oferta/notificação.
function remuneracaoOferta({modalidadeValor,valorUnitario,pesoTotalKg,candidato,empresaChamadoraId}){
 const unitario=valorUnitario===null||valorUnitario===undefined?null:Number(valorUnitario);
 const toneladasEstimadas=arredondar2(Math.min((capacidadeConhecida(candidato)||pesoTotalKg)/1000,pesoTotalKg/1000));
 const bruto=unitario===null?null:arredondar2(modalidadeValor==='valor_por_tonelada'?unitario*toneladasEstimadas:unitario);
 const externo=candidato.empresa_id!==empresaChamadoraId || candidato.empresa_tipo==='autonomo';
 const pct=Number(candidato.percentual_comissao);
 const pagaComissao=!externo && candidato.paga_comissao===true && Number.isFinite(pct)&&pct>0;
 return {
  vinculo_tipo:externo?'externo_autonomo':'vinculado',
  toneladas_estimadas:toneladasEstimadas,
  valor_bruto_estimado:bruto,
  mostrar_valor:externo||pagaComissao,
  comissao_percentual:pagaComissao?pct:null,
  valor_motorista_estimado:bruto===null?null:(externo?bruto:(pagaComissao?arredondar2(bruto*pct/100):null)),
 };
}

// Valida/normaliza pontos_coleta e resolve o peso total: com pontos, o peso
// é a soma deles; se peso_total_kg também vier e divergir (> 0,01 kg), é
// 422 — nunca grava chamada com dois pesos conflitantes. Sem pontos, o peso
// informado é obrigatório (comportamento original).
function normalizarPontosColeta(pontosInput, pesoTotalInformado) {
  const informado = pesoTotalInformado === null
    || pesoTotalInformado === undefined
    || pesoTotalInformado === ''
    ? null
    : Number(pesoTotalInformado);
  if (informado !== null && (!Number.isFinite(informado) || informado <= 0)) {
    throw new FreightCallError('Informe o peso total da carga em kg (maior que zero).', {
      status: 422, code: 'peso_total_invalido',
    });
  }

  if (pontosInput === null || pontosInput === undefined
    || (Array.isArray(pontosInput) && pontosInput.length === 0)) {
    if (informado === null) {
      throw new FreightCallError(
        'Informe o peso total da carga em kg (maior que zero) ou os pontos de coleta com o peso de cada um.',
        { status: 422, code: 'peso_total_invalido' },
      );
    }
    return { pontos: [], pesoTotalKg: informado };
  }
  if (!Array.isArray(pontosInput) || pontosInput.length > PONTOS_COLETA_MAX) {
    throw new FreightCallError(
      `Pontos de coleta inválidos: informe de 1 a ${PONTOS_COLETA_MAX} pontos.`,
      { status: 422, code: 'pontos_coleta_invalidos' },
    );
  }

  const pontos = pontosInput.map((ponto, indice) => {
    const nome = typeof ponto?.nome === 'string' ? ponto.nome.trim() : '';
    if (nome.length < 2) {
      throw new FreightCallError(`Informe o nome do ponto de coleta ${indice + 1} (fazenda/local).`, {
        status: 422, code: 'pontos_coleta_invalidos', details: { ponto: indice + 1 },
      });
    }
    const pesoPonto = Number(ponto?.peso_kg);
    if (!Number.isFinite(pesoPonto) || pesoPonto <= 0 || pesoPonto > PESO_MAX_KG) {
      throw new FreightCallError(`Peso do ponto de coleta "${nome}" deve ser maior que zero (em kg).`, {
        status: 422, code: 'pontos_coleta_invalidos', details: { ponto: indice + 1 },
      });
    }
    const endereco = typeof ponto?.endereco === 'string' ? ponto.endereco.trim() : '';
    // Localização colada (WhatsApp/Google Maps/coordenadas): par completo
    // ou nenhum — meia coordenada não localiza nada e não é gravada.
    const temLat = ponto?.latitude !== null && ponto?.latitude !== undefined && ponto?.latitude !== '';
    const temLng = ponto?.longitude !== null && ponto?.longitude !== undefined && ponto?.longitude !== '';
    if (temLat !== temLng) {
      throw new FreightCallError(
        `Informe latitude e longitude juntas no ponto de coleta ${indice + 1} (ou nenhuma das duas).`,
        { status: 422, code: 'pontos_coleta_invalidos', details: { ponto: indice + 1 } },
      );
    }
    return {
      nome: nome.slice(0, 300),
      endereco: endereco ? endereco.slice(0, 300) : null,
      peso_kg: arredondar2(pesoPonto),
      latitude: temLat ? coordenada(ponto.latitude, -90, 90, 'latitude') : null,
      longitude: temLng ? coordenada(ponto.longitude, -180, 180, 'longitude') : null,
    };
  });

  const soma = arredondar2(pontos.reduce((total, p) => total + p.peso_kg, 0));
  if (soma > PESO_MAX_KG) {
    throw new FreightCallError('Peso total dos pontos de coleta acima do limite operacional.', {
      status: 422, code: 'pontos_coleta_invalidos', details: { soma_pontos_kg: soma },
    });
  }
  if (informado !== null && Math.abs(soma - informado) > 0.01) {
    throw new FreightCallError(
      `O peso total informado (${informado} kg) diverge da soma dos pontos de coleta (${soma} kg). Corrija um dos dois.`,
      {
        status: 422,
        code: 'pontos_coleta_divergem_peso_total',
        details: { soma_pontos_kg: soma, peso_total_kg: informado },
      },
    );
  }
  return { pontos, pesoTotalKg: soma };
}

// Frações de UM aceitante, dada a capacidade dele e o já atribuído por
// sequencia ({1: kg, 2: kg, ...} das aceitas anteriores).
function alocarFracoes(pontosColeta, {
  capacidadeKg = null,
  ultimaVaga = false,
  jaAtribuidoPorSequencia = {},
} = {}) {
  const pontos = Array.isArray(pontosColeta) ? pontosColeta : [];
  const capacidade = Number(capacidadeKg);
  const semCapacidade = !(Number.isFinite(capacidade) && capacidade > 0);
  let capacidadeRestante = semCapacidade ? null : capacidade;
  const fracoes = [];

  for (let indice = 0; indice < pontos.length; indice += 1) {
    if (capacidadeRestante !== null && capacidadeRestante <= 0) break;
    const sequencia = indice + 1;
    const jaAtribuido = Number(
      jaAtribuidoPorSequencia[sequencia] ?? jaAtribuidoPorSequencia[String(sequencia)] ?? 0,
    ) || 0;
    const saldo = arredondar2(Number(pontos[indice].peso_kg) - jaAtribuido);
    if (!(saldo > 0)) continue;
    const alocar = capacidadeRestante === null
      ? saldo
      : arredondar2(Math.min(saldo, capacidadeRestante));
    if (!(alocar > 0)) continue;
    if (capacidadeRestante !== null) {
      capacidadeRestante = arredondar2(capacidadeRestante - alocar);
    }
    fracoes.push({
      ponto_nome: pontos[indice].nome,
      endereco: pontos[indice].endereco ?? null,
      peso_kg: alocar,
      sequencia,
    });
    if (semCapacidade && !ultimaVaga) break;
  }
  return fracoes;
}

// Distribuição sugerida do preview/criação: aplica a regra da RPC aos
// caminhões selecionados no cálculo, na ordem do cálculo (o i-ésimo
// selecionado simula o i-ésimo aceite; é "última vaga" quando i+1 alcança
// caminhoes_necessarios). Sem pontos, não há distribuição (coleta única).
function distribuirFracoes(pontosColeta, selecionados = [], caminhoesNecessarios = null, pesoTotalKg = null) {
  const pontos = Array.isArray(pontosColeta) ? pontosColeta : [];
  if (!pontos.length) {
    // Coleta única (ex.: 800 t): a prévia divide o peso total entre os
    // caminhões selecionados, cada um até a própria capacidade; o que
    // sobra fica explícito em peso_nao_distribuido_kg (nunca some).
    const peso = Number(pesoTotalKg);
    if (!Number.isFinite(peso) || peso <= 0 || !(selecionados || []).length) {
      return { distribuicao_sugerida: [], peso_nao_distribuido_kg: 0 };
    }
    let restante = arredondar2(peso);
    const distribuicao = (selecionados || []).map((candidato) => {
      const capacidade = capacidadeConhecida(candidato);
      const atribuido = capacidade === null || restante <= 0
        ? 0
        : arredondar2(Math.min(capacidade, restante));
      restante = arredondar2(restante - atribuido);
      return {
        motorista_id: candidato.motorista_id,
        nome: candidato.nome ?? null,
        capacidade_kg: capacidade,
        fracoes: [],
        peso_atribuido_kg: atribuido,
      };
    });
    return {
      distribuicao_sugerida: distribuicao,
      peso_nao_distribuido_kg: arredondar2(Math.max(0, restante)),
    };
  }
  const jaAtribuidoPorSequencia = {};
  let totalAtribuido = 0;
  const distribuicao = (selecionados || []).map((candidato, indice) => {
    const fracoes = alocarFracoes(pontos, {
      capacidadeKg: candidato.capacidade_kg,
      ultimaVaga: caminhoesNecessarios !== null
        && caminhoesNecessarios !== undefined
        && indice + 1 >= caminhoesNecessarios,
      jaAtribuidoPorSequencia,
    });
    let pesoAtribuido = 0;
    for (const fracao of fracoes) {
      jaAtribuidoPorSequencia[fracao.sequencia] = arredondar2(
        (jaAtribuidoPorSequencia[fracao.sequencia] || 0) + fracao.peso_kg,
      );
      pesoAtribuido = arredondar2(pesoAtribuido + fracao.peso_kg);
    }
    totalAtribuido = arredondar2(totalAtribuido + pesoAtribuido);
    return {
      motorista_id: candidato.motorista_id,
      nome: candidato.nome ?? null,
      capacidade_kg: capacidadeConhecida(candidato),
      fracoes,
      peso_atribuido_kg: pesoAtribuido,
    };
  });
  const somaPontos = arredondar2(pontos.reduce((total, p) => total + Number(p.peso_kg || 0), 0));
  return {
    distribuicao_sugerida: distribuicao,
    peso_nao_distribuido_kg: arredondar2(Math.max(0, somaPontos - totalAtribuido)),
  };
}

function pesoDasFracoes(fracoes) {
  if (!Array.isArray(fracoes)) return 0;
  return arredondar2(fracoes.reduce((total, f) => total + (Number(f?.peso_kg) || 0), 0));
}

// ---------------------------------------------------------------------------
// Candidatos
// ---------------------------------------------------------------------------
//
// Universo: motoristas da empresa com status_cadastro='aprovado' E usuário
// ativo (motoristas.id == usuarios.id) — aprovado e ativo já é elegível/
// ativado por padrão (pedido do Jordão, 2026-12-19: remover o seletor
// "Disponível para fretes"; NÃO se filtra por disponivel_para_fretes nem se
// exige toggle no app). Capacidade (toneladas) SOMENTE do cadastro da
// carreta/ativo/composição vinculado e ativo:
//   vínculo ativo (driver_vehicle_assignments) -> fleet_assets.
//   useful_capacity_kg (ou metadata *_capacity_kg), senão vehicle_compositions
//   metadata *_capacity_kg — mesma leitura do dispatchEligibilityService.
// Sem capacidade no cadastro da carreta = null (desconhecida, nunca
// fabricada; a chamada ainda abre como antes, com 1 vaga e flag de aviso).
// motoristas.capacidade_carga_kg (declarada no app) NÃO é usada.
// Equipamento/tipo de carreta do candidato, idem: somente metadata do ativo/
// composição vinculado e ativo (equipamento | tipo_carreta | carroceria),
// senão null — motoristas.tipo_carreta (declarado no app) NÃO é usado.
// em_viagem = existe frete 'ativo' do motorista na empresa.
// Filtros legítimos: empresa, aprovado/ativo, incluirEmViagem (default false
// exclui quem está em viagem) e equipamento exigido. somenteDisponiveis é
// aceito por compatibilidade com painel/app antigos e IGNORADO: todos os
// aprovados e ativos participam. O cálculo roda sobre o conjunto filtrado.

// Disponibilidade: Descansando/Férias (até quando houver) e fora do horário
// de chamada não recebe chamada nem toque. Em viagem, pausa automática
// bloqueia novas chamadas sem afetar a viagem em curso. A regra pura vive em
// disponibilidadeMotorista.js (autoridade única, também do dispatch de
// campanha); o motivo prioritário é status/horário, nunca a pausa em viagem.

function capacidadeDoRecurso(recurso, tipo) {
  if (!recurso) return null;
  if (tipo === 'asset') {
    const direta = Number(recurso.useful_capacity_kg);
    if (Number.isFinite(direta) && direta > 0) return direta;
  }
  const metadata = recurso.metadata && typeof recurso.metadata === 'object' ? recurso.metadata : {};
  for (const chave of ['usable_capacity_kg', 'useful_capacity_kg', 'capacity_kg']) {
    const v = Number(metadata[chave]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

function equipamentoDoRecurso(recurso) {
  if (!recurso) return null;
  const metadata = recurso.metadata && typeof recurso.metadata === 'object' ? recurso.metadata : {};
  for (const chave of ['equipamento', 'tipo_carreta', 'carroceria']) {
    const texto = textoEquipamento(metadata[chave]);
    if (texto) return texto;
  }
  return null;
}

async function listarCandidatos(supabase, {
  empresaId,
  somenteDisponiveis = true,
  incluirEmViagem = false,
  escopoMotoristas = 'frota_propria',
  origemLatitude = null,
  origemLongitude = null,
} = {}) {
  void somenteDisponiveis;
  const escopo = normalizarEscopoMotoristas(escopoMotoristas);
  const latOrigem = coordenada(origemLatitude,-90,90,'origem_latitude');
  const lngOrigem = coordenada(origemLongitude,-180,180,'origem_longitude');
  let motoristasQuery = supabase.from('motoristas')
    .select('id, empresa_id, placa_veiculo, unidade_operacional_id, disponivel_desde, percentual_comissao, paga_comissao, disponibilidade_status, disponibilidade_ate, horario_chamada_inicio_min, horario_chamada_fim_min, fuso_offset_min, pausa_automatica_descanso, empresas!left(tipo)')
    .eq('status_cadastro', 'aprovado');
  if (escopo === 'frota_propria') motoristasQuery = motoristasQuery.eq('empresa_id', empresaId);
  let { data: motoristasBrutos, error: motoristasError } = await motoristasQuery;
  // Sem a migration 139 não há preferência persistida para respeitar: a
  // distribuição segue com o padrão (todos disponíveis) MAS sinaliza
  // schema_139_pendente em cada candidato/resposta — nunca finge que
  // descansando/férias/horário foram conferidos. Só código+coluna da 139
  // abre este fallback; outro erro (grant/RLS) propaga em throwDb abaixo.
  let schema139Pendente = false;
  if (motoristasError && ehColuna139Ausente(motoristasError)) {
    schema139Pendente = true;
    logarErroDb(motoristasError, 'listar motoristas candidatos (migration 139 pendente)');
    let q = supabase.from('motoristas').select('id, empresa_id, placa_veiculo, unidade_operacional_id, disponivel_desde, percentual_comissao, paga_comissao, empresas!left(tipo)').eq('status_cadastro', 'aprovado');
    if (escopo === 'frota_propria') q = q.eq('empresa_id', empresaId);
    ({ data: motoristasBrutos, error: motoristasError } = await q);
  }
  const motoristas = (motoristasBrutos || []).filter((m) => {
    const tipo = Array.isArray(m.empresas) ? m.empresas[0]?.tipo : m.empresas?.tipo;
    const externo = m.empresa_id !== empresaId && tipo === 'autonomo';
    if (escopo === 'externo_autonomo') return externo;
    if (escopo === 'frota_e_externo') return m.empresa_id === empresaId || externo;
    return m.empresa_id === empresaId;
  });
  throwDb(motoristasError, 'listar motoristas candidatos');

  const ids = (motoristas || []).map((m) => m.id).filter(Boolean);
  if (!ids.length) return [];

  const [usuariosRes, fretesRes, vinculosRes] = await Promise.all([
    supabase.from('usuarios').select('id, nome, status, empresa_id').in('id', ids),
    supabase.from('fretes').select('motorista_id').eq('status', 'ativo').in('motorista_id', ids),
    supabase.from('driver_vehicle_assignments').select('driver_id, asset_id, composition_id')
      .eq('assignment_status', 'active').is('valid_until', null).in('driver_id', ids),
  ]);
  throwDb(usuariosRes.error, 'listar motoristas candidatos');
  throwDb(fretesRes.error, 'verificar motoristas em viagem');
  // driver_vehicle_assignments é da frota (migration antiga); se a tabela não
  // existir no ambiente, a capacidade fica desconhecida — não trava a chamada.
  const vinculos = vinculosRes.error ? [] : (vinculosRes.data || []);

  const assetIds = [...new Set(vinculos.map((v) => v.asset_id).filter(Boolean))];
  const compositionIds = [...new Set(vinculos.map((v) => v.composition_id).filter(Boolean))];
  const [assetsRes, compositionsRes] = await Promise.all([
    assetIds.length
      ? supabase.from('fleet_assets').select('id, status, plate, useful_capacity_kg, metadata').in('id', assetIds)
      : Promise.resolve({ data: [], error: null }),
    compositionIds.length
      ? supabase.from('vehicle_compositions').select('id, status, metadata').in('id', compositionIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const assetsById = new Map((assetsRes.error ? [] : assetsRes.data || []).map((a) => [a.id, a]));
  const compositionsById = new Map((compositionsRes.error ? [] : compositionsRes.data || []).map((c) => [c.id, c]));
  // Composição (cavalo + carreta): a capacidade/tipo moram no ATIVO carreta
  // membro, não no metadata da composição. Sem ler os membros, todo
  // motorista vinculado por composição entrava com capacidade desconhecida
  // e o cálculo Uber nunca fechava (caso Transportadora Bravo/Pedro).
  const membrosPorComposicao = new Map();
  if (compositionIds.length) {
    const membrosRes = await supabase.from('vehicle_composition_members')
      .select('composition_id, asset_id, member_role, valid_until')
      .in('composition_id', compositionIds).is('valid_until', null);
    const membros = membrosRes.error ? [] : (membrosRes.data || []);
    const membroAssetIds = [...new Set(membros.map((m) => m.asset_id).filter((id) => id && !assetsById.has(id)))];
    if (membroAssetIds.length) {
      const membroAssetsRes = await supabase.from('fleet_assets')
        .select('id, status, plate, useful_capacity_kg, metadata')
        .in('id', membroAssetIds);
      for (const a of (membroAssetsRes.error ? [] : membroAssetsRes.data || [])) assetsById.set(a.id, a);
    }
    for (const membro of membros) {
      const ativo = assetsById.get(membro.asset_id);
      if (!ativo || ativo.status !== 'active') continue;
      if (!membrosPorComposicao.has(membro.composition_id)) membrosPorComposicao.set(membro.composition_id, []);
      membrosPorComposicao.get(membro.composition_id).push({ ...membro, ativo });
    }
  }
  const vinculoPorMotorista = new Map();
  for (const vinculo of vinculos) {
    if (!vinculoPorMotorista.has(vinculo.driver_id)) vinculoPorMotorista.set(vinculo.driver_id, vinculo);
  }

  const usuariosById = new Map((usuariosRes.data || []).map((u) => [u.id, u]));
  const emViagem = new Set((fretesRes.data || []).map((f) => f.motorista_id));

  const localizacoesRes = await supabase.from('frete_ultima_localizacao')
    .select('motorista_id, latitude, longitude, captured_at')
    .in('motorista_id', ids).order('captured_at', { ascending: false });
  const localizacaoPorMotorista = new Map();
  for (const loc of (localizacoesRes.error ? [] : localizacoesRes.data || [])) {
    if (!localizacaoPorMotorista.has(loc.motorista_id)) localizacaoPorMotorista.set(loc.motorista_id, loc);
  }
  const candidatos = [];
  for (const motorista of motoristas || []) {
    const usuario = usuariosById.get(motorista.id);
    if (!usuario || usuario.status !== 'ativo') continue;

    const vinculo = vinculoPorMotorista.get(motorista.id) || null;
    const asset = vinculo?.asset_id ? assetsById.get(vinculo.asset_id) || null : null;
    const composition = vinculo?.composition_id ? compositionsById.get(vinculo.composition_id) || null : null;
    // Capacidade e tipo de carreta somente do cadastro do ativo/carreta/
    // composição vinculado e ativo (ativo tem precedência; composição cobre
    // quando o ativo não traz o dado). Declarado no app não entra.
    const membros = composition && composition.status === 'active'
      ? (membrosPorComposicao.get(composition.id) || [])
      : [];
    // Carretas da composição somam (bitrem = 2 carretas); sem papel trailer,
    // vale qualquer membro com capacidade cadastrada.
    const carretas = membros.filter((m) => m.member_role === 'trailer');
    const somaCapacidade = (lista) => lista.reduce(
      (soma, m) => soma + (capacidadeDoRecurso(m.ativo, 'asset') || 0), 0,
    );
    // Capacidade cadastrada no cavalo (operador edita o ativo cavalo na
    // Frota, caso Pedro/TST1A11 50t) vale quando a carreta membro não traz
    // capacidade: sem isso o candidato entrava como capacidade desconhecida
    // mesmo com 50t visíveis na tela da Frota.
    const membrosCapacidade = somaCapacidade(carretas) > 0 ? carretas : membros;
    const capacidadeMembros = somaCapacidade(membrosCapacidade) || null;
    const capacidadeKg = (asset && asset.status === 'active'
      ? capacidadeDoRecurso(asset, 'asset')
      : null)
      ?? (composition && composition.status === 'active'
        ? capacidadeDoRecurso(composition, 'composition')
        : null)
      ?? capacidadeMembros;
    const equipamento = (asset && asset.status === 'active'
      ? equipamentoDoRecurso(asset)
      : null)
      || (composition && composition.status === 'active'
        ? equipamentoDoRecurso(composition)
        : null)
      || membrosCapacidade.map((m) => equipamentoDoRecurso(m.ativo)).find(Boolean)
      || null;
    const placaCarreta = membrosCapacidade.map((m) => m.ativo.plate).find(Boolean) || null;

    candidatos.push({
      motorista_id: motorista.id,
      nome: usuario.nome || null,
      placa: asset?.plate || placaCarreta || motorista.placa_veiculo || null,
      capacidade_kg: capacidadeKg,
      equipamento,
      // Aprovado e ativo já nasce ativado; disponivel=true mantém o contrato
      // com painel/app antigos sem exigir toggle de ninguém.
      disponivel: avaliarDisponibilidade(motorista, new Date(), emViagem.has(motorista.id)).disponivel,
      disponibilidade_motivo: avaliarDisponibilidade(motorista, new Date(), emViagem.has(motorista.id)).motivo,
      disponibilidade_status: motorista.disponibilidade_status || 'disponivel',
      schema_139_pendente: schema139Pendente,
      ativado: true,
      disponivel_desde: motorista.disponivel_desde || null,
      em_viagem: emViagem.has(motorista.id),
      asset_id: asset && asset.status === 'active' ? asset.id : null,
      composition_id: composition && composition.status === 'active' ? composition.id : null,
      unidade_operacional_id: motorista.unidade_operacional_id || null,
      empresa_id: motorista.empresa_id,
      empresa_tipo: Array.isArray(motorista.empresas) ? motorista.empresas[0]?.tipo || null : motorista.empresas?.tipo || null,
      percentual_comissao: motorista.percentual_comissao ?? null,
      paga_comissao: motorista.paga_comissao ?? null,
      distancia_origem_km: distanciaKm(latOrigem,lngOrigem,
        localizacaoPorMotorista.get(motorista.id)?.latitude ?? null,
        localizacaoPorMotorista.get(motorista.id)?.longitude ?? null),
      localizacao_capturada_em: localizacaoPorMotorista.get(motorista.id)?.captured_at || null,
    });
  }

  return candidatos.filter((c) => {
    if (!incluirEmViagem && c.em_viagem) return false;
    if (c.disponivel) return true;
    // incluir_em_viagem dispensa SOMENTE a pausa automática em viagem.
    // Descansando/férias/fora do horário ficam fora mesmo em viagem e mesmo
    // com incluir_em_viagem=true (antes, qualquer indisponível em viagem
    // passava — o gestor furava o descanso sem saber).
    return incluirEmViagem && c.disponibilidade_motivo === 'em_viagem_descanso';
  });
}

// Equipamento exigido: só compatíveis seguem (quem não informou equipamento
// é incompatível — nunca se presume a carreta). Retorna também os excluídos
// para o gestor enxergar quem ficou fora e por quê.
function filtrarEquipamentoExigido(candidatos, equipamento) {
  const compativeis = [];
  const excluidos = [];
  for (const candidato of candidatos) {
    if (equipamentoCompativel(candidato.equipamento, equipamento)) compativeis.push(candidato);
    else excluidos.push(candidato.motorista_id);
  }
  return { compativeis, excluidos };
}

// Filtros de escolha dos caminhões na Mesa (operador decide, sistema não
// inventa): capacidade mínima da carreta, distância máxima até a origem e
// motoristas desmarcados manualmente. Capacidade/distância desconhecidas
// (null) NÃO passam no filtro correspondente — desconhecido não é zero.
// Retorna quem ficou fora e por qual filtro, para a prévia ser honesta.
function aplicarFiltrosEscolha(candidatos, {
  capacidadeMinimaKg = null,
  distanciaMaximaKm = null,
  motoristasExcluidosIds = null,
} = {}) {
  const capMin = capacidadeMinimaKg === null || capacidadeMinimaKg === undefined || capacidadeMinimaKg === ''
    ? null : Number(capacidadeMinimaKg);
  if (capMin !== null && (!Number.isFinite(capMin) || capMin <= 0)) {
    throw new FreightCallError('Capacidade mínima inválida.', { status: 422, code: 'capacidade_minima_invalida' });
  }
  const distMax = distanciaMaximaKm === null || distanciaMaximaKm === undefined || distanciaMaximaKm === ''
    ? null : Number(distanciaMaximaKm);
  if (distMax !== null && (!Number.isFinite(distMax) || distMax <= 0)) {
    throw new FreightCallError('Distância máxima inválida.', { status: 422, code: 'distancia_maxima_invalida' });
  }
  const excluidosManual = new Set(
    (Array.isArray(motoristasExcluidosIds) ? motoristasExcluidosIds : []).filter(Boolean),
  );
  if (excluidosManual.size > 0) {
    throw new FreightCallError('Exclusão manual de motorista não é permitida: a elegibilidade é definida pelas regras do sistema.', { status: 422, code: 'exclusao_manual_nao_permitida' });
  }
  const filtrados = [];
  const excluidos = { manual: [], capacidade_minima: [], distancia_maxima: [] };
  for (const candidato of candidatos || []) {
    if (excluidosManual.has(candidato.motorista_id)) {
      excluidos.manual.push(candidato.motorista_id);
    } else if (capMin !== null
      && !(capacidadeConhecida(candidato) !== null && capacidadeConhecida(candidato) >= capMin)) {
      excluidos.capacidade_minima.push(candidato.motorista_id);
    } else if (distMax !== null
      && !(candidato.distancia_origem_km !== null && candidato.distancia_origem_km !== undefined
        && Number(candidato.distancia_origem_km) <= distMax)) {
      excluidos.distancia_maxima.push(candidato.motorista_id);
    } else {
      filtrados.push(candidato);
    }
  }
  return {
    filtrados,
    excluidos,
    filtros: {
      capacidade_minima_kg: capMin,
      distancia_maxima_km: distMax,
      motoristas_excluidos_ids: [...excluidosManual],
    },
  };
}

// Preview do gestor: quantos caminhões, quem entra no cálculo e — com pontos
// de coleta — a distribuição sugerida das frações entre os selecionados,
// sem gravar nada. Peso: soma dos pontos quando enviados (divergência com
// peso_total_kg é 422); sem pontos, peso_total_kg como antes.
async function preview(supabase, {
  empresaId,
  pesoTotalKg,
  pontosColeta = null,
  equipamento = null,
  exigirEquipamento = false,
  somenteDisponiveis = true,
  incluirEmViagem = false,
  escopoMotoristas = 'frota_propria',
  modalidadeValor = 'valor_fixo_caminhao',
  valorUnitario = null,
  origemLatitude = null,
  origemLongitude = null,
  capacidadeMinimaKg = null,
  distanciaMaximaKm = null,
  motoristasExcluidosIds = null,
} = {}) {
  const escopo = normalizarEscopoMotoristas(escopoMotoristas);
  const modalidade = normalizarModalidadeValor(modalidadeValor);
  const { pontos, pesoTotalKg: peso } = normalizarPontosColeta(pontosColeta, pesoTotalKg);
  const equipamentoPedido = textoEquipamento(equipamento);
  // Exigir sem informar o equipamento não filtra nada (nada a exigir).
  const exigir = exigirEquipamento === true && !!equipamentoPedido;

  let candidatos = await listarCandidatos(supabase, { empresaId, somenteDisponiveis, incluirEmViagem: true, escopoMotoristas: escopo, origemLatitude, origemLongitude });
  const schema139Pendente = candidatos.some((c) => c.schema_139_pendente === true);
  // Quem está em viagem sai do cálculo, mas a prévia nomeia o excluído:
  // sem isso a Mesa dizia "nenhum candidato tem capacidade" para motorista
  // com capacidade cadastrada que só estava em frete ativo (caso Pedro).
  const excluidosEmViagem = incluirEmViagem ? [] : candidatos
    .filter((c) => c.em_viagem)
    .map((c) => ({ motorista_id: c.motorista_id, nome: c.nome, placa: c.placa, capacidade_kg: c.capacidade_kg }));
  if (!incluirEmViagem) candidatos = candidatos.filter((c) => !c.em_viagem);
  let excluidosEquipamento = [];
  if (exigir) {
    const filtro = filtrarEquipamentoExigido(candidatos, equipamentoPedido);
    candidatos = filtro.compativeis;
    excluidosEquipamento = filtro.excluidos;
  }
  const escolha = aplicarFiltrosEscolha(candidatos, {
    capacidadeMinimaKg, distanciaMaximaKm, motoristasExcluidosIds,
  });
  candidatos = escolha.filtrados;
  const calculo = calcularCaminhoes(peso, candidatos, { equipamento: equipamentoPedido, ordenarProximidade: escopo !== 'frota_propria' });
  const selecionados = calculo.candidatos.filter((c) => c.selecionado_no_calculo === true);
  const { distribuicao_sugerida: distribuicaoSugerida, peso_nao_distribuido_kg: pesoNaoDistribuidoKg } =
    distribuirFracoes(pontos, selecionados, calculo.caminhoes_necessarios, peso);
  return {
    filtros_escolha: escolha.filtros,
    excluidos_filtros: escolha.excluidos,
    escopo_motoristas: escopo,
    modalidade_valor: modalidade,
    valor_unitario: valorUnitario === null || valorUnitario === undefined ? null : Number(valorUnitario),
    peso_total_kg: calculo.peso_total_kg,
    pontos_coleta: pontos,
    equipamento: equipamentoPedido,
    exigir_equipamento: exigir,
    caminhoes_necessarios: calculo.caminhoes_necessarios,
    capacidade_disponivel_kg: calculo.capacidade_disponivel_kg,
    capacidade_selecionada_kg: calculo.capacidade_selecionada_kg,
    suficiente: calculo.suficiente,
    estimativa_sem_capacidade: calculo.estimativa_sem_capacidade,
    distribuicao_sugerida: distribuicaoSugerida,
    peso_nao_distribuido_kg: pesoNaoDistribuidoKg,
    excluidos_equipamento: excluidosEquipamento,
    excluidos_em_viagem: excluidosEmViagem,
    schema_139_pendente: schema139Pendente,
    candidatos: calculo.candidatos.map((c) => ({
      motorista_id: c.motorista_id,
      nome: c.nome,
      placa: c.placa,
      capacidade_kg: c.capacidade_kg,
      equipamento: c.equipamento,
      equipamento_compativel: c.equipamento_compativel,
      disponivel: c.disponivel,
      ativado: c.ativado === true,
      em_viagem: c.em_viagem,
      selecionado_no_calculo: c.selecionado_no_calculo === true,
      empresa_id: c.empresa_id,
      vinculo_tipo: c.empresa_id !== empresaId || c.empresa_tipo === 'autonomo' ? 'externo_autonomo' : 'vinculado',
      distancia_origem_km: c.distancia_origem_km ?? null,
      localizacao_capturada_em: c.localizacao_capturada_em || null,
      remuneracao: remuneracaoOferta({modalidadeValor:modalidade,valorUnitario,pesoTotalKg:peso,candidato:c,empresaChamadoraId:empresaId}),
    })),
  };
}

// ---------------------------------------------------------------------------
// Notificações + realtime (best-effort: nunca derrubam a mutação principal)
// ---------------------------------------------------------------------------

function notificarMotoristaOferta(oferta, chamada) {
  try {
    const valor = oferta.mostrar_valor && oferta.valor_motorista_estimado !== null && oferta.valor_motorista_estimado !== undefined
      ? (oferta.vinculo_tipo === 'externo_autonomo'
        ? ` Valor do frete: R$ ${Number(oferta.valor_motorista_estimado).toFixed(2).replace('.', ',')}.`
        : ` Sua comissão estimada (${oferta.comissao_percentual}%): R$ ${Number(oferta.valor_motorista_estimado).toFixed(2).replace('.', ',')}.`)
      : '';
    const pontos = Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta : [];
    const coleta = pontos.length
      ? ` Coleta em ${pontos.length} ponto(s): ${pontos.map((p) => p.nome).join(', ')}.`
      : '';
    const equipamento = chamada.equipamento ? ` Equipamento: ${chamada.equipamento}.` : '';
    notificacaoService.criarParaUsuario(oferta.motorista_id, {
      empresa_id: chamada.empresa_id,
      tipo: 'freight_call_offer',
      titulo: 'Nova chamada de frete',
      mensagem: `Chamada de frete de ${chamada.origem} para ${chamada.destino} (${Number(chamada.peso_total_kg)} kg, ${chamada.caminhoes_necessarios} caminhão(ões)).${coleta}${equipamento}${valor} Aceite pelo aplicativo antes do prazo.`,
      entidade_id: oferta.id,
      entidade_tipo: 'freight_call_offer',
      dedupe_key: `freight_call_offer:${oferta.id}`,
      // Prazo da chamada no push data-only: o toque para na expiracao mesmo
      // com o app encerrado (sem depender de abrir a tela de ofertas).
      metadata: {
        expires_at: chamada.expires_at || null,
        call_id: chamada.id || null,
        oferta_id: oferta.id,
        tentativa_numero: chamada.tentativa_numero || 1,
      },
    });
  } catch { /* best-effort */ }
}

function publicarRealtime(chamada, type = 'freight_call.updated') {
  try {
    if (!realtimeBus || !chamada?.empresa_id || !chamada?.id) return;
    realtimeBus.publish({
      event_id: `freight_call:${chamada.id}:${chamada.status || ''}:${type}`,
      type,
      empresa_id: chamada.empresa_id,
      entity_type: 'freight_call',
      entity_id: chamada.id,
      version: null,
      occurred_at: new Date().toISOString(),
    });
  } catch { /* sinal auxiliar; polling/refresh cobrem */ }
}

// ---------------------------------------------------------------------------
// Leitura de chamada/ofertas + expiração preguiçosa
// ---------------------------------------------------------------------------

async function buscarChamada(supabase, empresaId, callId) {
  const { data, error } = await supabase
    .from('freight_calls')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('id', callId)
    .maybeSingle();
  throwDb(error, 'buscar a chamada de frete');
  return data || null;
}

async function buscarOfertasDaChamada(supabase, empresaId, callId) {
  const { data, error } = await supabase
    .from('freight_call_offers')
    .select('*')
    .eq('empresa_id', empresaId)
    .eq('call_id', callId)
    .order('created_at', { ascending: true });
  throwDb(error, 'buscar as ofertas da chamada');
  return data || [];
}

function resumirChamada(chamada, ofertas, nomesPorMotorista = null) {
  const confirmados = ofertas.filter((o) => o.status === 'aceita').length;
  const pendentes = ofertas.filter((o) => o.status === 'pendente').length;
  const recusadas = ofertas.filter((o) => o.status === 'recusada').length;
  const necessarios = Number(chamada.caminhoes_necessarios) || 0;
  // Estado honesto da recusa: chamada ainda 'aberta' no banco, mas sem
  // nenhuma oferta pendente capaz de preencher as vagas restantes e com ao
  // menos uma recusa — na prática encerrou sem motoristas (caso real
  // 2026-12-19: único motorista recusou e a Mesa seguiu "Aberta 0/1").
  // Com pendentes restantes segue aberta, só exibindo as recusas. Chamada
  // cancelada pelo operador NÃO vira sem_motoristas: os desfechos não se
  // confundem, e as recusas anteriores continuam listadas nas ofertas.
  // Prazo vencido é expiração, não recusa: chamada aberta vencida (expiração
  // preguiçosa ainda não persistida) não deriva sem_motoristas.
  const vencida = chamada.expires_at
    && new Date(chamada.expires_at).getTime() <= Date.now();
  const encerradaSemMotoristas = chamada.status === 'sem_motoristas'
    || (chamada.status === 'aberta' && !vencida && ofertas.length > 0 && pendentes === 0
      && recusadas > 0 && confirmados < necessarios);
  const statusEfetivo = encerradaSemMotoristas ? 'sem_motoristas' : chamada.status;
  const pontos = Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta : [];
  const ofertasNormalizadas = ofertas.map((o) => ({
    ...o,
    motorista_nome: nomesPorMotorista?.get(o.motorista_id) || o.motorista_nome || null,
    capacidade_kg: o.capacidade_kg === null || o.capacidade_kg === undefined
      ? null : Number(o.capacidade_kg),
    equipamento: o.equipamento ?? null,
    fracoes: Array.isArray(o.fracoes) ? o.fracoes : [],
  }));
  // Consolidação na chamada-mãe (só com multi-coleta): quanto do peso já foi
  // atribuído às frações aceitas e quanto ainda falta distribuir.
  const pesoAtribuidoKg = pontos.length
    ? arredondar2(ofertasNormalizadas
      .filter((o) => o.status === 'aceita')
      .reduce((total, o) => total + pesoDasFracoes(o.fracoes), 0))
    : null;
  const ligacao = rechamadaManual.ligacaoDaChamada(chamada);
  const estado = rechamadaManual.estadoParaRechamada(chamada, ofertas);
  return {
    ...chamada,
    tentativa_numero: ligacao.tentativa_numero,
    chamada_anterior_id: ligacao.chamada_anterior_id,
    resultado_anterior: ligacao.resultado_anterior,
    rechamada_por: ligacao.rechamada_por,
    pode_rechamar: estado.pode_rechamar,
    pode_inserir_manual: estado.pode_inserir_manual,
    vagas_restantes: estado.vagas_restantes,
    pontos_coleta: pontos,
    equipamento: chamada.equipamento ?? null,
    peso_total_kg: chamada.peso_total_kg === null ? null : Number(chamada.peso_total_kg),
    valor_por_caminhao: chamada.valor_por_caminhao === null || chamada.valor_por_caminhao === undefined
      ? null : Number(chamada.valor_por_caminhao),
    peso_atribuido_kg: pesoAtribuidoKg,
    peso_restante_kg: pontos.length
      ? arredondar2(Math.max(0, Number(chamada.peso_total_kg) - pesoAtribuidoKg))
      : null,
    confirmados,
    pendentes,
    recusadas,
    status_efetivo: statusEfetivo,
    encerrada_sem_motoristas: encerradaSemMotoristas,
    motivo_encerramento: encerradaSemMotoristas ? 'sem_motoristas_recusa' : null,
    ofertas: ofertasNormalizadas,
  };
}

// Aviso ao gestor da expiração (Frente O, 2026-12-19): centralizado no
// claim de expirarChamadasVencidas para cobrir job one-shot E expiração
// preguiçosa (listar/minhasOfertas/replay) com um caminho só — quem vence
// o CAS 'aberta'→'expirada' avisa; reexecução não encontra 'aberta'
// vencida e a corrida residual cai no dedupe_key único por usuário.
// Best-effort: falha aqui nunca derruba a expiração nem a listagem.
// Autor NÃO excluído de propósito: o autor do evento é o tempo/job, não o
// gestor que criou a chamada — excluí-lo (created_by) deixaria empresa de
// gestor único sem aviso nenhum. Mesma permissão/unidade do aviso de
// aceite. Sem redistribuição automática (decisão do Jordão 2026-12-19):
// o gestor abre uma nova chamada para as vagas restantes.
async function notificarExpiracoesGestor(supabase, chamadasExpiradas) {
  let confirmadosPorChamada;
  try {
    const { data: aceitas, error } = await supabase
      .from('freight_call_offers')
      .select('call_id')
      .eq('status', 'aceita')
      .in('call_id', chamadasExpiradas.map((c) => c.id));
    if (error) throw error;
    confirmadosPorChamada = new Map();
    for (const oferta of aceitas || []) {
      confirmadosPorChamada.set(oferta.call_id, (confirmadosPorChamada.get(oferta.call_id) || 0) + 1);
    }
  } catch (erro) {
    console.error('[freight-calls:aviso-expiracao]', erro?.message || erro);
    return;
  }
  for (const chamada of chamadasExpiradas) {
    const confirmados = confirmadosPorChamada.get(chamada.id) || 0;
    const necessarios = Number(chamada.caminhoes_necessarios) || 1;
    try {
      // Aguardado (não fire-and-forget): no job one-shot o processo sai
      // logo depois e um aviso pendente morreria com ele.
      await notificacaoService.criarParaEmpresa(chamada.empresa_id, {
        tipo: 'freight_call_expirada',
        titulo: confirmados
          ? 'Chamada de frete expirou parcialmente'
          : 'Chamada de frete expirou sem motoristas',
        mensagem: `A chamada de ${chamada.origem} para ${chamada.destino} expirou com ${confirmados}/${necessarios} caminhões confirmados. Abra uma nova chamada para as vagas restantes.`,
        entidade_id: chamada.id,
        entidade_tipo: 'freight_call',
        dedupe_key: `freight_call_expirada:${chamada.id}`,
      }, {
        permissao: 'freight.create',
        unidade_operacional_id: chamada.unidade_operacional_id || null,
      });
    } catch (erro) {
      console.error('[freight-calls:aviso-expiracao]', erro?.message || erro);
    }
  }
}


// Aviso ao gestor do fechamento sem_motoristas (Frente R, 2026-12-19):
// quem fecha avisa — RPC 133 (decisao recusada+sem_motoristas), CAS do
// backend pré-133 ou condição derivada no 23514. dedupe_key por chamada é
// a segunda trava contra corrida/repetição. Autor NÃO excluído: o autor é
// a recusa total, não o gestor criador. Sem redistribuição automática.
async function notificarSemMotoristasGestor(chamada, confirmados, necessarios) {
  try {
    await notificacaoService.criarParaEmpresa(chamada.empresa_id, {
      tipo: 'freight_call_sem_motoristas',
      titulo: confirmados
        ? 'Chamada de frete encerrou parcialmente'
        : 'Chamada de frete encerrou sem motoristas',
      mensagem: `Todos os motoristas chamados recusaram a chamada de ${chamada.origem} para ${chamada.destino} (${confirmados}/${necessarios} caminhões confirmados). Abra uma nova chamada para as vagas restantes.`,
      entidade_id: chamada.id,
      entidade_tipo: 'freight_call',
      dedupe_key: `freight_call_sem_motoristas:${chamada.id}`,
    }, {
      permissao: 'freight.create',
      unidade_operacional_id: chamada.unidade_operacional_id || null,
    });
  } catch (erro) {
    console.error('[freight-calls:aviso-sem-motoristas]', erro?.message || erro);
  }
}

// Expiração de chamada 'aberta' vencida → 'expirada' e ofertas pendentes →
// 'expirada'. Roda preguiçosamente nas listagens/replay e pelo job one-shot
// jobs/expirarChamadasFrete.js (cron externo; sem registro no Railway, só a
// preguiçosa converge o estado — mas já com aviso ao gestor). UPDATEs
// condicionais — se um aceite concorrente preencher a chamada no meio, o
// WHERE status='aberta' não casa mais e nada é sobrescrito. Retorna os ids
// efetivamente expirados por esta execução (o claim que dispara o aviso).
// Escopo obrigatório (defeito A2/Frente G): com empresaId, só expira chamadas
// dessa empresa (listar/replay do gestor nunca escreve em outra empresa);
// sem empresaId, só os callIds explícitos (minhasOfertas do motorista, que
// pode ter oferta externa de outra chamadora). Sem nenhum dos dois, nada é
// expirado — nunca uma varredura global cross-tenant.
async function expirarChamadasVencidas(supabase, empresaId, callIds = null) {
  const idsEscopo = Array.isArray(callIds) && callIds.length ? callIds : null;
  if (!empresaId && !idsEscopo) return [];
  let query = supabase
    .from('freight_calls')
    .select('id, empresa_id, origem, destino, caminhoes_necessarios, unidade_operacional_id, created_by')
    .eq('status', 'aberta')
    .lte('expires_at', new Date().toISOString());
  if (empresaId) query = query.eq('empresa_id', empresaId);
  if (idsEscopo) query = query.in('id', idsEscopo);
  const { data: vencidas, error } = await query;
  throwDb(error, 'expirar chamadas vencidas');
  const ids = (vencidas || []).map((c) => c.id);
  if (!ids.length) return [];

  let updateChamadas = supabase
    .from('freight_calls')
    .update({ status: 'expirada' })
    .eq('status', 'aberta')
    .in('id', ids);
  if (empresaId) updateChamadas = updateChamadas.eq('empresa_id', empresaId);
  const { data: expiradas, error: updateError } = await updateChamadas.select('id');
  throwDb(updateError, 'expirar chamadas vencidas');
  const expiradasIds = (expiradas || []).map((c) => c.id);
  if (expiradasIds.length) {
    let updateOfertas = supabase
      .from('freight_call_offers')
      .update({ status: 'expirada', responded_at: new Date().toISOString() })
      .eq('status', 'pendente')
      .in('call_id', expiradasIds);
    // oferta.empresa_id é a empresa chamadora (inclusive p/ externo).
    if (empresaId) updateOfertas = updateOfertas.eq('empresa_id', empresaId);
    const { error: ofertasError } = await updateOfertas;
    throwDb(ofertasError, 'expirar ofertas vencidas');
    // Só os ids que ESTA execução expirou (claim CAS) geram aviso.
    const expiradasSet = new Set(expiradasIds);
    await notificarExpiracoesGestor(
      supabase,
      (vencidas || []).filter((c) => expiradasSet.has(c.id)),
    );
  }
  return expiradasIds;
}

// ---------------------------------------------------------------------------
// Criar chamada
// ---------------------------------------------------------------------------

function textoObrigatorio(valor, campo, rotulo) {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  if (texto.length < 2) {
    throw new FreightCallError(`${rotulo} é obrigatório(a).`, { status: 422, code: `${campo}_obrigatorio` });
  }
  return texto.slice(0, 300);
}

async function criarChamada(supabase, {
  empresaId,
  user,
  origem,
  destino,
  cargaDescricao = null,
  observacaoLancamento = null,
  clienteContratante = null,
  pesoTotalKg,
  pontosColeta = null,
  equipamento = null,
  exigirEquipamento = false,
  valorPorCaminhao = null,
  modalidadeValor = 'valor_fixo_caminhao',
  valorUnitario = null,
  escopoMotoristas = 'frota_propria',
  origemLatitude = null,
  origemLongitude = null,
  validadeMinutos = VALIDADE_PADRAO_MINUTOS,
  clientRequestId = null,
  motoristaIds = null,
  somenteDisponiveis = true, // compatibilidade: aceito e ignorado
  incluirEmViagem = false,
  capacidadeMinimaKg = null,
  distanciaMaximaKm = null,
  motoristasExcluidosIds = null,
  unidadeOperacionalId = null,
  aprovacaoStatus = 'nao_exigida',
  aprovacaoSolicitadaPor = null,
  aprovacaoDecididaPor = null,
  aprovacaoDecididaEm = null,
  tentativaNumero = null,
  chamadaAnteriorId = null,
  rechamadaPor = null,
  resultadoAnterior = null,
} = {}) {
  const origemTexto = textoObrigatorio(origem, 'origem', 'Origem');
  const destinoTexto = textoObrigatorio(destino, 'destino', 'Destino');
  // Com pontos de coleta, o peso total é a soma dos pontos (divergência com
  // peso_total_kg informado é 422); sem pontos, peso informado como antes.
  const { pontos, pesoTotalKg: peso } = normalizarPontosColeta(pontosColeta, pesoTotalKg);
  const equipamentoPedido = textoEquipamento(equipamento);
  const exigir = exigirEquipamento === true && !!equipamentoPedido;
  const modalidade = normalizarModalidadeValor(modalidadeValor);
  const escopo = normalizarEscopoMotoristas(escopoMotoristas);
  const latOrigem = coordenada(origemLatitude,-90,90,'origem_latitude');
  const lngOrigem = coordenada(origemLongitude,-180,180,'origem_longitude');
  let valor = null;
  const valorInformado = valorUnitario ?? valorPorCaminhao;
  if (valorInformado !== null && valorInformado !== undefined && valorInformado !== '') {
    valor = Number(valorInformado);
    if (!Number.isFinite(valor) || valor < 0) {
      throw new FreightCallError('Valor da chamada inválido.', { status: 422, code: 'valor_chamada_invalido' });
    }
  }
  const validade = Number(validadeMinutos ?? VALIDADE_PADRAO_MINUTOS);
  if (!Number.isFinite(validade) || validade < 1 || validade > VALIDADE_MAXIMA_MINUTOS) {
    throw new FreightCallError(`Validade da chamada deve ser de 1 a ${VALIDADE_MAXIMA_MINUTOS} minutos.`, {
      status: 422, code: 'validade_invalida',
    });
  }
  const createdBy = user?.uid || user?.id || null;
  if (!createdBy) {
    throw new FreightCallError('Ator obrigatório para criar a chamada.', { status: 401, code: 'ator_obrigatorio' });
  }

  // Idempotência: replay do mesmo client_request_id devolve a chamada já
  // criada (com ofertas), sem recriar nem renotificar.
  if (clientRequestId) {
    const { data: existente, error } = await supabase
      .from('freight_calls')
      .select('*')
      .eq('empresa_id', empresaId)
      .eq('client_request_id', clientRequestId)
      .maybeSingle();
    throwDb(error, 'conferir a requisição repetida');
    if (existente) {
      await expirarChamadasVencidas(supabase, empresaId, [existente.id]);
      const chamada = await buscarChamada(supabase, empresaId, existente.id);
      const ofertas = await buscarOfertasDaChamada(supabase, empresaId, existente.id);
      return { ...resumirChamada(chamada, ofertas), replay: true, exigir_equipamento: exigir, estimativa_sem_capacidade: false };
    }
  }

  // Destinatários: todos os elegíveis agora pelas regras do sistema
  // (aprovados e ativos, fora de viagem salvo incluirEmViagem, respeitando
  // disponibilidade). Seleção manual do gestor é recusada (anti-fraude).
  let excluidos = [];
  if (Array.isArray(motoristaIds) && motoristaIds.length) {
    throw new FreightCallError('Seleção manual de motoristas não é permitida: a elegibilidade é definida pelas regras do sistema.', { status: 422, code: 'selecao_manual_nao_permitida' });
  }
  let destinatarios = await listarCandidatos(supabase, {
    empresaId, somenteDisponiveis, incluirEmViagem, escopoMotoristas: escopo, origemLatitude: latOrigem, origemLongitude: lngOrigem,
  });
  const schema139Pendente = destinatarios.some((c) => c.schema_139_pendente === true);
  // Equipamento exigido filtra os destinatários (nunca chama carreta
  // incompatível em silêncio); os incompatíveis entram em excluidos para o
  // gestor ver quem ficou fora. Preferencial não filtra: só ordena
  // compatíveis primeiro no cálculo.
  if (exigir) {
    const filtro = filtrarEquipamentoExigido(destinatarios, equipamentoPedido);
    destinatarios = filtro.compativeis;
    excluidos = [...excluidos, ...filtro.excluidos];
  }
  const escolha = aplicarFiltrosEscolha(destinatarios, {
    capacidadeMinimaKg, distanciaMaximaKm, motoristasExcluidosIds,
  });
  // Capacidade desconhecida NÃO inelegibiliza: abre com estimativa
  // (estimativa_sem_capacidade) e o aceite materializa pelo peso total.
  destinatarios = escolha.filtrados;
  excluidos = [
    ...excluidos,
    ...escolha.excluidos.manual,
    ...escolha.excluidos.capacidade_minima,
    ...escolha.excluidos.distancia_maxima,
  ];
  if (!destinatarios.length && aprovacaoStatus !== 'aguardando') {
    throw new FreightCallError(
      exigir
        ? `Nenhum motorista aprovado e ativo com o equipamento exigido (${equipamentoPedido}) para receber a chamada agora. Confira o tipo de carreta no cadastro da carreta/ativo da frota vinculado ao motorista.`
        : 'Nenhum motorista aprovado e ativo para receber a chamada agora. Confira o cadastro e a aprovação dos motoristas da empresa (e se estão em viagem).',
      {
        status: 422,
        code: 'sem_motoristas_disponiveis',
        details: { excluidos, equipamento: equipamentoPedido, exigir_equipamento: exigir },
      },
    );
  }

  const calculo = calcularCaminhoes(peso, destinatarios, { equipamento: equipamentoPedido, ordenarProximidade: escopo !== 'frota_propria' });
  // Sem nenhuma capacidade conhecida o cálculo devolve null; a chamada abre
  // com 1 vaga e a flag avisa o gestor (ver regra 4 de calcularCaminhoes).
  const caminhoesNecessarios = calculo.caminhoes_necessarios ?? (aprovacaoStatus === 'aguardando' ? Math.max(1, Math.ceil(peso / 50000)) : 1);
  const expiresAt = new Date(Date.now() + validade * 60 * 1000).toISOString();

  // Pré-migration 132: o backend novo grava colunas que ainda não existem.
  // Chamada representável no schema antigo (valor fixo + frota própria) é
  // regravada sem as colunas da 132 — o fluxo que já funcionava não pode
  // quebrar porque o deploy chegou antes da migration. Valor por tonelada
  // ou autônomo externo NÃO degrada em silêncio (mudaria valor/visibilidade):
  // responde 503 nomeando a 132.
  const representavelPre132 = modalidade === 'valor_fixo_caminhao' && escopo === 'frota_propria';
  let schema132Pendente = false;
  const linhaChamada = {
    empresa_id: empresaId,
    unidade_operacional_id: unidadeOperacionalId || null,
    origem: origemTexto,
    destino: destinoTexto,
    carga_descricao: cargaDescricao ? String(cargaDescricao).trim().slice(0, 500) : null,
    ...(observacaoLancamento && String(observacaoLancamento).trim()
      ? { observacao_lancamento: String(observacaoLancamento).trim().slice(0, 1000) } : {}),
    ...(clienteContratante && String(clienteContratante).trim()
      ? { cliente_contratante: String(clienteContratante).trim().slice(0, 300) } : {}),
    pontos_coleta: pontos,
    equipamento: equipamentoPedido,
    peso_total_kg: peso,
    valor_por_caminhao: modalidade === 'valor_fixo_caminhao' ? valor : null,
    modalidade_valor: modalidade,
    valor_unitario: valor,
    escopo_motoristas: escopo,
    origem_latitude: latOrigem,
    origem_longitude: lngOrigem,
    caminhoes_necessarios: caminhoesNecessarios,
    status: aprovacaoStatus === 'aguardando' ? 'aguardando_aprovacao' : 'aberta',
    // Gravado sempre (não só com aprovação): o aceite precisa saber se o
    // gestor dispensou a pausa em viagem desta chamada. Pré-140 a coluna
    // sai no laço de colunas opcionais abaixo.
    aprovacao_incluir_em_viagem: incluirEmViagem === true,
    ...(aprovacaoStatus && aprovacaoStatus !== 'nao_exigida' ? {
      aprovacao_status: aprovacaoStatus,
      aprovacao_solicitada_por: aprovacaoSolicitadaPor || createdBy,
      aprovacao_exigir_equipamento: exigir,
      aprovacao_validade_minutos: validade,
      aprovacao_capacidade_minima_kg: capacidadeMinimaKg ?? null,
      aprovacao_distancia_maxima_km: distanciaMaximaKm ?? null,
      aprovacao_motoristas_excluidos_ids: Array.isArray(motoristasExcluidosIds) ? motoristasExcluidosIds : [],
      ...(aprovacaoStatus === 'aprovada' ? {
        aprovacao_decidida_por: aprovacaoDecididaPor || aprovacaoSolicitadaPor || createdBy,
        aprovacao_decidida_em: aprovacaoDecididaEm || new Date().toISOString(),
      } : {}),
    } : {}),
    expires_at: expiresAt,
    client_request_id: clientRequestId || null,
    created_by: createdBy,
    // Ligação da re-chamada (migration 145; sem ela, o marcador na
    // observação carrega o mesmo registro e a gravação reduz abaixo).
    ...(tentativaNumero ? { tentativa_numero: tentativaNumero } : {}),
    ...(chamadaAnteriorId ? { chamada_anterior_id: chamadaAnteriorId } : {}),
    ...(rechamadaPor ? { rechamada_por: rechamadaPor } : {}),
    ...(resultadoAnterior ? { resultado_anterior: resultadoAnterior } : {}),
  };
  let { data: chamada, error: chamadaError } = await supabase
    .from('freight_calls')
    .insert(linhaChamada)
    .select('*')
    .single();
  // Migrations 142/143/145 ainda não aplicadas: chamada segue sem as
  // colunas opcionais ausentes (observação/cliente/ligação da re-chamada),
  // removendo uma de cada vez conforme o erro nomeia a coluna.
  {
    let linhaAtual = linhaChamada;
    for (let tentativaColuna = 0; tentativaColuna < 8 && chamadaError; tentativaColuna += 1) {
      const colunaAusente = ['cliente_contratante', 'observacao_lancamento',
        'aprovacao_incluir_em_viagem',
        'tentativa_numero', 'chamada_anterior_id', 'rechamada_por', 'resultado_anterior']
        .find((coluna) => linhaAtual[coluna] !== undefined
          && (chamadaError.code === 'PGRST204' || chamadaError.code === '42703')
          && new RegExp(coluna).test(chamadaError.message || ''));
      if (!colunaAusente) break;
      linhaAtual = semColunas(linhaAtual, [colunaAusente]);
      ({ data: chamada, error: chamadaError } = await supabase
        .from('freight_calls').insert(linhaAtual).select('*').single());
    }
  }
  if (chamadaError && linhaChamada.aprovacao_status && ehSchemaAprovacaoAusente(chamadaError)) {
    const schemaError = new AprovacaoSchemaError();
    throw new FreightCallError(schemaError.message, { status: schemaError.status, code: schemaError.code });
  }
  if (chamadaError && ehColuna132Ausente(chamadaError)) {
    logarErroDb(chamadaError, 'criar a chamada de frete (migration 132 pendente)');
    if (!representavelPre132) throw erroSchema132Ausente();
    schema132Pendente = true;
    ({ data: chamada, error: chamadaError } = await supabase
      .from('freight_calls')
      .insert(semColunas(linhaChamada, COLUNAS_132_CHAMADA))
      .select('*')
      .single());
  }
  if (chamadaError) {
    // Corrida de idempotência: outro request com o mesmo client_request_id
    // venceu o insert; devolve a chamada dele como replay.
    if (clientRequestId && chamadaError.code === '23505') {
      const { data: existente } = await supabase
        .from('freight_calls')
        .select('*')
        .eq('empresa_id', empresaId)
        .eq('client_request_id', clientRequestId)
        .maybeSingle();
      if (existente) {
        const ofertas = await buscarOfertasDaChamada(supabase, empresaId, existente.id);
        return { ...resumirChamada(existente, ofertas), replay: true, exigir_equipamento: exigir, estimativa_sem_capacidade: false };
      }
    }
    throwDb(chamadaError, 'criar a chamada de frete');
  }

  if (aprovacaoStatus === 'aguardando') {
    // Sem ofertas e sem tocar motorista: só o gestor é avisado. Ofertas
    // nascem em despacharChamadaAprovada, após a aprovação.
    notificacaoService.notificarAprovacaoSolicitada({
      empresa_id: empresaId, origem: origemTexto, destino: destinoTexto,
      entidade_tipo: 'chamada_frete', entidade_id: chamada.id, actorId: createdBy,
      unidade_operacional_id: unidadeOperacionalId || null,
    }).catch((e) => console.warn('[freight-calls] notificarAprovacaoSolicitada falhou:', e?.message || e));
    // Início do fio de e-mail do frete (registro): quem lançou recebe o
    // primeiro e-mail; aprovação/aceite respondem no mesmo fio.
    freteEmailFio.emailsDeUsuarios(supabase, [createdBy]).then((destinatarios) =>
      freteEmailFio.enviarPassoFrete({
        supabase, empresaId, entidadeTipo: 'chamada_frete', entidadeId: chamada.id,
        origem: origemTexto, destino: destinoTexto, passo: 'lancamento', primeiro: true,
        titulo: 'Frete lançado e aguardando aprovação do gestor.',
        detalhes: [`Rota: ${origemTexto} → ${destinoTexto}`,
          chamada.cliente_contratante ? `Cliente/embarcador: ${chamada.cliente_contratante}` : null,
          chamada.observacao_lancamento ? `Observação do Comercial: ${chamada.observacao_lancamento}` : null],
        destinatarios,
      })).catch(() => {});
    publicarRealtime(chamada, 'freight_call.aguardando_aprovacao');
    return {
      ...resumirChamada(chamada, []),
      replay: false,
      exigir_equipamento: exigir,
      estimativa_sem_capacidade: calculo.estimativa_sem_capacidade,
      capacidade_disponivel_kg: calculo.capacidade_disponivel_kg,
      suficiente: calculo.suficiente,
      excluidos,
      aprovacao_status: 'aguardando',
      schema_132_pendente: schema132Pendente,
      schema_139_pendente: schema139Pendente,
    };
  }

  const linhasOfertas = destinatarios.map((c) => ({
    empresa_id: empresaId,
    motorista_empresa_id: c.empresa_id,
    distancia_origem_km: c.distancia_origem_km ?? null,
    ...remuneracaoOferta({modalidadeValor:modalidade,valorUnitario:valor,pesoTotalKg:peso,candidato:c,empresaChamadoraId:empresaId}),
    call_id: chamada.id,
    motorista_id: c.motorista_id,
    asset_id: c.asset_id || null,
    composition_id: c.composition_id || null,
    capacidade_kg: c.capacidade_kg,
    // Snapshot do equipamento do candidato no momento da chamada.
    equipamento: c.equipamento || null,
    fracoes: [],
    status: 'pendente',
  }));
  let { data: ofertas, error: ofertasError } = await supabase
    .from('freight_call_offers')
    .insert(schema132Pendente
      ? linhasOfertas.map((linha) => semColunas(linha, COLUNAS_132_OFERTA))
      : linhasOfertas)
    .select('*');
  if (ofertasError && !schema132Pendente && ehColuna132Ausente(ofertasError)) {
    // 132 aplicada pela metade (chamada tem as colunas, oferta não).
    logarErroDb(ofertasError, 'criar as ofertas da chamada (migration 132 pendente)');
    if (representavelPre132) {
      schema132Pendente = true;
      ({ data: ofertas, error: ofertasError } = await supabase
        .from('freight_call_offers')
        .insert(linhasOfertas.map((linha) => semColunas(linha, COLUNAS_132_OFERTA)))
        .select('*'));
    }
  }
  if (ofertasError) {
    // Compensação: chamada sem ofertas é lixo operacional; remove e reporta.
    try {
      await supabase.from('freight_calls').delete().eq('id', chamada.id).eq('empresa_id', empresaId);
    } catch { /* expira sozinha se a compensação falhar */ }
    throwDb(ofertasError, 'criar as ofertas da chamada');
  }

  const selecionados = calculo.candidatos.filter((c) => c.selecionado_no_calculo === true);
  const { distribuicao_sugerida: distribuicaoSugerida, peso_nao_distribuido_kg: pesoNaoDistribuidoKg } =
    distribuirFracoes(pontos, selecionados, calculo.caminhoes_necessarios, peso);
  const resultado = {
    filtros_escolha: escolha.filtros,
    excluidos_filtros: escolha.excluidos,
    ...resumirChamada(chamada, ofertas || []),
    replay: false,
    exigir_equipamento: exigir,
    estimativa_sem_capacidade: calculo.estimativa_sem_capacidade,
    capacidade_disponivel_kg: calculo.capacidade_disponivel_kg,
    capacidade_selecionada_kg: calculo.capacidade_selecionada_kg,
    suficiente: calculo.suficiente,
    distribuicao_sugerida: distribuicaoSugerida,
    peso_nao_distribuido_kg: pesoNaoDistribuidoKg,
    excluidos,
    // true = gravada sem as colunas da migration 132 (ainda pendente);
    // o gestor vê que valor/comissão da oferta só existem após a 132.
    schema_132_pendente: schema132Pendente,
    // true = distribuição sem conferir descansando/férias/horário (139
    // pendente, sem preferência persistida) — o gestor vê, não é sucesso
    // simulado de disponibilidade.
    schema_139_pendente: schema139Pendente,
  };
  publicarRealtime(chamada, 'freight_call.created');
  for (const oferta of ofertas || []) notificarMotoristaOferta(oferta, chamada);
  return resultado;
}

// ---------------------------------------------------------------------------
// Despacho após aprovação do gestor: ofertas nascem só aqui. Claim atômico
// aguardando_aprovacao -> aberta; sem motorista elegível agora, volta para
// aguardando (gestor tenta de novo) e responde 422 nomeando a causa.
// ---------------------------------------------------------------------------
async function despacharChamadaAprovada(supabase, { empresaId, callId, user } = {}) {
  const chamada = await buscarChamada(supabase, empresaId, callId);
  if (!chamada) throw new FreightCallError('Chamada não encontrada.', { status: 404, code: 'chamada_nao_encontrada' });
  if (chamada.aprovacao_status !== 'aguardando' || chamada.status !== 'aguardando_aprovacao') {
    throw new FreightCallError('Esta chamada não está aguardando aprovação.', { status: 409, code: 'chamada_nao_aguardando' });
  }
  const modalidade = normalizarModalidadeValor(chamada.modalidade_valor);
  const escopo = normalizarEscopoMotoristas(chamada.escopo_motoristas);
  const valor = chamada.valor_unitario ?? chamada.valor_por_caminhao ?? null;
  const peso = Number(chamada.peso_total_kg);
  const equipamentoPedido = textoEquipamento(chamada.equipamento);
  const exigir = chamada.aprovacao_exigir_equipamento === true && !!equipamentoPedido;
  let destinatarios = await listarCandidatos(supabase, {
    empresaId,
    incluirEmViagem: chamada.aprovacao_incluir_em_viagem === true,
    escopoMotoristas: escopo,
    origemLatitude: chamada.origem_latitude ?? null,
    origemLongitude: chamada.origem_longitude ?? null,
  });
  let excluidos = [];
  if (exigir) {
    const filtro = filtrarEquipamentoExigido(destinatarios, equipamentoPedido);
    destinatarios = filtro.compativeis;
    excluidos = [...excluidos, ...filtro.excluidos];
  }
  const escolha = aplicarFiltrosEscolha(destinatarios, {
    capacidadeMinimaKg: chamada.aprovacao_capacidade_minima_kg ?? null,
    distanciaMaximaKm: chamada.aprovacao_distancia_maxima_km ?? null,
    motoristasExcluidosIds: Array.isArray(chamada.aprovacao_motoristas_excluidos_ids)
      ? chamada.aprovacao_motoristas_excluidos_ids : null,
  });
  destinatarios = escolha.filtrados;
  if (!destinatarios.length) {
    throw new FreightCallError(
      'Aprovada, mas nenhum motorista aprovado e ativo para receber a chamada agora. A chamada segue aguardando; tente aprovar novamente quando houver motorista disponível.',
      { status: 422, code: 'sem_motoristas_disponiveis', details: { excluidos } },
    );
  }
  const calculo = calcularCaminhoes(peso, destinatarios, { equipamento: equipamentoPedido, ordenarProximidade: escopo !== 'frota_propria' });
  const validade = Number(chamada.aprovacao_validade_minutos) || VALIDADE_PADRAO_MINUTOS;
  const decididaPor = user?.uid || user?.id || null;
  const { data: aberta, error: claimError } = await supabase
    .from('freight_calls')
    .update({
      status: 'aberta',
      aprovacao_status: 'aprovada',
      aprovacao_decidida_por: decididaPor,
      aprovacao_decidida_em: new Date().toISOString(),
      caminhoes_necessarios: calculo.caminhoes_necessarios ?? chamada.caminhoes_necessarios ?? 1,
      expires_at: new Date(Date.now() + validade * 60 * 1000).toISOString(),
    })
    .eq('id', callId).eq('empresa_id', empresaId)
    .eq('status', 'aguardando_aprovacao').eq('aprovacao_status', 'aguardando')
    .select('*').maybeSingle();
  throwDb(claimError, 'aprovar a chamada de frete');
  if (!aberta) {
    throw new FreightCallError('Esta chamada já foi decidida por outro gestor.', { status: 409, code: 'chamada_ja_decidida' });
  }
  const linhasOfertas = destinatarios.map((c) => ({
    empresa_id: empresaId,
    motorista_empresa_id: c.empresa_id,
    distancia_origem_km: c.distancia_origem_km ?? null,
    ...remuneracaoOferta({ modalidadeValor: modalidade, valorUnitario: valor, pesoTotalKg: peso, candidato: c, empresaChamadoraId: empresaId }),
    call_id: aberta.id,
    motorista_id: c.motorista_id,
    asset_id: c.asset_id || null,
    composition_id: c.composition_id || null,
    capacidade_kg: c.capacidade_kg,
    equipamento: c.equipamento || null,
    fracoes: [],
    status: 'pendente',
  }));
  let { data: ofertas, error: ofertasError } = await supabase
    .from('freight_call_offers').insert(linhasOfertas).select('*');
  if (ofertasError && ehColuna132Ausente(ofertasError)
      && modalidade === 'valor_fixo_caminhao' && escopo === 'frota_propria') {
    ({ data: ofertas, error: ofertasError } = await supabase
      .from('freight_call_offers')
      .insert(linhasOfertas.map((linha) => semColunas(linha, COLUNAS_132_OFERTA)))
      .select('*'));
  }
  if (ofertasError) {
    // Reverte para aguardando: aprovação sem ofertas não pode virar chamada
    // aberta vazia nem perder o lançamento do Comercial.
    try {
      await supabase.from('freight_calls')
        .update({ status: 'aguardando_aprovacao', aprovacao_status: 'aguardando', aprovacao_decidida_por: null, aprovacao_decidida_em: null })
        .eq('id', callId).eq('empresa_id', empresaId);
    } catch { /* gestor vê o erro e pode tentar de novo */ }
    throwDb(ofertasError, 'criar as ofertas da chamada aprovada');
  }
  publicarRealtime(aberta, 'freight_call.created');
  for (const oferta of ofertas || []) notificarMotoristaOferta(oferta, aberta);
  return { ...resumirChamada(aberta, ofertas || []), aprovacao_status: 'aprovada' };
}

// ---------------------------------------------------------------------------
// Listar chamadas (gestor)
// ---------------------------------------------------------------------------

async function listarChamadas(supabase, { empresaId, status = null, limit = 100 } = {}) {
  await expirarChamadasVencidas(supabase, empresaId);
  // Um card por cadeia: o limit é de CARDS (cadeias), não de tentativas.
  // Busca janela maior de linhas, agrupa e só então corta — senão as
  // tentativas 2/3/4 da mesma operação ocupavam a lista e empurravam
  // outras operações para fora das "recentes".
  const limiteCards = Math.min(Math.max(Number(limit) || 100, 1), 200);
  let query = supabase
    .from('freight_calls')
    .select('*')
    .eq('empresa_id', empresaId)
    .order('created_at', { ascending: false })
    .limit(Math.min(200, Math.max(limiteCards, limiteCards * 2)));
  if (status && STATUS_CHAMADA.includes(status)) query = query.eq('status', status);
  const { data: chamadas, error } = await query;
  throwDb(error, 'listar as chamadas de frete');
  if (!chamadas?.length) return [];

  // Anteriores fora da janela (ou fora do filtro de status) entram só
  // para o histórico/auditoria do card único — nunca como card próprio
  // e nunca de outra empresa. Best-effort: falhar aqui mantém a
  // listagem com histórico parcial (total_tentativas ainda vem do
  // tentativa_numero da vigente), não derruba as recentes.
  const conhecidas = new Map(chamadas.map((c) => [c.id, c]));
  for (let rodada = 0; rodada < 20 && conhecidas.size < 400; rodada += 1) {
    const faltantes = [...new Set([...conhecidas.values()]
      .map((c) => rechamadaManual.ligacaoDaChamada(c).chamada_anterior_id)
      .filter((id) => id && !conhecidas.has(id)))];
    if (!faltantes.length) break;
    const { data: anteriores, error: anterioresError } = await supabase
      .from('freight_calls')
      .select('*')
      .eq('empresa_id', empresaId)
      .in('id', faltantes.slice(0, 200));
    if (anterioresError || !anteriores?.length) break;
    for (const anterior of anteriores) conhecidas.set(anterior.id, anterior);
  }
  const todas = [...conhecidas.values()];

  const { data: ofertas, error: ofertasError } = await supabase
    .from('freight_call_offers')
    .select('*')
    .eq('empresa_id', empresaId)
    .in('call_id', todas.map((c) => c.id))
    .order('created_at', { ascending: true });
  throwDb(ofertasError, 'listar as ofertas das chamadas');
  const ofertasPorChamada = new Map();
  for (const oferta of ofertas || []) {
    if (!ofertasPorChamada.has(oferta.call_id)) ofertasPorChamada.set(oferta.call_id, []);
    ofertasPorChamada.get(oferta.call_id).push(oferta);
  }
  // Quem recusou/aguarda: nome do motorista (usuarios.id == motoristas.id).
  // Auxiliar de exibição — falha aqui não derruba a listagem (nome null).
  const motoristaIds = [...new Set((ofertas || []).map((o) => o.motorista_id).filter(Boolean))];
  const nomesPorMotorista = new Map();
  if (motoristaIds.length) {
    const { data: usuarios, error: usuariosError } = await supabase
      .from('usuarios').select('id, nome').in('id', motoristaIds);
    if (!usuariosError) {
      for (const u of usuarios || []) if (u.nome) nomesPorMotorista.set(u.id, u.nome);
    }
  }
  const porId = Object.fromEntries(todas.map((c) => [c.id, {
    chamada: c, ofertas: ofertasPorChamada.get(c.id) || [],
  }]));
  const resumidas = chamadas.map((chamada) => {
    const cadeia = rechamadaManual.cadeiaTentativas(chamada.id, porId);
    const expiradasSemResposta = rechamadaManual.contarExpiradasSemResposta(cadeia);
    return {
      ...resumirChamada(chamada, ofertasPorChamada.get(chamada.id) || [], nomesPorMotorista),
      tentativas_expiradas_sem_resposta: expiradasSemResposta,
      historico_tentativas: cadeia,
    };
  });
  // Estado, contadores, ofertas e ações (pode_rechamar/pode_inserir_manual/
  // cancelar) são os da tentativa vigente; as anteriores ficam no
  // historico_tentativas/total_tentativas do mesmo card.
  return rechamadaManual.agruparCadeiasChamadas(resumidas).slice(0, limiteCards);
}

// ---------------------------------------------------------------------------
// Cancelar (gestor) — UPDATE condicional; a RPC de aceite serializa a corrida
// ---------------------------------------------------------------------------

async function cancelarChamada(supabase, { empresaId, callId, user } = {}) {
  const chamada = await buscarChamada(supabase, empresaId, callId);
  if (!chamada) {
    throw new FreightCallError('Chamada de frete não encontrada.', { status: 404, code: 'chamada_nao_encontrada' });
  }
  if (chamada.status === 'cancelada') {
    const ofertas = await buscarOfertasDaChamada(supabase, empresaId, callId);
    return { ...resumirChamada(chamada, ofertas), replay: true };
  }
  if (chamada.status !== 'aberta') {
    throw new FreightCallError(
      chamada.status === 'preenchida'
        ? 'Esta chamada já foi preenchida e não pode ser cancelada.'
        : chamada.status === 'sem_motoristas'
          ? 'Esta chamada já encerrou sem motoristas e não pode ser cancelada.'
          : 'Esta chamada já expirou e não pode ser cancelada.',
      { status: 409, code: 'chamada_nao_cancelavel', details: { chamada_status: chamada.status } },
    );
  }

  const { data: atualizadas, error } = await supabase
    .from('freight_calls')
    .update({ status: 'cancelada' })
    .eq('empresa_id', empresaId)
    .eq('id', callId)
    .eq('status', 'aberta')
    .select('*');
  throwDb(error, 'cancelar a chamada de frete');
  if (!atualizadas?.length) {
    // Um aceite preencheu a chamada entre a leitura e o update.
    const atual = await buscarChamada(supabase, empresaId, callId);
    throw new FreightCallError('Esta chamada não está mais aberta e não pode ser cancelada.', {
      status: 409, code: 'chamada_nao_cancelavel', details: { chamada_status: atual?.status || null },
    });
  }

  const { data: canceladas, error: ofertasError } = await supabase
    .from('freight_call_offers')
    .update({ status: 'cancelada', responded_at: new Date().toISOString() })
    .eq('empresa_id', empresaId)
    .eq('call_id', callId)
    .eq('status', 'pendente')
    .select('*');
  throwDb(ofertasError, 'cancelar as ofertas da chamada');

  const ofertas = await buscarOfertasDaChamada(supabase, empresaId, callId);
  const resultado = resumirChamada(atualizadas[0], ofertas);
  publicarRealtime(atualizadas[0], 'freight_call.cancelled');
  for (const oferta of canceladas || []) {
    try {
      notificacaoService.criarParaUsuario(oferta.motorista_id, {
        empresa_id: empresaId,
        tipo: 'freight_call_cancelada',
        titulo: 'Chamada de frete cancelada',
        mensagem: `A chamada de ${atualizadas[0].origem} para ${atualizadas[0].destino} foi cancelada pelo gestor.`,
        entidade_id: oferta.id,
        entidade_tipo: 'freight_call_offer',
        dedupe_key: `freight_call_cancelada:${oferta.id}`,
      });
    } catch { /* best-effort */ }
  }
  void user;
  return resultado;
}

// ---------------------------------------------------------------------------
// Ofertas do motorista
// ---------------------------------------------------------------------------

async function minhasOfertas(supabase, { empresaId, motoristaId, status = null } = {}) {
  let query = supabase
    .from('freight_call_offers')
    .select('*')
    .eq('motorista_id', motoristaId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (status) query = query.eq('status', status);
  const { data: ofertas, error } = await query;
  throwDb(error, 'listar suas ofertas de frete');
  if (!ofertas?.length) return [];

  const callIds = [...new Set(ofertas.map((o) => o.call_id))];
  await expirarChamadasVencidas(supabase, null, callIds);

  const [chamadasRes, todasOfertasRes] = await Promise.all([
    supabase.from('freight_calls').select('*').in('id', callIds),
    supabase.from('freight_call_offers').select('call_id, status').in('call_id', callIds),
  ]);
  throwDb(chamadasRes.error, 'listar suas ofertas de frete');
  throwDb(todasOfertasRes.error, 'listar suas ofertas de frete');

  const confirmadosPorChamada = new Map();
  for (const oferta of todasOfertasRes.data || []) {
    if (oferta.status === 'aceita') {
      confirmadosPorChamada.set(oferta.call_id, (confirmadosPorChamada.get(oferta.call_id) || 0) + 1);
    }
  }
  const chamadasById = new Map((chamadasRes.data || []).map((c) => [c.id, c]));

  // A expiração preguiçosa pode ter mudado o status da própria oferta depois
  // da primeira leitura; relê as pendentes das chamadas expiradas.
  const expiradas = new Set((chamadasRes.data || []).filter((c) => c.status === 'expirada').map((c) => c.id));

  return ofertas.map((oferta) => {
    const chamada = chamadasById.get(oferta.call_id) || null;
    const statusOferta = oferta.status === 'pendente' && expiradas.has(oferta.call_id)
      ? 'expirada'
      : oferta.status;
    // Regra de exibição (defeito A2/Frente G): externo vê o bruto integral;
    // vinculado com comissão vê SÓ a comissão (valor_motorista_estimado) —
    // bruto, valor_unitario e valor_por_caminhao ficam null, senão o bruto
    // vaza pela chamada mesmo com a comissão certa. Sem mostrar_valor,
    // nenhum valor. vinculo_tipo ausente (pré-132) é tratado como vinculado
    // (fail-closed: não expõe bruto sem prova de que é externo).
    const mostrarBruto = oferta.mostrar_valor === true
      && oferta.vinculo_tipo === 'externo_autonomo';
    return {
      ...oferta,
      valor_bruto_estimado: mostrarBruto ? oferta.valor_bruto_estimado : null,
      valor_motorista_estimado: oferta.mostrar_valor ? oferta.valor_motorista_estimado : null,
      status: statusOferta,
      capacidade_kg: oferta.capacidade_kg === null || oferta.capacidade_kg === undefined
        ? null : Number(oferta.capacidade_kg),
      equipamento: oferta.equipamento ?? null,
      fracoes: Array.isArray(oferta.fracoes) ? oferta.fracoes : [],
      chamada: chamada ? {
        id: chamada.id,
        origem: chamada.origem,
        destino: chamada.destino,
        carga_descricao: chamada.carga_descricao,
        pontos_coleta: Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta : [],
        equipamento: chamada.equipamento ?? null,
        peso_total_kg: Number(chamada.peso_total_kg),
        modalidade_valor: chamada.modalidade_valor || 'valor_fixo_caminhao',
        valor_unitario: mostrarBruto && chamada.valor_unitario !== null && chamada.valor_unitario !== undefined ? Number(chamada.valor_unitario) : null,
        valor_por_caminhao: mostrarBruto && chamada.valor_por_caminhao !== null && chamada.valor_por_caminhao !== undefined ? Number(chamada.valor_por_caminhao) : null,
        escopo_motoristas: chamada.escopo_motoristas || 'frota_propria',
        caminhoes_necessarios: chamada.caminhoes_necessarios,
        confirmados: confirmadosPorChamada.get(chamada.id) || 0,
        status: chamada.status,
        expires_at: chamada.expires_at,
        created_at: chamada.created_at,
      } : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Aceitar / recusar (decisão atômica na RPC; materialização retryable aqui)
// ---------------------------------------------------------------------------

const RECUSAS_RPC = {
  oferta_nao_encontrada: { status: 404, message: 'Oferta não encontrada.' },
  oferta_de_outro_motorista: { status: 403, message: 'Esta oferta não pertence a você.' },
  oferta_nao_pendente: { status: 409, message: 'Esta oferta não está mais disponível.' },
  chamada_nao_aberta: { status: 409, message: 'Esta chamada não está mais aberta.' },
  chamada_expirada: { status: 409, message: 'O prazo desta chamada expirou.' },
  chamada_preenchida: { status: 409, message: 'Esta chamada já foi preenchida por outros motoristas.' },
};

async function chamarRpc(supabase, nome, params) {
  const { data, error } = await supabase.rpc(nome, params);
  if (error) throwDb(error, 'processar a resposta da oferta');
  return Array.isArray(data) ? data[0] : data;
}

function deterministicUuid(seed) {
  const hash = crypto.createHash('sha256').update(String(seed)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function buscarOfertaEChamada(supabase, empresaId, offerId) {
  const { data: oferta, error } = await supabase
    .from('freight_call_offers')
    .select('*')
    .eq('id', offerId)
    .maybeSingle();
  throwDb(error, 'buscar a oferta');
  if (!oferta) return { oferta: null, chamada: null };
  const chamada = await buscarChamada(supabase, oferta.empresa_id, oferta.call_id);
  return { oferta, chamada };
}

// Materializa o Frete canônico do aceite. forcedId determinístico da oferta:
// retry (accept de novo após falha) converge para o MESMO frete, nunca duplica.
// user com role 'admin' é o padrão da materialização de campanha: quem lança
// a viagem é a empresa (o motorista só aceitou a chamada); sem isso a trava
// "motorista vinculado não lança viagem" barraria o próprio aceite.
// Com frações (multi-coleta): a origem do frete é o primeiro ponto da fração
// deste motorista ("Nome (endereço)" quando há endereço) e as toneladas são
// o peso atribuído a ele — não a capacidade nem o peso total da chamada.
// Sem frações, origem da chamada e toneladas = peso atribuído:
// min(capacidade, peso total) ou o peso total quando a capacidade é
// desconhecida — em qualquer modalidade (Frente F: valor fixo 1/1 de
// 35 t nascia sem peso; capacidade maior que a carga não é o peso dela).
async function materializarFreteDoAceite(supabase, { oferta, chamada, user }) {
  if (oferta.frete_id) return oferta.frete_id;
  const capacidadeKg = oferta.capacidade_kg === null || oferta.capacidade_kg === undefined
    ? null : Number(oferta.capacidade_kg);
  const fracoes = Array.isArray(oferta.fracoes) ? oferta.fracoes : [];
  const pesoAtribuidoKg = pesoDasFracoes(fracoes);
  const primeiraFracao = fracoes[0] || null;
  const origemFrete = primeiraFracao
    ? (primeiraFracao.endereco
      ? `${primeiraFracao.ponto_nome} (${primeiraFracao.endereco})`
      : String(primeiraFracao.ponto_nome)).slice(0, 300)
    : chamada.origem;
  let resultado;
  try {
    resultado = await createFreight(supabase, {
      user: { ...user, role: 'admin' },
      motoristaId: oferta.motorista_id,
      forcedId: deterministicUuid(`freight-call-offer:${oferta.id}`),
      resolveOperationalUnit: async () => chamada.unidade_operacional_id || null,
      empresaIdOverride: chamada.empresa_id,
      body: {
        origem: origemFrete,
        destino: chamada.destino,
        modalidade_calculo: chamada.modalidade_valor === 'valor_por_tonelada' ? 'por_tonelada' : 'valor_fixo',
        valor_tonelada: chamada.modalidade_valor === 'valor_por_tonelada' ? Number(chamada.valor_unitario || 0) : undefined,
        quem_recebeu: oferta.vinculo_tipo === 'externo_autonomo' ? 'motorista' : undefined,
        valor_frete: chamada.modalidade_valor === 'valor_por_tonelada'
          ? Number(chamada.valor_unitario || 0) * (fracoes.length ? pesoAtribuidoKg / 1000 : (capacidadeKg ? Math.min(capacidadeKg, Number(chamada.peso_total_kg)) / 1000 : Number(chamada.peso_total_kg) / 1000))
          : (chamada.valor_por_caminhao === null || chamada.valor_por_caminhao === undefined ? 0 : Number(chamada.valor_por_caminhao)),
        toneladas: fracoes.length
          ? Number((pesoAtribuidoKg / 1000).toFixed(5))
          : (Number(chamada.peso_total_kg) > 0
            ? (capacidadeKg ? Math.min(capacidadeKg, Number(chamada.peso_total_kg)) / 1000 : Number(chamada.peso_total_kg) / 1000)
            : undefined),
        unidade_operacional_id: chamada.unidade_operacional_id || undefined,
        ...(chamada.cliente_contratante ? { cliente_contratante: chamada.cliente_contratante } : {}),
        ...(chamada.observacao_lancamento ? { observacao_lancamento: chamada.observacao_lancamento } : {}),
      },
    });
  } catch (error) {
    // A oferta JÁ está aceita (RPC decidiu); a falha é só da materialização e
    // o aceite pode ser repetido para tentar de novo (oferta aceita -> retry).
    throw new FreightCallError(
      'Você aceitou a chamada, mas o frete ainda não pôde ser gerado. Tente aceitar novamente em instantes; sua vaga está garantida.',
      {
        status: error?.status && error.status >= 400 ? error.status : 502,
        code: 'freight_call_materialization_failed',
        details: { oferta_aceita: true, retryable: true, causa: error?.code || null },
      },
    );
  }
  const freteId = resultado?.data?.id || null;
  if (freteId) {
    const { error } = await supabase
      .from('freight_call_offers')
      .update({ frete_id: freteId })
      .eq('id', oferta.id)
      .eq('empresa_id', oferta.empresa_id);
    if (error) {
      // O frete existe e o forcedId determinístico o reencontra no retry;
      // não transformar um vínculo atrasado em falha do aceite.
      console.error('[freightCallService] falha ao vincular frete_id à oferta', oferta.id, error.message);
    }
  }
  return freteId;
}

async function aceitarOferta(supabase, { empresaId, offerId, motoristaId, user } = {}) {
  // Trava de disponibilidade no aceite: oferta distribuída quando ele estava
  // disponível não pode ser aceita depois de entrar em descanso/férias/fora
  // do horário. Pré-checagem ANTES da RPC, só para oferta PRÓPRIA e
  // PENDENTE:
  //  - replay de oferta já aceita (ja_aceita) nunca é bloqueado — a vaga já
  //    é dele e a materialização precisa poder ser repetida;
  //  - oferta inexistente/de outro motorista segue para a RPC, que é a
  //    autoridade dos códigos 404/403 de ownership;
  //  - autônomo externo é avaliado pela própria linha de motorista, não
  //    pela empresa chamadora;
  //  - incluir_em_viagem da chamada dispensa só a pausa em viagem.
  // Status 403 (não 409): o app atual substitui qualquer 409 do aceite por
  // "Outro motorista confirmou a última vaga ou a chamada foi encerrada",
  // escondendo o motivo real; no 403 ele exibe a mensagem do servidor.
  // Semanticamente também não é conflito da chamada: a oferta continua
  // pendente e ele pode aceitar dentro da validade se voltar a ficar
  // disponível. Janela residual: disponibilidade mudando entre esta
  // checagem e a RPC só fecha com trava dentro da RPC (migration nova,
  // fora deste escopo).
  const { oferta: ofertaPrevia, chamada: chamadaPrevia } = await buscarOfertaEChamada(supabase, empresaId, offerId);
  if (ofertaPrevia && ofertaPrevia.motorista_id === motoristaId && ofertaPrevia.status === 'pendente') {
    const disponibilidade = await verificarDisponibilidadeMotorista(supabase, {
      motoristaId,
      incluirEmViagem: chamadaPrevia?.aprovacao_incluir_em_viagem === true,
    });
    if (disponibilidade.erroBanco) throwDb(disponibilidade.erroBanco, 'conferir sua disponibilidade');
    if (!disponibilidade.ok) {
      throw new FreightCallError(
        `Você está ${textoMotivoDisponibilidade(disponibilidade.motivo)} e não pode aceitar esta chamada agora. `
        + 'Sua oferta continua pendente: se voltar a ficar disponível dentro do prazo, aceite de novo. '
        + 'Para mudar, ajuste sua disponibilidade em Configurações do aplicativo.',
        {
          status: 403,
          code: 'motorista_indisponivel',
          details: {
            motivo_indisponibilidade: disponibilidade.motivo,
            status: disponibilidade.motorista?.disponibilidade_status || null,
            ate: disponibilidade.motorista?.disponibilidade_ate || null,
          },
        },
      );
    }
  }
  const decisao = await chamarRpc(supabase, 'freight_call_accept', {
    p_offer_id: offerId,
    p_motorista_id: motoristaId,
  });
  if (!decisao || decisao.ok !== true) {
    const recusa = RECUSAS_RPC[decisao?.code] || { status: 409, message: 'Esta oferta não está mais disponível.' };
    throw new FreightCallError(recusa.message, {
      status: recusa.status,
      code: decisao?.code || 'oferta_nao_disponivel',
      details: {
        chamada_status: decisao?.chamada_status || null,
        confirmados: decisao?.confirmados ?? null,
        caminhoes_necessarios: decisao?.caminhoes_necessarios ?? null,
      },
    });
  }

  const { oferta: ofertaRelida, chamada } = await buscarOfertaEChamada(supabase, empresaId, offerId);
  if (!ofertaRelida || !chamada) {
    throw new FreightCallError('Oferta aceita, mas não foi possível reler a chamada. Tente novamente.', {
      status: 502, code: 'freight_call_materialization_failed',
      details: { oferta_aceita: true, retryable: true },
    });
  }
  // Frações da oferta relida (gravadas pela RPC); a decisão é só fallback.
  const fracoes = Array.isArray(ofertaRelida.fracoes) && ofertaRelida.fracoes.length
    ? ofertaRelida.fracoes
    : (Array.isArray(decisao.fracoes) ? decisao.fracoes : []);
  const oferta = { ...ofertaRelida, fracoes, equipamento: ofertaRelida.equipamento ?? null };
  const pesoAtribuidoKg = pesoDasFracoes(fracoes);

  const freteId = await materializarFreteDoAceite(supabase, { oferta, chamada, user });

  publicarRealtime({ ...chamada, status: decisao.chamada_status || chamada.status }, 'freight_call.offer_accepted');
  try {
    const detalheFracoes = fracoes.length
      ? ` Coleta atribuída: ${fracoes.map((f) => `${f.ponto_nome} (${Number(f.peso_kg)} kg)`).join(', ')}.`
      : '';
    notificacaoService.criarParaEmpresa(chamada.empresa_id, {
      tipo: 'freight_call_aceita',
      titulo: 'Motorista aceitou a chamada de frete',
      mensagem: `Um motorista aceitou a chamada de ${chamada.origem} para ${chamada.destino} (${decisao.confirmados}/${decisao.caminhoes_necessarios} caminhões confirmados).${detalheFracoes}`,
      entidade_id: chamada.id,
      entidade_tipo: 'freight_call',
      dedupe_key: `freight_call_aceita:${oferta.id}`,
    }, { permissao: 'freight.create', excluir_usuario_id: motoristaId, unidade_operacional_id: chamada.unidade_operacional_id || null });
  } catch { /* best-effort */ }
  // Aceite responde no mesmo fio de e-mail da chamada.
  freteEmailFio.emailsDeUsuarios(supabase, [chamada.aprovacao_solicitada_por, chamada.created_by])
    .then((destinatarios) => freteEmailFio.enviarPassoFrete({
      supabase, empresaId, entidadeTipo: 'chamada_frete', entidadeId: chamada.id,
      origem: chamada.origem, destino: chamada.destino, passo: 'aceite',
      titulo: 'Motorista aceitou a chamada e o frete foi criado.',
      detalhes: [`Rota: ${chamada.origem} → ${chamada.destino}`,
        `${decisao.confirmados}/${decisao.caminhoes_necessarios} caminhões confirmados.`],
      destinatarios,
    })).catch(() => {});

  return {
    oferta: { ...oferta, frete_id: freteId },
    frete_id: freteId,
    fracoes,
    peso_atribuido_kg: fracoes.length ? pesoAtribuidoKg : null,
    chamada_status: decisao.chamada_status || chamada.status,
    confirmados: decisao.confirmados,
    caminhoes_necessarios: decisao.caminhoes_necessarios,
  };
}

async function recusarOferta(supabase, { empresaId, offerId, motoristaId, reason = null } = {}) {
  const decisao = await chamarRpc(supabase, 'freight_call_decline', {
    p_offer_id: offerId,
    p_motorista_id: motoristaId,
    p_reason: reason ? String(reason).trim().slice(0, 500) : null,
  });
  if (!decisao || decisao.ok !== true) {
    const recusa = RECUSAS_RPC[decisao?.code] || { status: 409, message: 'Esta oferta não está mais disponível.' };
    throw new FreightCallError(recusa.message, {
      status: recusa.status,
      code: decisao?.code || 'oferta_nao_disponivel',
      details: { chamada_status: decisao?.chamada_status || null },
    });
  }
  const { oferta, chamada } = await buscarOfertaEChamada(supabase, empresaId, offerId);
  // Recusa que esgota as ofertas: sem pendente capaz de preencher as vagas
  // restantes, a chamada encerra 'sem_motoristas' — nunca segue "Aberta"
  // até expirar nem vira 'cancelada' (cancelamento é só do operador).
  // A RPC da migration 133 já fecha atomicamente; este UPDATE condicional
  // cobre a RPC anterior e é no-op se ela já fechou. Antes da 133 o CHECK
  // da 129 rejeita o valor (23514): a recusa já está gravada e o estado é
  // derivado na leitura (status_efetivo), então não falha a resposta.
  let chamadaStatus = decisao.chamada_status || chamada?.status || null;
  let fechouSemMotoristasNestaRecusa = decisao.code === 'recusada' && decisao.chamada_status === 'sem_motoristas';
  let pendentes = null;
  let recusadas = null;
  if (chamada) {
    const ofertas = await buscarOfertasDaChamada(supabase, chamada.empresa_id, chamada.id);
    pendentes = ofertas.filter((o) => o.status === 'pendente').length;
    recusadas = ofertas.filter((o) => o.status === 'recusada').length;
    const confirmados = ofertas.filter((o) => o.status === 'aceita').length;
    const necessarios = Number(chamada.caminhoes_necessarios) || 0;
    const vencida = chamada.expires_at
      && new Date(chamada.expires_at).getTime() <= Date.now();
    if (chamada.status === 'aberta' && !vencida && pendentes === 0 && recusadas > 0 && confirmados < necessarios) {
      const { data: fechadas, error: fecharError } = await supabase
        .from('freight_calls')
        .update({ status: 'sem_motoristas' })
        .eq('empresa_id', chamada.empresa_id)
        .eq('id', chamada.id)
        .eq('status', 'aberta')
        .select('id');
      if (!fecharError && fechadas?.length) {
        chamadaStatus = 'sem_motoristas';
        fechouSemMotoristasNestaRecusa = true;
      } else if (fecharError && fecharError.code !== '23514') {
        console.error('[freight-calls:fechar-sem-motoristas]', fecharError.message || fecharError);
      }
      if (chamadaStatus === 'aberta') {
        // 23514 (migration 133 pendente) ou corrida com cancelamento/aceite:
        // relê o estado real; se segue aberta, o efetivo derivado encerra.
        const atual = await buscarChamada(supabase, chamada.empresa_id, chamada.id);
        chamadaStatus = atual?.status === 'aberta' ? 'sem_motoristas' : (atual?.status || chamadaStatus);
        if (fecharError?.code === '23514' && atual?.status === 'aberta') fechouSemMotoristasNestaRecusa = true;
      }
    }
    publicarRealtime({ ...chamada, status: chamadaStatus }, 'freight_call.offer_declined');
    if (fechouSemMotoristasNestaRecusa) {
      await notificarSemMotoristasGestor(chamada, confirmados, necessarios || 1);
    }
  }
  return {
    oferta,
    chamada_status: chamadaStatus,
    status_efetivo: chamadaStatus,
    confirmados: decisao.confirmados,
    caminhoes_necessarios: decisao.caminhoes_necessarios,
    pendentes,
    recusadas,
  };
}

// ---------------------------------------------------------------------------
// Re-chamada e inserção manual anti-fraude (decisão do Jordão 2026-12-22)
// ---------------------------------------------------------------------------

async function nomeUsuario(supabase, id) {
  if (!id) return null;
  try {
    const { data } = await supabase.from('usuarios').select('nome').eq('id', id).maybeSingle();
    return data?.nome || null;
  } catch { return null; }
}

// Cadeia completa de tentativas buscando os anteriores um a um (a listagem
// pode não conter todos): atual + ancestrais pela ligação da 145/marcador.
async function buscarCadeiaTentativas(supabase, empresaId, chamadaAtual) {
  const porId = {};
  let atual = chamadaAtual;
  for (let i = 0; i < 50 && atual; i += 1) {
    porId[atual.id] = {
      chamada: atual,
      ofertas: await buscarOfertasDaChamada(supabase, empresaId, atual.id),
    };
    const anteriorId = rechamadaManual.ligacaoDaChamada(atual).chamada_anterior_id;
    if (!anteriorId || porId[anteriorId]) break;
    atual = await buscarChamada(supabase, empresaId, anteriorId);
  }
  return rechamadaManual.cadeiaTentativas(chamadaAtual.id, porId);
}

function observacaoSemMarcadores(observacao) {
  return String(observacao || '')
    .replace(/\[rechamada tentativa:\d+ anterior:[\w-]+ resultado_anterior:[\w-]+\]\s*/g, '')
    .replace(/\[insercao-manual chamada:[\w-]+ tentativas_expiradas:\d+ caminho:[\w-]+\]\s*/g, '')
    .trim();
}

// "Chamar novamente": reaproveita rota/carga/peso/valor/cliente/observação
// da chamada encerrada sem preencher, recalcula candidatos pelas regras
// vigentes (capacidade/disponibilidade/descanso — sem desmarcar ninguém)
// e registra tentativa nº, quem re-chamou e o resultado anterior. Dados
// inalterados já aprovados não voltam ao gestor; alterar valor/rota/peso
// volta para aprovação quando a empresa a exige. Idempotente: uma única
// re-chamada por chamada encerrada (client_request_id determinístico) —
// clique duplo devolve a mesma tentativa, nunca duplica.
async function rechamarChamada(supabase, {
  empresaId, callId, user, validadeMinutos = null, alteracoes = {},
  exigeAprovacao = false, criadorPodeAprovar = false, _profundidade = 0,
} = {}) {
  const actorId = user?.uid || user?.id || null;
  if (!actorId) throw new FreightCallError('Ator obrigatório para re-chamar.', { status: 401, code: 'ator_obrigatorio' });
  await expirarChamadasVencidas(supabase, empresaId, [callId]);
  const original = await buscarChamada(supabase, empresaId, callId);
  if (!original) throw new FreightCallError('Chamada não encontrada.', { status: 404, code: 'chamada_nao_encontrada' });
  const ofertas = await buscarOfertasDaChamada(supabase, empresaId, callId);
  const estado = rechamadaManual.estadoParaRechamada(original, ofertas);
  if (!estado.pode_rechamar) {
    throw new FreightCallError(
      estado.status_efetivo === 'aberta' || estado.status_efetivo === 'aguardando_aprovacao'
        ? 'Esta chamada ainda está aberta/aguardando — re-chamar só depois que expirar ou encerrar sem preencher.'
        : 'Esta chamada não pode ser re-chamada (preenchida ou recusada pelo gestor).',
      { status: 409, code: 'chamada_nao_rechamavel', details: { chamada_status: estado.status_efetivo } },
    );
  }
  // Clique duplo / repetição: a tentativa seguinte desta chamada já existe.
  const clientRequestId = deterministicUuid(`rechamada-de:${callId}`);
  const { data: jaRechamada, error: erroJa } = await supabase
    .from('freight_calls').select('*')
    .eq('empresa_id', empresaId).eq('client_request_id', clientRequestId).maybeSingle();
  throwDb(erroJa, 'conferir re-chamada existente');
  if (jaRechamada) {
    const ofertasFilha = await buscarOfertasDaChamada(supabase, empresaId, jaRechamada.id);
    const estadoFilha = rechamadaManual.estadoParaRechamada(jaRechamada, ofertasFilha);
    // A tentativa seguinte já encerrou sem preencher (expirada/cancelada/
    // recusada no app): devolver a morta como sucesso foi o defeito de
    // 2026-12-22 — banner de "re-chamados", nenhuma oferta/push novos e
    // sem botão cancelar. Avança a cadeia e cria tentativa nova de
    // verdade, com ofertas e push novos (quem recusou a anterior volta a
    // ser elegível: recusa vale para aquela chamada, não para sempre).
    if (rechamadaManual.decidirReplayRechamada(estadoFilha) === 'avancar_cadeia' && _profundidade < 50) {
      return rechamarChamada(supabase, {
        empresaId, callId: jaRechamada.id, user, validadeMinutos, alteracoes,
        exigeAprovacao, criadorPodeAprovar, _profundidade: _profundidade + 1,
      });
    }
    return {
      ...resumirChamada(jaRechamada, ofertasFilha), replay: true,
      chamada_anterior_id: callId,
      aviso: 'Esta chamada já foi re-chamada; a tentativa seguinte é a exibida.',
    };
  }

  const { alterou, campos_alterados: camposAlterados } = rechamadaManual.detectarAlteracao(original, alteracoes || {});
  const decisao = rechamadaManual.decidirRechamada({
    exige: exigeAprovacao, criadorPodeAprovar, alterou,
    aprovacaoAnterior: original.aprovacao_status || null,
  });
  const ligacao = rechamadaManual.ligacaoDaChamada(original);
  const tentativa = ligacao.tentativa_numero + 1;
  const resultadoAnterior = estado.status_efetivo;
  const marcador = rechamadaManual.marcadorRechamada({
    tentativa, anteriorId: callId, resultadoAnterior,
  });
  const observacaoOriginal = observacaoSemMarcadores(original.observacao_lancamento);
  const observacao = `${marcador} Re-chamada (tentativa ${tentativa}) por solicitação do operador; `
    + `tentativa anterior ${resultadoAnterior} com ${estado.confirmados}/${estado.necessarios} confirmados.`
    + (decisao.motivo === 'dados_inalterados_ja_aprovados'
      ? ' Dados inalterados: aprovação anterior reaproveitada, sem nova aprovação do gestor.' : '')
    + (observacaoOriginal ? ` ${observacaoOriginal}` : '');

  // Vagas restantes: peso proporcional quando parte já confirmou. Com
  // multi-coleta e confirmação parcial, os pontos já atribuídos não se
  // repetem — re-chama o peso restante sem pontos (registrado acima).
  const pesoOriginal = Number(original.peso_total_kg) || 0;
  const pesoAlterado = alteracoes?.peso_total_kg !== null && alteracoes?.peso_total_kg !== undefined
    ? Number(alteracoes.peso_total_kg) : null;
  const pesoNovo = pesoAlterado !== null && Number.isFinite(pesoAlterado) && pesoAlterado > 0
    ? pesoAlterado
    : (estado.confirmados > 0
      ? Math.round((pesoOriginal * estado.vagas_restantes / estado.necessarios) * 100) / 100
      : pesoOriginal);
  const pontos = estado.confirmados === 0 && Array.isArray(original.pontos_coleta) && original.pontos_coleta.length
    ? original.pontos_coleta : null;

  const nova = await criarChamada(supabase, {
    empresaId, user,
    origem: alteracoes?.origem || original.origem,
    destino: alteracoes?.destino || original.destino,
    cargaDescricao: original.carga_descricao || null,
    observacaoLancamento: observacao.slice(0, 1000),
    clienteContratante: original.cliente_contratante || null,
    pesoTotalKg: pontos ? null : pesoNovo,
    pontosColeta: pontos,
    equipamento: original.equipamento || null,
    exigirEquipamento: original.aprovacao_exigir_equipamento === true,
    valorPorCaminhao: alteracoes?.valor_por_caminhao ?? original.valor_por_caminhao ?? null,
    modalidadeValor: original.modalidade_valor || 'valor_fixo_caminhao',
    valorUnitario: alteracoes?.valor_unitario ?? alteracoes?.valor_por_caminhao
      ?? original.valor_unitario ?? original.valor_por_caminhao ?? null,
    escopoMotoristas: original.escopo_motoristas || 'frota_propria',
    origemLatitude: original.origem_latitude ?? null,
    origemLongitude: original.origem_longitude ?? null,
    validadeMinutos: validadeMinutos ?? original.aprovacao_validade_minutos ?? VALIDADE_PADRAO_MINUTOS,
    clientRequestId,
    incluirEmViagem: original.aprovacao_incluir_em_viagem === true,
    capacidadeMinimaKg: original.aprovacao_capacidade_minima_kg ?? null,
    distanciaMaximaKm: original.aprovacao_distancia_maxima_km ?? null,
    // Sem exclusão manual herdada: elegibilidade é das regras do sistema.
    motoristasExcluidosIds: null,
    unidadeOperacionalId: original.unidade_operacional_id || null,
    aprovacaoStatus: decisao.aprovacao_status,
    aprovacaoSolicitadaPor: decisao.aprovacao_status === 'aguardando'
      ? actorId : (original.aprovacao_solicitada_por || original.created_by || actorId),
    aprovacaoDecididaPor: decisao.motivo === 'dados_inalterados_ja_aprovados'
      ? (original.aprovacao_decidida_por || null) : null,
    aprovacaoDecididaEm: decisao.motivo === 'dados_inalterados_ja_aprovados'
      ? (original.aprovacao_decidida_em || null) : null,
    tentativaNumero: tentativa,
    chamadaAnteriorId: callId,
    rechamadaPor: actorId,
    resultadoAnterior,
  });

  // Ciência de quem lançou/gestor + fio de e-mail da chamada original.
  const actorNome = await nomeUsuario(supabase, actorId);
  try {
    await notificacaoService.criarParaEmpresa(empresaId, {
      tipo: 'freight_call_rechamada',
      titulo: decisao.exige_nova_aprovacao
        ? 'Re-chamada aguardando aprovação do gestor'
        : `Motoristas re-chamados (tentativa ${tentativa})`,
      mensagem: `${actorNome || 'Operador'} re-chamou os motoristas de ${original.origem} para ${original.destino} `
        + `(tentativa ${tentativa}; anterior ${resultadoAnterior} com ${estado.confirmados}/${estado.necessarios} confirmados`
        + `${alterou ? `; dados alterados: ${camposAlterados.join(', ')}` : '; dados inalterados'}).`,
      entidade_id: nova.id, entidade_tipo: 'freight_call',
      dedupe_key: `freight_call_rechamada:${nova.id}`,
    }, {
      permissao: decisao.exige_nova_aprovacao ? 'launch.approve' : 'freight.create',
      excluir_usuario_id: actorId,
      unidade_operacional_id: original.unidade_operacional_id || null,
    });
  } catch { /* best-effort */ }
  freteEmailFio.emailsDeUsuarios(supabase, [original.aprovacao_solicitada_por, original.created_by, actorId])
    .then((destinatarios) => freteEmailFio.enviarPassoFrete({
      supabase, empresaId, entidadeTipo: 'chamada_frete', entidadeId: callId,
      origem: original.origem, destino: original.destino, passo: 'rechamada',
      titulo: `Motoristas re-chamados (tentativa ${tentativa}).`,
      detalhes: [
        `Rota: ${original.origem} → ${original.destino}`,
        `Tentativa anterior: ${resultadoAnterior} (${estado.confirmados}/${estado.necessarios} confirmados).`,
        alterou ? `Dados alterados: ${camposAlterados.join(', ')} — volta para aprovação do gestor.`
          : 'Dados inalterados.',
        actorNome ? `Re-chamado por: ${actorNome}.` : null,
      ],
      destinatarios,
    })).catch(() => {});

  return {
    ...nova, replay: nova.replay === true,
    tentativa_numero: tentativa, chamada_anterior_id: callId,
    resultado_anterior: resultadoAnterior,
    exige_nova_aprovacao: decisao.exige_nova_aprovacao,
    campos_alterados: camposAlterados,
  };
}

// Inserção manual de motorista (anti-fraude): motivo obrigatório sempre.
// De imediato, com aprovação ligada e sem poder aprovar, nasce frete
// 'pendente' aguardando o gestor (fila de aprovação existente: aprovar
// ativa e notifica o motorista; recusar exige motivo e avisa quem
// propôs). Após duas chamadas expiradas sem resposta, insere direto com
// auditoria e ciência ao gestor. Idempotente por chamada: já havendo
// inserção manual pendente/ativa para ela, devolve a existente.
async function proporInsercaoManual(supabase, {
  empresaId, callId, user, motoristaId, motivo, clientRequestId = null,
  exigeAprovacao = false, criadorPodeAprovar = false,
} = {}) {
  const actorId = user?.uid || user?.id || null;
  if (!actorId) throw new FreightCallError('Ator obrigatório para inserir motorista.', { status: 401, code: 'ator_obrigatorio' });
  const motivoTexto = typeof motivo === 'string' ? motivo.trim() : '';
  if (motivoTexto.length < 5) {
    throw new FreightCallError('Informe o motivo da inserção manual do motorista (obrigatório para auditoria).', {
      status: 422, code: 'motivo_insercao_manual_obrigatorio',
    });
  }
  if (!motoristaId) {
    throw new FreightCallError('Selecione o motorista a inserir manualmente.', { status: 422, code: 'motorista_obrigatorio' });
  }
  await expirarChamadasVencidas(supabase, empresaId, [callId]);
  const chamada = await buscarChamada(supabase, empresaId, callId);
  if (!chamada) throw new FreightCallError('Chamada não encontrada.', { status: 404, code: 'chamada_nao_encontrada' });
  const ofertas = await buscarOfertasDaChamada(supabase, empresaId, callId);
  const estado = rechamadaManual.estadoParaRechamada(chamada, ofertas);
  if (!estado.pode_inserir_manual) {
    throw new FreightCallError(
      'Inserção manual só em chamada expirada/encerrada sem preencher as vagas.',
      { status: 409, code: 'chamada_nao_permite_manual', details: { chamada_status: estado.status_efetivo } },
    );
  }
  if (ofertas.some((o) => o.motorista_id === motoristaId && o.status === 'aceita')) {
    throw new FreightCallError('Este motorista já confirmou esta chamada.', { status: 409, code: 'motorista_ja_confirmado' });
  }
  // Motorista da própria empresa, aprovado (externo não entra manual:
  // inserção manual é exceção auditada da frota, não atalho de seleção).
  const { motorista, error: motoristaError } = await buscarMotoristaDisponibilidade(supabase, {
    motoristaId, colunasExtras: 'placa_veiculo',
  });
  throwDb(motoristaError, 'conferir o motorista da inserção manual');
  if (!motorista || motorista.empresa_id !== empresaId) {
    throw new FreightCallError('Motorista não pertence a esta empresa.', { status: 422, code: 'motorista_outra_empresa' });
  }
  if (motorista.status_cadastro !== 'aprovado') {
    throw new FreightCallError('Motorista não aprovado para receber frete.', { status: 422, code: 'motorista_nao_aprovado' });
  }
  // Idempotência por chamada (clique duplo / repetição): inserção manual
  // pendente ou ativa já registrada para esta chamada é devolvida.
  const { data: existentes, error: existentesError } = await supabase
    .from('fretes').select('*').eq('empresa_id', empresaId)
    .ilike('observacao_lancamento', `%[insercao-manual chamada:${callId} %`)
    .in('status', ['pendente', 'ativo']).limit(5);
  if (!existentesError && existentes?.length) {
    const existente = existentes[0];
    const marcadorExistente = rechamadaManual.parseMarcadorInsercaoManual(existente.observacao_lancamento);
    return {
      frete: existente, replay: true,
      caminho: marcadorExistente?.caminho || null,
      exige_gestor: existente.aprovacao_status === 'aguardando',
      tentativas_expiradas_sem_resposta: marcadorExistente?.tentativas_expiradas ?? null,
      aviso: 'Já existe inserção manual registrada para esta chamada.',
    };
  }

  const { data: emViagem, error: viagemError } = await supabase
    .from('fretes').select('id').eq('empresa_id', empresaId)
    .eq('motorista_id', motoristaId).eq('status', 'ativo').limit(1);
  throwDb(viagemError, 'conferir viagem ativa do motorista');
  if (emViagem?.length) {
    throw new FreightCallError('Motorista já está em viagem ativa e não pode ser inserido agora.', {
      status: 409, code: 'motorista_em_viagem',
    });
  }
  // Disponibilidade também na inserção manual: exceção auditada do gestor
  // não fura descanso/férias/horário do motorista. Sem a 139 não há
  // preferência persistida para conferir (padrão disponível). Replay acima
  // não é bloqueado: inserção já registrada é devolvida como está.
  // 409 aqui é legível: o painel exibe a mensagem do servidor.
  if (!motorista._semMigration139) {
    const avaliacao = avaliarDisponibilidade(motorista, new Date(), false);
    if (!avaliacao.disponivel) {
      throw new FreightCallError(
        `Motorista está ${textoMotivoDisponibilidade(avaliacao.motivo)} e não pode ser inserido manualmente agora. `
        + 'A inserção manual não fura a disponibilidade definida pelo motorista.',
        {
          status: 409,
          code: 'motorista_indisponivel',
          details: {
            motivo_indisponibilidade: avaliacao.motivo,
            status: motorista.disponibilidade_status || null,
            ate: motorista.disponibilidade_ate || null,
          },
        },
      );
    }
  }

  const cadeia = await buscarCadeiaTentativas(supabase, empresaId, chamada);
  const tentativasExpiradas = rechamadaManual.contarExpiradasSemResposta(cadeia);
  const decisao = rechamadaManual.decidirInsercaoManual({
    exige: exigeAprovacao, criadorPodeAprovar,
    tentativasExpiradasSemResposta: tentativasExpiradas,
  });
  const marcador = rechamadaManual.marcadorInsercaoManual({
    chamadaId: callId, tentativasExpiradas, caminho: decisao.caminho,
  });
  const observacaoOriginal = observacaoSemMarcadores(chamada.observacao_lancamento);
  const observacao = `${marcador} Inserção manual de motorista. Motivo: ${motivoTexto.slice(0, 500)} `
    + `Tentativas expiradas sem resposta: ${tentativasExpiradas}. `
    + (decisao.exige_gestor
      ? 'Aguardando aprovação do gestor antes de notificar o motorista.'
      : decisao.caminho === 'apos_duas_expiradas'
        ? 'Sem nova aprovação do gestor (duas chamadas expiradas sem resposta), com ciência ao gestor.'
        : 'Registro de auditoria da inserção manual.')
    + (observacaoOriginal ? ` ${observacaoOriginal}` : '');

  // Um caminhão manual: peso/valor por vaga da chamada.
  const pesoPorVagaKg = (Number(chamada.peso_total_kg) || 0) / estado.necessarios;
  const porTonelada = chamada.modalidade_valor === 'valor_por_tonelada';
  const resultado = await createFreight(supabase, {
    user: { ...user, role: 'admin' },
    motoristaId,
    empresaIdOverride: empresaId,
    resolveOperationalUnit: async () => chamada.unidade_operacional_id || null,
    clientRequestId: clientRequestId || null,
    authorizeReplay: async ({ existing }) => existing.empresa_id === empresaId,
    aprovacao: decisao.aprovacao_status === 'nao_exigida' ? null : {
      status: decisao.aprovacao_status,
      solicitadaPor: actorId,
      decididaPor: decisao.aprovacao_status === 'aprovada' ? actorId : null,
    },
    body: {
      origem: chamada.origem, destino: chamada.destino,
      modalidade_calculo: porTonelada ? 'por_tonelada' : 'valor_fixo',
      valor_tonelada: porTonelada ? Number(chamada.valor_unitario || 0) : undefined,
      valor_frete: porTonelada
        ? Number(chamada.valor_unitario || 0) * (pesoPorVagaKg / 1000)
        : Number(chamada.valor_por_caminhao ?? chamada.valor_unitario ?? 0),
      toneladas: pesoPorVagaKg > 0 ? Number((pesoPorVagaKg / 1000).toFixed(5)) : undefined,
      unidade_operacional_id: chamada.unidade_operacional_id || undefined,
      observacao_lancamento: observacao.slice(0, 1000),
      ...(chamada.cliente_contratante ? { cliente_contratante: chamada.cliente_contratante } : {}),
      insercao_manual: {
        chamada_id: callId, caminho: decisao.caminho, motivo: motivoTexto.slice(0, 500),
        proposto_por: actorId, tentativas_expiradas_sem_resposta: tentativasExpiradas,
        historico_tentativas: cadeia.map((t) => ({
          tentativa_numero: t.tentativa_numero, status_efetivo: t.status_efetivo,
          confirmados: t.confirmados, necessarios: t.necessarios,
          created_at: t.created_at, expires_at: t.expires_at,
        })),
      },
    },
  });
  const frete = resultado.data;
  const [actorNome, motoristaNome] = await Promise.all([
    nomeUsuario(supabase, actorId), nomeUsuario(supabase, motoristaId),
  ]);

  if (decisao.exige_gestor) {
    notificacaoService.notificarAprovacaoSolicitada({
      empresa_id: empresaId, origem: chamada.origem, destino: chamada.destino,
      entidade_tipo: 'frete', entidade_id: frete.id, actorId,
      unidade_operacional_id: chamada.unidade_operacional_id || null,
    }).catch(() => {});
  } else {
    // Frete ativo: motorista notificado; gestor recebe ciência (sem o autor).
    notificacaoService.notificarFreteCriado(frete, { actorId }).catch(() => {});
    try {
      await notificacaoService.criarParaEmpresa(empresaId, {
        tipo: 'insercao_manual_motorista',
        titulo: 'Motorista inserido manualmente (ciência)',
        mensagem: `${actorNome || 'Operador'} inseriu manualmente ${motoristaNome || 'um motorista'} `
          + `no frete de ${chamada.origem} para ${chamada.destino}. Motivo: ${motivoTexto.slice(0, 300)} `
          + `Tentativas expiradas sem resposta: ${tentativasExpiradas}.`,
        entidade_id: frete.id, entidade_tipo: 'frete',
        dedupe_key: `insercao_manual:${frete.id}`,
      }, {
        permissao: 'launch.approve', excluir_usuario_id: actorId,
        unidade_operacional_id: chamada.unidade_operacional_id || null,
      });
    } catch { /* best-effort */ }
  }
  freteEmailFio.emailsDeUsuarios(supabase, [actorId, chamada.aprovacao_solicitada_por, chamada.created_by])
    .then((destinatarios) => freteEmailFio.enviarPassoFrete({
      supabase, empresaId, entidadeTipo: 'chamada_frete', entidadeId: callId,
      origem: chamada.origem, destino: chamada.destino, passo: 'insercao_manual',
      titulo: decisao.exige_gestor
        ? 'Inserção manual de motorista aguardando aprovação do gestor.'
        : 'Motorista inserido manualmente no frete.',
      detalhes: [
        `Rota: ${chamada.origem} → ${chamada.destino}`,
        motoristaNome ? `Motorista: ${motoristaNome}.` : null,
        `Motivo: ${motivoTexto.slice(0, 500)}`,
        `Tentativas expiradas sem resposta: ${tentativasExpiradas}.`,
        actorNome ? `Proposto por: ${actorNome}.` : null,
      ],
      destinatarios,
    })).catch(() => {});

  return {
    frete, replay: resultado.replay === true,
    caminho: decisao.caminho, exige_gestor: decisao.exige_gestor,
    tentativas_expiradas_sem_resposta: tentativasExpiradas,
    historico_tentativas: cadeia,
  };
}

// ---------------------------------------------------------------------------
// Disponibilidade do próprio motorista (compatibilidade com o app antigo)
// ---------------------------------------------------------------------------
//
// Pedido do Jordão (2026-12-19): não há mais seletor "Disponível para
// fretes" — motorista aprovado e ativo já nasce ativado para a chamada, e as
// toneladas/tipo da carreta ficam no cadastro da carreta/ativo da frota, não
// no app do motorista. Este endpoint é mantido só para não quebrar o app
// antigo: GET/PUT respondem o estado real (ativado quando aprovado, com
// capacidade/tipo lidos do ativo/composição vinculado) e o PUT aceita o
// payload antigo (disponivel/capacidade_carga_kg/tipo_carreta) sem gravar
// nada — desligar o toggle ou declarar capacidade no app não muda a
// elegibilidade nem o cálculo. O app novo nem precisa chamar este endpoint.

async function buscarMotoristaProprio(supabase, empresaId, motoristaId) {
  const { motorista, error } = await buscarMotoristaDisponibilidade(supabase, {
    motoristaId, empresaId,
  });
  throwDb(error, 'buscar sua disponibilidade');
  if (!motorista) {
    throw new FreightCallError('Cadastro de motorista não encontrado para o seu usuário.', {
      status: 404, code: 'motorista_nao_encontrado',
    });
  }
  return motorista;
}

// Capacidade/tipo do cadastro da carreta/ativo/composição vinculado e ativo
// de um motorista (mesma autoridade de listarCandidatos, para um só).
async function capacidadeEquipamentoVinculado(supabase, empresaId, motoristaId) {
  const vazio = { capacidadeKg: null, equipamento: null };
  const { data: vinculos, error } = await supabase
    .from('driver_vehicle_assignments')
    .select('driver_id, asset_id, composition_id')
    .eq('empresa_id', empresaId)
    .eq('assignment_status', 'active')
    .is('valid_until', null)
    .eq('driver_id', motoristaId);
  if (error || !vinculos?.length) return vazio;
  const vinculo = vinculos[0];
  const [assetRes, compositionRes] = await Promise.all([
    vinculo.asset_id
      ? supabase.from('fleet_assets').select('id, status, useful_capacity_kg, metadata')
        .eq('empresa_id', empresaId).eq('id', vinculo.asset_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    vinculo.composition_id
      ? supabase.from('vehicle_compositions').select('id, status, metadata')
        .eq('empresa_id', empresaId).eq('id', vinculo.composition_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const asset = !assetRes.error && assetRes.data?.status === 'active' ? assetRes.data : null;
  const composition = !compositionRes.error && compositionRes.data?.status === 'active'
    ? compositionRes.data : null;
  return {
    capacidadeKg: capacidadeDoRecurso(asset, 'asset')
      ?? capacidadeDoRecurso(composition, 'composition'),
    equipamento: equipamentoDoRecurso(asset) || equipamentoDoRecurso(composition),
  };
}

function resumirDisponibilidade(motorista, vinculado = {}) {
  const ativado = motorista.status_cadastro === 'aprovado';
  return {
    // Contrato antigo preservado: disponivel reflete o estado real (ativado
    // por padrão quando aprovado), nunca um toggle do app.
    disponivel: ativado,
    ativado,
    // Toneladas/tipo vêm do cadastro da carreta/ativo vinculado; sem cadastro
    // na carreta, null (desconhecido) — não é campo do app do motorista.
    capacidade_carga_kg: vinculado.capacidadeKg ?? null,
    tipo_carreta: vinculado.equipamento ?? null,
    desde: motorista.disponivel_desde || null,
    status: motorista.disponibilidade_status || 'disponivel',
    ate: motorista.disponibilidade_ate || null,
    horario_inicio_min: motorista.horario_chamada_inicio_min ?? null,
    horario_fim_min: motorista.horario_chamada_fim_min ?? null,
    pausa_automatica_descanso: motorista.pausa_automatica_descanso !== false,
    pode_receber_chamada: ativado && avaliarDisponibilidade(motorista).disponivel,
    motivo_indisponibilidade: avaliarDisponibilidade(motorista).motivo,
    // Honestidade sem a 139: status/horário acima são o PADRÃO, não uma
    // preferência gravada. O app usa esta flag para não sobrescrever a
    // preferência local pendente com o padrão do servidor.
    schema_139_pendente: motorista._semMigration139 === true,
  };
}

async function obterDisponibilidade(supabase, { empresaId, motoristaId } = {}) {
  const motorista = await buscarMotoristaProprio(supabase, empresaId, motoristaId);
  const vinculado = await capacidadeEquipamentoVinculado(supabase, empresaId, motoristaId);
  return resumirDisponibilidade(motorista, vinculado);
}

async function atualizarDisponibilidade(supabase, {
  empresaId, motoristaId, disponivel, capacidadeCargaKg, tipoCarreta,
  status, ate, horarioInicioMin, horarioFimMin, fusoOffsetMin, pausaAutomaticaDescanso,
} = {}) {
  // Payload do app antigo é aceito e ignorado (ver comentário da seção):
  // valida só o tipo, para não aceitar lixo em silêncio, e devolve o estado
  // real. App novo pode nem enviar disponivel.
  if (disponivel !== undefined && typeof disponivel !== 'boolean') {
    throw new FreightCallError('Informe se você está disponível para fretes.', {
      status: 422, code: 'disponivel_obrigatorio',
    });
  }
  if (capacidadeCargaKg !== undefined && capacidadeCargaKg !== null) {
    const capacidade = Number(capacidadeCargaKg);
    if (!Number.isFinite(capacidade) || capacidade <= 0) {
      throw new FreightCallError(
        'Capacidade de carga deve ser maior que zero (em kg) e é cadastrada na carreta/ativo da frota.',
        { status: 422, code: 'capacidade_invalida' },
      );
    }
  }
  void tipoCarreta;
  if (status !== undefined && !['disponivel', 'descansando', 'ferias'].includes(status)) {
    throw new FreightCallError('Status de disponibilidade inválido.', {
      status: 422, code: 'status_disponibilidade_invalido',
    });
  }
  for (const [valor, campo] of [[horarioInicioMin, 'horario_inicio_min'], [horarioFimMin, 'horario_fim_min']]) {
    if (valor !== undefined && valor !== null
      && (!Number.isInteger(valor) || valor < 0 || valor > 1439)) {
      throw new FreightCallError('Horário de chamada inválido.', {
        status: 422, code: 'horario_chamada_invalido', details: { campo },
      });
    }
  }
  if (fusoOffsetMin !== undefined
    && (!Number.isInteger(fusoOffsetMin) || fusoOffsetMin < -720 || fusoOffsetMin > 840)) {
    throw new FreightCallError('Fuso horário inválido.', {
      status: 422, code: 'fuso_offset_invalido',
    });
  }
  if (ate !== undefined && ate !== null && Number.isNaN(new Date(ate).getTime())) {
    throw new FreightCallError('Data de retorno inválida.', {
      status: 422, code: 'disponibilidade_ate_invalida',
    });
  }
  if (pausaAutomaticaDescanso !== undefined && typeof pausaAutomaticaDescanso !== 'boolean') {
    throw new FreightCallError('Pausa automática inválida.', {
      status: 422, code: 'pausa_automatica_invalida',
    });
  }
  let motorista = await buscarMotoristaProprio(supabase, empresaId, motoristaId);
  const patch = {};
  // Só o status explícito do app novo muda a disponibilidade. O campo
  // legado `disponivel` do app antigo segue aceito e IGNORADO (contrato de
  // compatibilidade: PUT antigo não desliga ninguém em silêncio).
  void disponivel;
  if (status !== undefined) patch.disponibilidade_status = status;
  if (ate !== undefined) patch.disponibilidade_ate = ate;
  if (horarioInicioMin !== undefined) patch.horario_chamada_inicio_min = horarioInicioMin;
  if (horarioFimMin !== undefined) patch.horario_chamada_fim_min = horarioFimMin;
  if (fusoOffsetMin !== undefined) patch.fuso_offset_min = fusoOffsetMin;
  if (pausaAutomaticaDescanso !== undefined) patch.pausa_automatica_descanso = pausaAutomaticaDescanso;
  if (Object.keys(patch).length) {
    // Patch novo sem a 139 NUNCA simula sucesso: nada foi gravado, então a
    // resposta é erro explícito de migration pendente (503) e o app mantém
    // a preferência local como pendente de sincronização. Patch só-legado
    // (disponivel/capacidade/tipo, ignorados por contrato) não entra aqui e
    // segue com sucesso honesto + schema_139_pendente no resumo.
    if (motorista._semMigration139) throw erroSchema139Ausente();
    const upd = await supabase.from('motoristas').update(patch).eq('empresa_id', empresaId).eq('id', motoristaId);
    throwDb(upd.error, 'atualizar sua disponibilidade');
    motorista = { ...motorista, ...patch };
  }
  const vinculado = await capacidadeEquipamentoVinculado(supabase, empresaId, motoristaId);
  return resumirDisponibilidade(motorista, vinculado);
}

module.exports = {
  FreightCallError,
  STATUS_CHAMADA,
  calcularCaminhoes,
  listarCandidatos,
  avaliarDisponibilidade,
  preview,
  criarChamada,
  despacharChamadaAprovada,
  listarChamadas,
  cancelarChamada,
  rechamarChamada,
  proporInsercaoManual,
  minhasOfertas,
  aceitarOferta,
  recusarOferta,
  obterDisponibilidade,
  atualizarDisponibilidade,
  // Exportados para teste/diagnóstico:
  expirarChamadasVencidas,
  deterministicUuid,
  ehSchemaAusente,
  ehColuna132Ausente,
  ehColuna139Ausente,
  sanitizarMensagemDb,
  normalizarEquipamento,
  equipamentoCompativel,
  normalizarPontosColeta,
  alocarFracoes,
  distribuirFracoes,
  aplicarFiltrosEscolha,
  remuneracaoOferta,
  distanciaKm,
};
