const { z } = require('zod');
const { TIPOS_RELATO } = require('../services/mapaVivo/mapaVivoDomain');

const latitude = z.coerce.number({ invalid_type_error: 'Latitude inválida.' })
  .min(-90, 'Latitude fora do intervalo.')
  .max(90, 'Latitude fora do intervalo.');
const longitude = z.coerce.number({ invalid_type_error: 'Longitude inválida.' })
  .min(-180, 'Longitude fora do intervalo.')
  .max(180, 'Longitude fora do intervalo.');

// Relato do motorista durante a viagem. Sem empresa/cliente/valor por
// desenho: .strict() recusa qualquer campo comercial que tentem enviar.
const registrarRelatoSchema = z.object({
  tipo: z.enum(TIPOS_RELATO, { message: 'Tipo de relato inválido.' }),
  latitude,
  longitude,
  observacao: z.string().trim().max(160, 'Observação muito longa.').optional(),
  frete_id: z.string().uuid('Frete inválido.').optional(),
}).strict();

const consultaRaioSchema = z.object({
  latitude,
  longitude,
  raio_km: z.coerce.number().min(1).max(200).optional(),
});

const consultaRotaSchema = z.object({
  origem_latitude: latitude,
  origem_longitude: longitude,
  destino_latitude: latitude,
  destino_longitude: longitude,
  corredor_km: z.coerce.number().min(1).max(100).optional(),
});

// Contrato do painel (PR #828): GET /estradas/rotas?origem=&destino=
// [&origem_latitude=&origem_longitude=] — destino_latitude/longitude
// aceitos se um dia o painel passar (hoje não passa).
const estradasRotasSchema = z.object({
  origem: z.string().trim().min(1, 'Informe a origem.').max(300),
  destino: z.string().trim().min(1, 'Informe o destino.').max(300),
  origem_latitude: latitude.optional(),
  origem_longitude: longitude.optional(),
  destino_latitude: latitude.optional(),
  destino_longitude: longitude.optional(),
});

const buscaLocaisSchema = z.object({
  q: z.string().trim().min(3, 'Digite pelo menos 3 letras.').max(120),
});

const trechoSchema = z.object({
  origem_latitude: latitude,
  origem_longitude: longitude,
  destino_latitude: latitude,
  destino_longitude: longitude,
});

module.exports = {
  registrarRelatoSchema, consultaRaioSchema, consultaRotaSchema, estradasRotasSchema,
  buscaLocaisSchema, trechoSchema,
};
