const { z } = require('zod');

// Trata null/'' como "campo não enviado" — o modal do painel manda null quando KM
// está vazio, e z.coerce.number() converteria null para 0 (reprovando no positive
// ou gravando KM 0 indevido).
const vazioComoIndefinido = (schema) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), schema);

// Modalidade de cálculo: valor_fixo | por_km | por_tonelada (+ tonelada_km
// legado compatível). Ausente → tratada como 'valor_fixo' no controller,
// preservando o contrato de clientes antigos (app/APK que não enviam o
// campo). null/'' viram undefined para não reprovar no enum.
const modalidadeSchema = vazioComoIndefinido(
  z.enum(['valor_fixo', 'por_km', 'por_tonelada', 'tonelada_km'], { invalid_type_error: 'Modalidade inválida.' }).optional()
);

const valorKmSchema = vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'Valor por km deve ser um número.' }).positive('Valor por km deve ser maior que zero.').optional());
const valorToneladaSchema = vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'Valor por tonelada deve ser um número.' }).positive('Valor por tonelada deve ser maior que zero.').optional());

// Regra condicional compartilhada por create/update:
//  - modalidade 'tonelada_km' exige toneladas > 0 e valor_tonelada_km > 0
//    (o valor_frete é calculado na finalização, então não é exigido aqui);
//  - modalidade 'valor_fixo' (ou ausente no create) exige valor_frete > 0.
// No update, valor_frete e os campos de tonelada só são cobrados quando o próprio
// update declara a modalidade — edição parcial de outros campos não é bloqueada.
const aplicarRegraModalidade = (data, ctx, { exigirValorFixo }) => {
  const exigir = (campo, mensagem) => {
    if (data[campo] === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [campo], message: mensagem });
    }
  };
  if (data.modalidade_calculo === 'tonelada_km') {
    exigir('toneladas', 'Informe as toneladas para frete por tonelada/km.');
    exigir('valor_tonelada_km', 'Informe o valor por tonelada/km.');
  } else if (data.modalidade_calculo === 'por_km') {
    exigir('valor_km', 'Informe o valor por km rodado.');
  } else if (data.modalidade_calculo === 'por_tonelada') {
    exigir('toneladas', 'Informe as toneladas para frete por tonelada.');
    exigir('valor_tonelada', 'Informe o valor por tonelada.');
  } else if (exigirValorFixo && (data.valor_frete === undefined || data.valor_frete === null)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['valor_frete'], message: 'Valor do frete deve ser maior que zero.' });
  }
};

// PR-G2: KM inicial/final são OPCIONAIS na criação (são preenchidos depois / na
// finalização). null/'' viram undefined para não coagir a 0 e reprovar no positive.
// PR-1 tonelada/km: valor_frete passa a ser OPCIONAL no create (exigido só na
// modalidade valor_fixo, via superRefine); na modalidade tonelada_km ele é
// calculado na finalização.
const createFreteSchema = z.object({
  // UUID estavel gerado pelo cliente para a intencao de criacao. A unicidade
  // persistente por tenant converge retries sem depender de estado em memoria.
  client_request_id: z.string().uuid('Identificador da requisição inválido.').optional(),
  origem: z.string().min(2, 'Origem é obrigatória.').max(200),
  destino: z.string().min(2, 'Destino é obrigatório.').max(200),
  km_inicial: vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'KM inicial deve ser um número.' }).positive('KM inicial deve ser maior que zero.').optional()),
  km_final: vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'KM final deve ser um número.' }).positive('KM final deve ser maior que zero.').optional()),
  valor_frete: vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'Valor do frete deve ser um número.' }).positive('Valor do frete deve ser maior que zero.').optional()),
  modalidade_calculo: modalidadeSchema,
  toneladas: vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'Toneladas deve ser um número.' }).positive('Toneladas deve ser maior que zero.').optional()),
  valor_tonelada_km: vazioComoIndefinido(z.coerce.number({ invalid_type_error: 'Valor por tonelada/km deve ser um número.' }).positive('Valor por tonelada/km deve ser maior que zero.').optional()),
  valor_km: valorKmSchema,
  valor_tonelada: valorToneladaSchema,
  quem_recebeu: z.enum(['proprietario', 'motorista']).optional(),
  motorista_id: z.string().uuid('ID do motorista inválido.').optional(),
  unidade_operacional_id: z.string().uuid('ID da unidade operacional inválido.').optional(),
  odometro_obrigatorio: z.boolean().optional(),
  // Data do lançamento (Mesa/painel): sem isto o zod descartava e o frete
  // caía no mês do servidor, sumindo do período de Relatórios.
  data: vazioComoIndefinido(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.').optional()),
  // Estimativa da Mesa: sanitizada no service; sem declarar aqui, o zod
  // descartava e a estimativa nunca persistia.
  rota_estimativa: z.record(z.any()).optional(),
}).superRefine((data, ctx) => aplicarRegraModalidade(data, ctx, { exigirValorFixo: true }));

