'use strict';

// Preparo para a Reforma Tributária do Consumo (EC 132/2023 + LC 214/2025,
// com alterações da LC 227/2026) — macrofrente de dez/2026, vigência jan/2027.
//
// Escopo deliberado: PREPARO, não apuração nem emissão fiscal.
// - Perfil fiscal da empresa e parâmetros tributários editáveis por vigência.
// - Simulador de impacto no frete/margem, sempre rotulado como estimativa.
// - Calendário de obrigações da transição com alertas por proximidade.
// - Campos de destaque CBS/IBS preparados para CT-e/NF-e/MDF-e, sem emitir
//   nada: o gate fiscal (homologação + contador) continua fechado.
//
// Alíquotas que dependem de regulamentação NÃO são cravadas como definitivas:
// viram parâmetro editável com a fonte e o estado (calculada/pendente).
// Fontes oficiais detalhadas em docs/REFORMA_TRIBUTARIA_2027.md.

class ReformaTributariaError extends Error {
  constructor(status, message, code = 'reforma_tributaria_error') {
    super(message);
    this.name = 'ReformaTributariaError';
    this.status = status;
    this.code = code;
  }
}

const invalido = (message) => new ReformaTributariaError(422, message, 'invalid_fiscal_config');

// Fases da transição (ADCT arts. 124-133; LC 214/2025 arts. 343-348).
// icmsIssFator: fração das alíquotas de ICMS/ISS que permanece (art. 128 do
// ADCT: 9/10 em 2029 ... 6/10 em 2032; extinção em 2033, art. 129).
const FASES = Object.freeze([
  Object.freeze({
    id: 'teste_2026',
    rotulo: '2026 — ano de teste',
    vigenciaInicio: '2026-01-01',
    vigenciaFim: '2026-12-31',
    cbsAliquota: 0.9, // LC 214/2025, art. 346
    ibsEstadualAliquota: 0.1, // LC 214/2025, art. 343
    ibsMunicipalAliquota: 0,
    pisCofinsVigente: true,
    icmsIssFator: 1,
    recolhimento: 'dispensado_se_obrigacoes_acessorias', // art. 348, § 1º
    observacao: 'Destaque CBS/IBS nos documentos; recolhimento dispensado para quem cumpre as obrigações acessórias. Alíquotas de teste não se aplicam ao Simples Nacional (art. 348, III, c).',
  }),
  Object.freeze({
    id: 'cbs_plena_2027_2028',
    rotulo: '2027–2028 — CBS plena, PIS/Cofins extintos',
    vigenciaInicio: '2027-01-01',
    vigenciaFim: '2028-12-31',
    // Alíquota de referência da CBS calculada pelo TCU em 11,3% para 2027
    // (28/10/2026); a fixação é do Senado Federal por resolução (LC 214/2025,
    // art. 349) — parâmetro editável até a publicação. Em 2027–2028 cobra-se
    // a referência menos 0,1 p.p. (art. 347).
    cbsReferencia: 11.3,
    cbsReducaoTransicao: 0.1,
    ibsEstadualAliquota: 0.05, // art. 344
    ibsMunicipalAliquota: 0.05, // art. 344
    pisCofinsVigente: false,
    icmsIssFator: 1,
    recolhimento: 'regular',
    observacao: 'CBS substitui PIS/Pasep e Cofins; IPI a zero (exceto Zona Franca de Manaus) e Imposto Seletivo a partir de 2027. ICMS/ISS seguem integrais nesta fase.',
  }),
  Object.freeze({
    id: 'transicao_2029_2032',
    rotulo: '2029–2032 — IBS sobe, ICMS/ISS descem',
    vigenciaInicio: '2029-01-01',
    vigenciaFim: '2032-12-31',
    cbsReferencia: null, // recalculada ano a ano (arts. 349-369)
    ibsEstadualReferencia: null, // idem; alíquota do destino (UF/município)
    ibsMunicipalReferencia: null,
    pisCofinsVigente: false,
    icmsIssFatoresPorAno: Object.freeze({ 2029: 0.9, 2030: 0.8, 2031: 0.7, 2032: 0.6 }),
    recolhimento: 'regular',
    observacao: 'ICMS e ISS reduzidos a 9/10, 8/10, 7/10 e 6/10 das alíquotas; IBS cobrado pela alíquota de referência do destino.',
  }),
  Object.freeze({
    id: 'pleno_2033',
    rotulo: '2033 — modelo pleno',
    vigenciaInicio: '2033-01-01',
    vigenciaFim: null,
    cbsReferencia: null,
    ibsEstadualReferencia: null,
    ibsMunicipalReferencia: null,
    pisCofinsVigente: false,
    icmsIssFator: 0,
    recolhimento: 'regular',
    observacao: 'ICMS e ISS extintos; restam CBS (União), IBS (Estados/Municípios) e Imposto Seletivo.',
  }),
]);

