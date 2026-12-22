const { z } = require('zod');

// Chamada de frete estilo Uber (migration 129). Mesmo idioma de schemas/fretes.js:
// null/'' = campo não enviado (o painel manda null quando o campo está vazio e
// z.coerce.number() converteria null para 0).
const vazioComoIndefinido = (schema) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), schema);

const pesoTotalSchema = vazioComoIndefinido(
  z.coerce.number({ invalid_type_error: 'Peso total deve ser um número.' })
    .positive('Peso total deve ser maior que zero.')
    .max(1000000, 'Peso total acima do limite operacional.')
);

// Multi-coleta: cada ponto é uma fazenda/local com seu peso; o peso total da
// chamada é a soma dos pontos (o service recusa divergência se peso_total_kg
// também vier). endereco é opcional (nome identifica o ponto).
const pontoColetaSchema = z.object({
  nome: z.string().trim().min(2, 'Nome do ponto de coleta é obrigatório.').max(300),
  endereco: vazioComoIndefinido(z.string().trim().max(300).optional()),
  // Localização colada na Mesa (WhatsApp/Google Maps/coordenadas) já
  // extraída no painel; o service valida o par e a faixa.
  latitude: vazioComoIndefinido(z.coerce.number().min(-90).max(90).optional()),
  longitude: vazioComoIndefinido(z.coerce.number().min(-180).max(180).optional()),
  peso_kg: vazioComoIndefinido(
    z.coerce.number({ error: 'Peso do ponto de coleta deve ser um número.' })
      .positive('Peso do ponto de coleta deve ser maior que zero.')
      .max(1000000, 'Peso do ponto de coleta acima do limite operacional.')
  ),
});

const pontosColetaSchema = vazioComoIndefinido(
  z.array(pontoColetaSchema)
    .max(50, 'Pontos de coleta acima do limite (50).')
    .optional()
);

// Equipamento/carreta pedido (texto livre, ex.: "Graneleiro"). Com
// exigir_equipamento=true só motoristas compatíveis recebem a chamada; sem
// exigir, compatíveis vêm primeiro no cálculo (preferencial).
const equipamentoSchema = vazioComoIndefinido(
  z.string().trim().min(1).max(80, 'Equipamento acima do limite.').optional()
);

// Peso total OU pontos de coleta: um dos dois precisa vir (com pontos, o
// peso é a soma). A divergência entre os dois é validada no service, que é
// a fonte única da regra.
const exigirPesoOuPontos = (dados, ctx) => {
  const temPeso = dados.peso_total_kg !== undefined;
  const temPontos = Array.isArray(dados.pontos_coleta) && dados.pontos_coleta.length > 0;
  if (!temPeso && !temPontos) {
    ctx.addIssue({
      code: 'custom',
      path: ['peso_total_kg'],
      message: 'Informe o peso total da carga ou os pontos de coleta com o peso de cada um.',
    });
  }
};

// Campos da Mesa que o controller/service já consumiam mas o schema NÃO
// declarava: como validate() substitui req.body pelo resultado do Zod, eles
// eram descartados em silêncio (valor por tonelada virava fixo, escopo e
// coordenadas da origem nunca chegavam). Declarados aqui = contrato real.
const camposMesaSchema = {
  modalidade_valor: vazioComoIndefinido(
    z.enum(['valor_fixo_caminhao', 'valor_por_tonelada'], {
      error: 'Modalidade de valor inválida.',
    }).optional()
  ),
  valor_unitario: vazioComoIndefinido(
    z.coerce.number({ invalid_type_error: 'Valor unitário deve ser um número.' })
      .nonnegative('Valor unitário não pode ser negativo.')
      .optional()
  ),
  escopo_motoristas: vazioComoIndefinido(
    z.enum(['frota_propria', 'externo_autonomo', 'frota_e_externo'], {
      error: 'Escopo de motoristas inválido.',
    }).optional()
  ),
  origem_latitude: vazioComoIndefinido(z.coerce.number().min(-90).max(90).optional()),
  origem_longitude: vazioComoIndefinido(z.coerce.number().min(-180).max(180).optional()),
  // Filtros de escolha dos caminhões (Mesa): capacidade mínima da carreta,
  // distância máxima até a origem e motoristas desmarcados pelo operador.
  capacidade_minima_kg: vazioComoIndefinido(
    z.coerce.number().positive('Capacidade mínima deve ser maior que zero.')
      .max(200000, 'Capacidade mínima acima do limite operacional.').optional()
  ),
  distancia_maxima_km: vazioComoIndefinido(
    z.coerce.number().positive('Distância máxima deve ser maior que zero.')
      .max(5000, 'Distância máxima acima do limite operacional.').optional()
  ),
  motoristas_excluidos_ids: vazioComoIndefinido(
    z.array(z.string().uuid('Motorista inválido na exclusão.'))
      .max(200, 'Exclusão de motoristas acima do limite.')
      .optional()
  ),
};

const previewFreightCallSchema = z.object({
  ...camposMesaSchema,
  peso_total_kg: pesoTotalSchema.optional(),
  pontos_coleta: pontosColetaSchema,
  equipamento: equipamentoSchema,
  exigir_equipamento: z.boolean().optional().default(false),
  // Compatibilidade: aceito e ignorado — motorista aprovado e ativo já
  // participa da chamada, sem seletor de disponibilidade no app.
  somente_disponiveis: z.boolean().optional().default(true),
  incluir_em_viagem: z.boolean().optional().default(false),
}).superRefine(exigirPesoOuPontos);