// Whitelist da edição: somente campos editáveis pelo painel.
// motorista_id, empresa_id e placa NÃO são editáveis via update.
const updateFreteSchema = z.object({
  origem: z.string().min(2).max(200).optional(),
  destino: z.string().min(2).max(200).optional(),
  km_inicial: vazioComoIndefinido(z.coerce.number().positive('KM inicial deve ser maior que zero.').optional()),
  km_final: vazioComoIndefinido(z.coerce.number().positive('KM final deve ser maior que zero.').optional()),
  valor_frete: z.coerce.number().nonnegative('Valor do frete não pode ser negativo.').optional(),
  modalidade_calculo: modalidadeSchema,
  toneladas: vazioComoIndefinido(z.coerce.number().positive('Toneladas deve ser maior que zero.').optional()),
  valor_tonelada_km: vazioComoIndefinido(z.coerce.number().positive('Valor por tonelada/km deve ser maior que zero.').optional()),
  valor_km: valorKmSchema,
  valor_tonelada: valorToneladaSchema,
  quem_recebeu: z.enum(['proprietario', 'motorista']).optional(),
  status: z.enum(['ativo', 'finalizado', 'cancelado', 'pendente']).optional(),
  data: vazioComoIndefinido(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.').optional()),
})
  .refine((data) => Object.keys(data).length > 0, { message: 'Nenhum campo fornecido para atualização.' })
  // No update só exige valor_fixo quando a própria requisição muda a modalidade
  // para valor_fixo — edição parcial de outros campos não é bloqueada.
  .superRefine((data, ctx) => aplicarRegraModalidade(data, ctx, { exigirValorFixo: data.modalidade_calculo === 'valor_fixo' }));

const campoCorrecaoFinanceiraSchema = z.object({
  modalidade_calculo: modalidadeSchema,
  toneladas: vazioComoIndefinido(z.coerce.number().positive('Toneladas deve ser maior que zero.').optional()),
  valor_tonelada_km: vazioComoIndefinido(z.coerce.number().positive('Valor por tonelada/km deve ser maior que zero.').optional()),
  valor_km: valorKmSchema,
  valor_tonelada: valorToneladaSchema,
  valor_frete: vazioComoIndefinido(z.coerce.number().nonnegative('Valor do frete nao pode ser negativo.').optional()),
  km_inicial: vazioComoIndefinido(z.coerce.number().positive('KM inicial deve ser maior que zero.').optional()),
  km_final: vazioComoIndefinido(z.coerce.number().positive('KM final deve ser maior que zero.').optional()),
}).strict();

const correcaoFinanceiraFreteSchema = z.object({
  fields: campoCorrecaoFinanceiraSchema.refine((data) => Object.keys(data).length > 0, {
    message: 'Informe ao menos um campo financeiro para corrigir.',
  }),
  reason: z.string().trim().min(8, 'Informe o motivo da correcao.').max(500),
  request_id: z.string().trim().min(8).max(128),
}).strict();

// Estimativa de viagem/frete (sem persistir): mesmos insumos do cálculo
// canônico; distancia_km é a distância estimada da rota quando ainda não há
// KM final. motorista_id só é usado por interno estimando para um motorista.
const estimativaFreteSchema = z.object({
  modalidade_calculo: modalidadeSchema,
  valor_frete: vazioComoIndefinido(z.coerce.number().positive('Valor do frete deve ser maior que zero.').optional()),
  toneladas: vazioComoIndefinido(z.coerce.number().positive('Toneladas deve ser maior que zero.').optional()),
  valor_tonelada_km: vazioComoIndefinido(z.coerce.number().positive('Valor por tonelada/km deve ser maior que zero.').optional()),
  valor_km: valorKmSchema,
  valor_tonelada: valorToneladaSchema,
  km_inicial: vazioComoIndefinido(z.coerce.number().positive('KM inicial deve ser maior que zero.').optional()),
  km_final: vazioComoIndefinido(z.coerce.number().positive('KM final deve ser maior que zero.').optional()),
  distancia_km: vazioComoIndefinido(z.coerce.number().positive('Distância deve ser maior que zero.').optional()),
  motorista_id: z.string().uuid('ID do motorista inválido.').optional(),
}).superRefine((data, ctx) => aplicarRegraModalidade(data, ctx, { exigirValorFixo: true }));

module.exports = { createFreteSchema, updateFreteSchema, correcaoFinanceiraFreteSchema, estimativaFreteSchema };