const REGIMES = Object.freeze([
  'nao_definido',
  'simples_nacional', // CBS/IBS dentro do DAS
  'simples_hibrido', // Simples com CBS/IBS pelo regime regular (por fora)
  'lucro_presumido',
  'lucro_real',
  'mei',
]);

const UFS = Object.freeze([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

// Parâmetros editáveis pela empresa (com o contador). Null = ainda não
// definido/regulamentado; o simulador avisa em vez de inventar número.
const PARAMETROS_PADRAO = Object.freeze({
  // Referência CBS 2027 calculada pelo TCU (11,3%); pendente de resolução do
  // Senado. Editável assim que publicada.
  cbsReferencia2027: 11.3,
  cbsReferenciaFonte: 'TCU, cálculo aprovado em 28/10/2026; fixação pelo Senado Federal pendente',
  // IBS de referência 2029+ depende de cálculo TCU/Senado e da alíquota do
  // ente de destino — sem valor definitivo nesta data.
  ibsEstadualReferencia2029: null,
  ibsMunicipalReferencia2029: null,
  // Carga atual da operação de frete (informada pelo contador da empresa).
  aliquotaPisCofinsAtual: null, // ex.: 3,65 (cumulativo) ou 9,25 (não cumulativo)
  aliquotaIcmsFrete: null, // transporte intermunicipal/interestadual
  aliquotaIssFrete: null, // transporte intramunicipal
  // Créditos: percentual estimado dos custos creditáveis que vira crédito
  // CBS/IBS no regime regular (não cumulatividade ampla, art. 47). O crédito
  // de combustível monofásico NÃO é percentual sobre o valor pago (arts.
  // 172-180): entra como valor manual estimado por período/frete.
  percentualCustosCreditaveis: null,
  // Crédito presumido na contratação de transportador autônomo PF não
  // contribuinte/MEI (art. 169): percentuais definidos anualmente por ato
  // conjunto MF/CGIBS até setembro, vigendo no ano seguinte.
  creditoPresumidoAutonomoCbs: null,
  creditoPresumidoAutonomoIbs: null,
  // Split payment (arts. 31-35): segregação no pagamento. Implantação
  // gradual; obrigatoriedade depende de ato RFB/CGIBS — acompanhar.
  splitPaymentAtivo: false,
  // Destaque CBS/IBS nos documentos fiscais da empresa (preparo; a emissão
  // em produção continua atrás do gate fiscal/homologação).
  destaqueDocumentosAtivo: false,
});

const PERFIL_PADRAO = Object.freeze({
  regime: 'nao_definido',
  cnaePrincipal: null,
  uf: null,
  municipio: null,
  codigoMunicipioIbge: null,
  inscricaoEstadual: null,
  crt: null, // Código de Regime Tributário do documento fiscal (1 Simples, 3 regular...)
  emiteCte: false,
  emiteMdfe: false,
  emiteNfe: false,
  contadorResponsavel: null,
  observacoes: null,
});

const CALENDARIO = Object.freeze([
  { data: '2026-08-03', titulo: 'Destaque CBS/IBS obrigatório no CT-e, CT-e OS, MDF-e e NF-e (regime regular)', fonte: 'Ato Conjunto RFB/CGIBS nº 4/2026', acao: 'Conferir com o emissor/contador se os documentos já destacam CBS 0,9% e IBS 0,1%.' },
  { data: '2026-10-15', titulo: 'Fim do prazo de opção pelo Simples Nacional para 2027', fonte: 'Resolução CGSN nº 194/2026 (Receita Federal/CGIBS)', acao: 'Registrar a decisão tomada com o contador no perfil fiscal.' },
  { data: '2026-10-30', titulo: 'Fim do prazo de opção pelo regime regular de CBS/IBS (Simples híbrido) para o 1º semestre de 2027', fonte: 'Resolução CGSN nº 194/2026 (Receita Federal/CGIBS)', acao: 'Registrar a decisão tomada com o contador no perfil fiscal.' },
  { data: '2026-12-15', titulo: 'Prazo para o Senado fixar a alíquota de referência da CBS de 2027 (TCU calculou 11,3%)', fonte: 'TCU (28/10/2026); LC 214/2025, art. 349', acao: 'Atualizar o parâmetro cbsReferencia2027 com a resolução publicada.' },
  { data: '2026-12-20', titulo: 'Fim do prazo para cancelar a opção pelo Simples/regime regular feita em 2026', fonte: 'Resolução CGSN nº 194/2026 (CGIBS)', acao: 'Última janela de arrependimento da escolha para 2027.' },
  { data: '2027-01-01', titulo: 'CBS plena entra; PIS/Pasep e Cofins extintos; IBS 0,05% + 0,05%; destaque passa a valer também para o Simples Nacional', fonte: 'ADCT art. 126; LC 214/2025, arts. 344 e 347; Ato Conjunto RFB/CGIBS nº 4/2026', acao: 'Preço do frete e contratos já devem refletir a CBS; validar destaque no CT-e.' },
  { data: '2027-02-02', titulo: 'Início previsto da cobrança do Imposto Seletivo (alíquotas de 2027 na MP nº 1.399/2026, pendente de conversão)', fonte: 'LC 214/2025, arts. 409-424 e Anexo XVII; MP 1.399/2026', acao: 'Caminhão fora do IS; picapes/utilitários entram — impacto na compra de veículos leves.' },
  { data: '2027-03-01', titulo: 'Nova janela de opção pelo regime regular de CBS/IBS (efeitos no 2º semestre de 2027)', fonte: 'Receita Federal (orientação Simples Nacional 2027)', acao: 'Reavaliar Simples puro x híbrido com os números do 1º trimestre.' },
  { data: '2027-09-30', titulo: 'Divulgação dos percentuais do crédito presumido do transportador autônomo para 2028', fonte: 'LC 214/2025, art. 169, § 4º', acao: 'Atualizar os parâmetros de crédito presumido (CBS/IBS).' },
  { data: '2028-01-01', titulo: 'Split payment: implantação gradual/facultativa em 2027 e obrigatoriedade prevista a partir de 2028 (confirmar ato RFB/CGIBS)', fonte: 'LC 214/2025, arts. 31-35', acao: 'Alinhar fluxo de caixa: o tributo é segregado no pagamento, não no vencimento.' },
  { data: '2029-01-01', titulo: 'Começa a redução de ICMS/ISS (9/10) e o IBS pela alíquota de referência do destino', fonte: 'ADCT art. 128; LC 214/2025, arts. 349-369', acao: 'Parametrizar IBS estadual/municipal de destino e revisar precificação por rota.' },
  { data: '2033-01-01', titulo: 'ICMS e ISS extintos; modelo CBS + IBS + Imposto Seletivo pleno', fonte: 'ADCT art. 129', acao: 'Encerrar rotinas e obrigações dos tributos extintos.' },
].map(Object.freeze));

function fasePorAno(ano) {
  if (!Number.isInteger(ano) || ano < 2026 || ano > 2040) {
    throw invalido('Ano de vigência inválido (informe um ano a partir de 2026).');
  }
  if (ano === 2026) return FASES[0];
  if (ano <= 2028) return FASES[1];
  if (ano <= 2032) return FASES[2];
  return FASES[3];
}

function icmsIssFatorDoAno(ano) {
  const fase = fasePorAno(ano);
  if (fase.icmsIssFatoresPorAno) return fase.icmsIssFatoresPorAno[ano];
  return fase.icmsIssFator;
}

// Alíquotas CBS/IBS aplicáveis no ano, combinando fase + parâmetros da
// empresa. Retorna null onde a alíquota ainda depende de regulamentação.
function aliquotasDoAno(ano, parametros = PARAMETROS_PADRAO) {
  const fase = fasePorAno(ano);
  if (fase.id === 'teste_2026') {
    return { cbs: fase.cbsAliquota, ibsEstadual: fase.ibsEstadualAliquota, ibsMunicipal: 0, pendentes: [] };
  }
  if (fase.id === 'cbs_plena_2027_2028') {
    const ref = parametros.cbsReferencia2027;
    return {
      cbs: ref == null ? null : Math.round(Math.max(0, ref - fase.cbsReducaoTransicao) * 10000) / 10000,
      ibsEstadual: fase.ibsEstadualAliquota,
      ibsMunicipal: fase.ibsMunicipalAliquota,
      pendentes: ref == null ? ['cbsReferencia2027'] : [],
    };
  }
  const pendentes = [];
  if (parametros.cbsReferencia2027 == null) pendentes.push('cbsReferencia2027');
  if (parametros.ibsEstadualReferencia2029 == null) pendentes.push('ibsEstadualReferencia2029');
  if (parametros.ibsMunicipalReferencia2029 == null) pendentes.push('ibsMunicipalReferencia2029');
  return {
    // Sem referência própria de 2029+, usa a de 2027 como cenário editável —
    // nunca como alíquota definitiva (o simulador rotula como estimativa).
    cbs: parametros.cbsReferencia2027,
    ibsEstadual: parametros.ibsEstadualReferencia2029,
    ibsMunicipal: parametros.ibsMunicipalReferencia2029,
    pendentes,
  };
}

const numeroOuNulo = (valor, campo, { min = 0, max = 100 } = {}) => {
  if (valor == null || valor === '') return null;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw invalido(`Campo ${campo} inválido (informe um número entre ${min} e ${max}).`);
  }
  return n;
};

const textoOuNulo = (valor, campo, max = 120) => {
  if (valor == null || valor === '') return null;
  const t = String(valor).trim();
  if (!t) return null;
  if (t.length > max) throw invalido(`Campo ${campo} muito longo (máximo ${max} caracteres).`);
  return t;
};

function normalizarPerfil(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalido('Perfil fiscal inválido.');
  const regime = input.regime == null || input.regime === '' ? 'nao_definido' : String(input.regime);
  if (!REGIMES.includes(regime)) throw invalido(`Regime tributário desconhecido: ${regime}.`);
  const uf = textoOuNulo(input.uf, 'uf', 2);
  if (uf && !UFS.includes(uf.toUpperCase())) throw invalido(`UF inválida: ${uf}.`);
  const cnae = textoOuNulo(input.cnaePrincipal, 'cnaePrincipal', 12);
  if (cnae && !/^\d{2}\.?\d{2}-?\d\/\d{2}$|^\d{7}$/.test(cnae)) {
    throw invalido('CNAE principal inválido (use o formato 4930-2/02 ou 4930202).');
  }
  const crt = input.crt == null || input.crt === '' ? null : Number(input.crt);
  if (crt != null && (!Number.isInteger(crt) || crt < 1 || crt > 4)) throw invalido('CRT inválido (1 a 4).');
  return {
    regime,
    cnaePrincipal: cnae,
    uf: uf ? uf.toUpperCase() : null,
    municipio: textoOuNulo(input.municipio, 'municipio', 80),
    codigoMunicipioIbge: textoOuNulo(input.codigoMunicipioIbge, 'codigoMunicipioIbge', 7),
    inscricaoEstadual: textoOuNulo(input.inscricaoEstadual, 'inscricaoEstadual', 20),
    crt,
    emiteCte: input.emiteCte === true,
    emiteMdfe: input.emiteMdfe === true,
    emiteNfe: input.emiteNfe === true,
    contadorResponsavel: textoOuNulo(input.contadorResponsavel, 'contadorResponsavel', 120),
    observacoes: textoOuNulo(input.observacoes, 'observacoes', 500),
  };
}

function normalizarParametros(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalido('Parâmetros tributários inválidos.');
  const base = { ...PARAMETROS_PADRAO };
  for (const campo of [
    'cbsReferencia2027', 'ibsEstadualReferencia2029', 'ibsMunicipalReferencia2029',
    'aliquotaPisCofinsAtual', 'aliquotaIcmsFrete', 'aliquotaIssFrete',
    'percentualCustosCreditaveis', 'creditoPresumidoAutonomoCbs', 'creditoPresumidoAutonomoIbs',
  ]) {
    if (campo in input) base[campo] = numeroOuNulo(input[campo], campo);
  }
  if ('cbsReferenciaFonte' in input) {
    base.cbsReferenciaFonte = textoOuNulo(input.cbsReferenciaFonte, 'cbsReferenciaFonte', 200);
  }
  if ('splitPaymentAtivo' in input) base.splitPaymentAtivo = input.splitPaymentAtivo === true;
  if ('destaqueDocumentosAtivo' in input) base.destaqueDocumentosAtivo = input.destaqueDocumentosAtivo === true;
  return base;
}

const arredondar = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Simulador de impacto no frete/margem. ESTIMATIVA para precificação e
// conversa com o contador — não é apuração. Base de cálculo = valor da
// operação sem CBS/IBS e, na transição, sem ICMS/ISS/PIS/Cofins
// (LC 214/2025, art. 12, § 2º, I e V). Transporte de carga: local da
// operação é a entrega ao destinatário (art. 11, VII) — IBS do destino.
function simularImpactoFrete(input = {}, perfil = PERFIL_PADRAO, parametros = PARAMETROS_PADRAO) {
  const ano = Number(input.ano ?? 2027);
  const fase = fasePorAno(ano);
  const valorFrete = numeroOuNulo(input.valorFrete, 'valorFrete', { min: 0, max: 1e9 });
  if (!valorFrete) throw invalido('Informe o valor do frete para simular.');
  const custosCreditaveis = numeroOuNulo(input.custosCreditaveis, 'custosCreditaveis', { min: 0, max: 1e9 }) || 0;
  const valorAutonomo = numeroOuNulo(input.valorAutonomo, 'valorAutonomo', { min: 0, max: 1e9 }) || 0;
  const creditoCombustivelManual = numeroOuNulo(input.creditoCombustivelManual, 'creditoCombustivelManual', { min: 0, max: 1e9 }) || 0;
  const margemAtualPct = numeroOuNulo(input.margemAtualPct, 'margemAtualPct', { min: -100, max: 100 });

  const aliquotas = aliquotasDoAno(ano, parametros);
  const avisos = [
    'Estimativa para precificação — não é apuração nem substitui o contador.',
  ];
  if (aliquotas.pendentes.length) {
    avisos.push(`Alíquota(s) ainda dependente(s) de regulamentação/parâmetro: ${aliquotas.pendentes.join(', ')}. Resultado parcial.`);
  }
  if (ano >= 2027 && parametros.cbsReferencia2027 != null) {
    avisos.push('CBS usa a alíquota de referência parametrizada (TCU 11,3% para 2027, pendente de resolução do Senado).');
  }

  const simplesPuro = perfil.regime === 'simples_nacional' || perfil.regime === 'mei';
  if (simplesPuro) {
    avisos.push('Simples Nacional puro/MEI: CBS e IBS recolhidos dentro do DAS; o destaque no documento não gera débito separado. Avalie o regime híbrido com o contador.');
  }
  if (fase.id === 'teste_2026') {
    avisos.push('2026 é ano de teste: destaque obrigatório (regime regular), recolhimento dispensado para quem cumpre as obrigações acessórias; PIS/Cofins e ICMS/ISS seguem integrais.');
    if (simplesPuro) avisos.push('As alíquotas de teste de 2026 não se aplicam ao Simples Nacional.');
  }

  const pct = (aliquota) => (aliquota == null ? null : arredondar(valorFrete * aliquota / 100));
  const cbs = simplesPuro && ano >= 2027 ? null : pct(aliquotas.cbs);
  const ibsEstadual = simplesPuro && ano >= 2027 ? null : pct(aliquotas.ibsEstadual);
  const ibsMunicipal = simplesPuro && ano >= 2027 ? null : pct(aliquotas.ibsMunicipal);

  const fatorIcmsIss = icmsIssFatorDoAno(ano);
  const aliquotaIcmsIss = parametros.aliquotaIcmsFrete ?? parametros.aliquotaIssFrete;
  const icmsIssResidual = aliquotaIcmsIss == null
    ? null
    : arredondar(valorFrete * aliquotaIcmsIss * fatorIcmsIss / 100);
  if (aliquotaIcmsIss == null && fatorIcmsIss > 0) {
    avisos.push('Informe a alíquota atual de ICMS (ou ISS) do frete nos parâmetros para comparar a carga residual da transição.');
  }
  const pisCofins = fase.pisCofinsVigente
    ? (parametros.aliquotaPisCofinsAtual == null ? null : pct(parametros.aliquotaPisCofinsAtual))
    : 0;
  if (fase.pisCofinsVigente && parametros.aliquotaPisCofinsAtual == null) {
    avisos.push('Informe a alíquota atual de PIS/Cofins nos parâmetros para comparar com a CBS.');
  }

  // Créditos estimados (regime regular): custos creditáveis x alíquota
  // combinada CBS+IBS, limitado ao débito; combustível monofásico só pelo
  // valor manual (crédito por quantidade x alíquota específica, art. 47, § 4º
  // c/c arts. 172-180 — nunca percentual sobre o preço do posto).
  const aliquotaCombinada = [aliquotas.cbs, aliquotas.ibsEstadual, aliquotas.ibsMunicipal]
    .reduce((soma, a) => soma + (a || 0), 0);
  let creditosCustos = 0;
  if (!simplesPuro && custosCreditaveis > 0) {
    const percentual = parametros.percentualCustosCreditaveis ?? 100;
    creditosCustos = arredondar(custosCreditaveis * percentual / 100 * aliquotaCombinada / 100);
    if (parametros.percentualCustosCreditaveis == null) {
      avisos.push('Créditos estimados assumindo 100% dos custos informados como creditáveis; ajuste o percentual nos parâmetros.');
    }
  }
  let creditoPresumidoAutonomo = 0;
  if (!simplesPuro && valorAutonomo > 0) {
    const pctPresumido = (parametros.creditoPresumidoAutonomoCbs || 0)
      + (parametros.creditoPresumidoAutonomoIbs || 0);
    if (pctPresumido > 0) {
      // Art. 169, § 3º: percentual sobre o valor líquido fiscal
      // (valor pago menos o próprio crédito) — aproximação direta aqui.
      creditoPresumidoAutonomo = arredondar(valorAutonomo * pctPresumido / (100 + pctPresumido));
    } else {
      avisos.push('Crédito presumido do autônomo (art. 169) sem percentual parametrizado: percentuais são definidos anualmente por ato MF/CGIBS.');
    }
  }
  if (creditoCombustivelManual > 0) {
    avisos.push('Crédito de combustível informado manualmente (monofásico por quantidade); confira o valor destacado na nota do fornecedor.');
  }
  const creditosTotais = arredondar(creditosCustos + creditoPresumidoAutonomo + creditoCombustivelManual);

  const debitosNovos = [cbs, ibsEstadual, ibsMunicipal].reduce((s, v) => s + (v || 0), 0);
  const cargaNovaLiquida = simplesPuro && ano >= 2027
    ? null
    : arredondar(Math.max(0, debitosNovos - creditosTotais) + (icmsIssResidual || 0) + (pisCofins || 0));
  const cargaAtual = (parametros.aliquotaPisCofinsAtual == null && aliquotaIcmsIss == null)
    ? null
    : arredondar(valorFrete * ((parametros.aliquotaPisCofinsAtual || 0) + (aliquotaIcmsIss || 0)) / 100);
  const diferenca = cargaNovaLiquida == null || cargaAtual == null
    ? null
    : arredondar(cargaNovaLiquida - cargaAtual);
  // Preço para manter o mesmo líquido após a carga nova (gross-up simples).
  const aliquotaEfetivaNova = cargaNovaLiquida == null ? null : cargaNovaLiquida / valorFrete;
  const precoSugerido = aliquotaEfetivaNova == null || aliquotaEfetivaNova >= 1
    ? null
    : arredondar((valorFrete - (cargaAtual || 0)) / (1 - aliquotaEfetivaNova));
  const margemNovaPct = margemAtualPct == null || diferenca == null
    ? null
    : arredondar(margemAtualPct - (diferenca / valorFrete) * 100);

  return {
    estimativa: true,
    ano,
    fase: { id: fase.id, rotulo: fase.rotulo },
    regime: perfil.regime,
    valorFrete,
    aliquotas: {
      cbs: aliquotas.cbs, ibsEstadual: aliquotas.ibsEstadual, ibsMunicipal: aliquotas.ibsMunicipal,
      icmsIssFator: fatorIcmsIss,
    },
    debitos: { cbs, ibsEstadual, ibsMunicipal, icmsIssResidual, pisCofins },
    creditos: {
      custosCreditaveis: creditosCustos,
      presumidoAutonomo: creditoPresumidoAutonomo,
      combustivelManual: creditoCombustivelManual,
      total: creditosTotais,
    },
    cargaAtualEstimada: cargaAtual,
    cargaNovaLiquidaEstimada: cargaNovaLiquida,
    diferencaEstimada: diferenca,
    precoSugeridoManterLiquido: precoSugerido,
    margemAtualPct,
    margemNovaEstimadaPct: margemNovaPct,
    splitPayment: parametros.splitPaymentAtivo
      ? 'Ativo nos parâmetros: CBS/IBS segregados no pagamento (fluxo de caixa), sem mudar o valor do tributo.'
      : 'Inativo nos parâmetros: recolhimento no vencimento da apuração.',
    avisos,
  };
}

// Campos de destaque CBS/IBS PREPARADOS para o documento fiscal. Não emite,
// não assina, não transmite: a emissão em produção exige homologação do
// leiaute (NT CT-e/NF-e RTC) e validação do contador — gate fiscal fechado.
function montarDestaqueDocumento(input = {}, perfil = PERFIL_PADRAO, parametros = PARAMETROS_PADRAO) {
  const tipo = String(input.tipo || 'CT-e');
  if (!['CT-e', 'CT-e OS', 'MDF-e', 'NF-e', 'NFS-e'].includes(tipo)) {
    throw invalido(`Tipo de documento não suportado no preparo: ${tipo}.`);
  }
  const ano = Number(input.ano ?? 2027);
  fasePorAno(ano);
  const valor = numeroOuNulo(input.valorOperacao, 'valorOperacao', { min: 0, max: 1e9 });
  if (!valor) throw invalido('Informe o valor da operação para preparar o destaque.');
  const aliquotas = aliquotasDoAno(ano, parametros);
  const campo = (aliquota) => (aliquota == null
    ? { aliquota: null, valor: null, pendenteRegulamentacao: true }
    : { aliquota, valor: arredondar(valor * aliquota / 100) });
  return {
    documento: tipo,
    ano,
    valorOperacao: valor,
    localOperacao: tipo.startsWith('CT-e')
      ? 'Entrega/disponibilização ao destinatário constante no documento fiscal (LC 214/2025, art. 11, VII) — IBS do destino'
      : 'Destino da operação (LC 214/2025, art. 11)',
    cstCbsIbs: null, // código de situação tributária: definir no leiaute/homologação
    cClassTrib: null, // código de classificação tributária: idem
    cbs: campo(aliquotas.cbs),
    ibsEstadual: campo(aliquotas.ibsEstadual),
    ibsMunicipal: campo(aliquotas.ibsMunicipal),
    regime: perfil.regime,
    destaqueAtivoNosParametros: parametros.destaqueDocumentosAtivo === true,
    emissao: 'bloqueada_gate_fiscal',
    aviso: 'Campos preparados para conferência com o contador/emissor. Nenhum documento é emitido por esta tela; emissão em produção só após homologação do leiaute e validação fiscal.',
  };
}

function calendarioComStatus(hoje = new Date()) {
  const hojeIso = hoje.toISOString().slice(0, 10);
  return CALENDARIO.map((item) => {
    const dias = Math.round((Date.parse(item.data) - Date.parse(hojeIso)) / 86400000);
    return {
      ...item,
      diasRestantes: dias,
      status: dias < 0 ? 'passado' : dias <= 90 ? 'proximo' : 'futuro',
    };
  });
}

const isMissingTable = (error) => Boolean(error) && (
  error.code === '42P01' || error.code === 'PGRST205'
  || /empresa_configuracao_fiscal/.test(String(error.message || ''))
    && /not exist|schema cache|Could not find/.test(String(error.message || ''))
);

// Leitura com fallback pré-migration: sem a tabela (096), devolve padrões
// com available=false e o painel/simulador seguem funcionando; a escrita
// fica bloqueada com erro claro (503), sem regressão no restante do sistema.
async function obterConfiguracao(supabase, { empresaId }) {
  const { data, error } = await supabase
    .from('empresa_configuracao_fiscal')
    .select('perfil, parametros, updated_at, updated_by')
    .eq('empresa_id', empresaId)
    .maybeSingle();
  if (error) {
    if (isMissingTable(error)) {
      return {
        available: false,
        perfil: { ...PERFIL_PADRAO },
        parametros: { ...PARAMETROS_PADRAO },
        updatedAt: null,
        updatedBy: null,
      };
    }
    throw error;
  }
  return {
    available: true,
    perfil: normalizarPerfil(data?.perfil || {}),
    parametros: normalizarParametros(data?.parametros || {}),
    updatedAt: data?.updated_at || null,
    updatedBy: data?.updated_by || null,
  };
}

async function salvarConfiguracao(supabase, { empresaId, actorId, perfil, parametros }) {
  const perfilNormalizado = normalizarPerfil(perfil || {});
  const parametrosNormalizados = normalizarParametros(parametros || {});
  const atual = await obterConfiguracao(supabase, { empresaId });
  if (!atual.available) {
    throw new ReformaTributariaError(
      503,
      'Configuração fiscal aguardando a migration 096 em produção.',
      'fiscal_migration_pending',
    );
  }
  const { data, error } = await supabase
    .from('empresa_configuracao_fiscal')
    .upsert({
      empresa_id: empresaId,
      perfil: perfilNormalizado,
      parametros: parametrosNormalizados,
      updated_by: actorId || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'empresa_id' })
    .select('perfil, parametros, updated_at, updated_by')
    .single();
  if (error) {
    if (isMissingTable(error)) {
      throw new ReformaTributariaError(
        503,
        'Configuração fiscal aguardando a migration 096 em produção.',
        'fiscal_migration_pending',
      );
    }
    throw error;
  }
  // Auditoria §12: antes/depois de cada alteração de perfil/parâmetros.
  const { error: erroEvento } = await supabase
    .from('empresa_configuracao_fiscal_events')
    .insert({
      empresa_id: empresaId,
      previous_config: { perfil: atual.perfil, parametros: atual.parametros },
      new_config: { perfil: perfilNormalizado, parametros: parametrosNormalizados },
      actor_id: actorId || null,
    });
  if (erroEvento && !isMissingTable(erroEvento)) throw erroEvento;
  return {
    available: true,
    perfil: normalizarPerfil(data.perfil || {}),
    parametros: normalizarParametros(data.parametros || {}),
    updatedAt: data.updated_at,
    updatedBy: data.updated_by,
    anterior: { perfil: atual.perfil, parametros: atual.parametros },
  };
}

module.exports = {
  ReformaTributariaError,
  FASES,
  REGIMES,
  UFS,
  PARAMETROS_PADRAO,
  PERFIL_PADRAO,
  CALENDARIO,
  fasePorAno,
  icmsIssFatorDoAno,
  aliquotasDoAno,
  normalizarPerfil,
  normalizarParametros,
  simularImpactoFrete,
  montarDestaqueDocumento,
  calendarioComStatus,
  obterConfiguracao,
  salvarConfiguracao,
};