const createFreightCallSchema = z.object({
  ...camposMesaSchema,
  origem: z.string().min(2, 'Origem é obrigatória.').max(300),
  destino: z.string().min(2, 'Destino é obrigatório.').max(300),
  carga_descricao: vazioComoIndefinido(z.string().max(500).optional()),
  observacao_lancamento: vazioComoIndefinido(z.string().max(1000).optional()),
  cliente_contratante: vazioComoIndefinido(z.string().max(300).optional()),
  peso_total_kg: pesoTotalSchema.optional(),
  pontos_coleta: pontosColetaSchema,
  equipamento: equipamentoSchema,
  exigir_equipamento: z.boolean().optional().default(false),
  valor_por_caminhao: vazioComoIndefinido(
    z.coerce.number({ invalid_type_error: 'Valor por caminhão deve ser um número.' })
      .nonnegative('Valor por caminhão não pode ser negativo.')
      .optional()
  ),
  validade_minutos: vazioComoIndefinido(
    z.coerce.number().int('Validade deve ser em minutos inteiros.')
      .min(1, 'Validade mínima de 1 minuto.')
      .max(1440, 'Validade máxima de 1440 minutos (24h).')
      .optional()
  ),
  client_request_id: vazioComoIndefinido(
    z.string().uuid('Identificador da requisição inválido.').optional()
  ),
  // Compatibilidade: aceito e ignorado (ver previewFreightCallSchema).
  somente_disponiveis: z.boolean().optional().default(true),
  incluir_em_viagem: z.boolean().optional().default(false),
  motorista_ids: vazioComoIndefinido(
    z.array(z.string().uuid('Motorista inválido na seleção.'))
      .max(200, 'Seleção de motoristas acima do limite.')
      .optional()
  ),
}).superRefine(exigirPesoOuPontos);

// Re-chamada: validade nova opcional e alterações materiais opcionais
// (valor/rota/peso). Sem alteração, reaproveita tudo da chamada encerrada.
const rechamarFreightCallSchema = z.object({
  validade_minutos: vazioComoIndefinido(
    z.coerce.number().int('Validade deve ser em minutos inteiros.')
      .min(1, 'Validade mínima de 1 minuto.')
      .max(1440, 'Validade máxima de 1440 minutos (24h).')
      .optional()
  ),
  alteracoes: z.object({
    origem: vazioComoIndefinido(z.string().trim().min(2).max(300).optional()),
    destino: vazioComoIndefinido(z.string().trim().min(2).max(300).optional()),
    peso_total_kg: pesoTotalSchema.optional(),
    valor_unitario: vazioComoIndefinido(z.coerce.number().nonnegative().optional()),
    valor_por_caminhao: vazioComoIndefinido(z.coerce.number().nonnegative().optional()),
  }).optional().default({}),
}).optional().default({});

// Inserção manual anti-fraude: motorista + motivo obrigatório (auditoria).
const insercaoManualSchema = z.object({
  motorista_id: z.string().uuid('Motorista inválido.'),
  motivo: z.string().trim().min(5, 'Informe o motivo da inserção manual (obrigatório para auditoria).').max(500),
  client_request_id: vazioComoIndefinido(z.string().uuid('Identificador da requisição inválido.').optional()),
});

const declineFreightCallOfferSchema = z.object({
  reason: vazioComoIndefinido(z.string().max(500).optional()),
}).optional().default({});

// Compatibilidade com o app antigo: o seletor "Disponível para fretes" não
// existe mais (aprovado e ativo já nasce ativado) e toneladas/tipo da
// carreta ficam no cadastro da carreta/ativo da frota. Os campos abaixo são
// aceitos e ignorados pelo service; o app novo pode nem enviar disponivel.
const disponibilidadeSchema = z.object({
  disponivel: z.boolean().optional(),
  status: z.enum(['disponivel','descansando','ferias']).optional(),
  ate: z.union([z.null(), z.string().datetime()]).optional(),
  horario_inicio_min: z.union([z.null(), z.number().int().min(0).max(1439)]).optional(),
  horario_fim_min: z.union([z.null(), z.number().int().min(0).max(1439)]).optional(),
  fuso_offset_min: z.number().int().min(-720).max(840).optional(),
  pausa_automatica_descanso: z.boolean().optional(),
  // Ignorado: capacidade é do cadastro da carreta, não do app do motorista.
  capacidade_carga_kg: z.union([
    z.null(),
    z.coerce.number({ invalid_type_error: 'Capacidade de carga deve ser um número.' })
      .positive('Capacidade de carga deve ser maior que zero (em kg).')
      .max(200000, 'Capacidade de carga acima do limite operacional.'),
  ]).optional(),
  // Ignorado: tipo de carreta é do cadastro da carreta/ativo vinculado.
  tipo_carreta: z.union([
    z.null(),
    z.string().trim().max(80, 'Tipo de carreta acima do limite.'),
  ]).optional(),
});

module.exports = {
  previewFreightCallSchema,
  createFreightCallSchema,
  rechamarFreightCallSchema,
  insercaoManualSchema,
  declineFreightCallOfferSchema,
  disponibilidadeSchema,
};
