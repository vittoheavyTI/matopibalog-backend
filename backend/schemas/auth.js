const { z } = require('zod');

// O catálogo legado contém IDs UUID-shaped sem bits RFC de versão/variante
// (ex.: 00000000-0000-0000-0000-000000000002). Validamos o formato completo
// sem rejeitar esses IDs já publicados.
const planoIdSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'Plano inválido.'
);

const loginSchema = z.object({
  email: z.string().email('E-mail inválido.'),
  senha: z.string().min(1, 'Informe a senha.'),
  client_type: z.enum(['web', 'android', 'ios', 'api']).optional(),
  device_id: z.string().max(255).nullable().optional(),
  device_label: z.string().max(120).nullable().optional(),
});

const registerSchema = z.object({
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres.').max(100),
  email: z.string().email('E-mail inválido.'),
  senha: z.string().min(8, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').regex(/^(?=.*[A-Za-zÀ-ÿ])(?=.*\d).+$/, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').max(100),
  // O register público SEMPRE cria motorista (convite) ou autônomo (sem
  // convite); 'proprietario'/'admin' eram aceitos e silenciosamente
  // ignorados. Agora são rejeitados na validação em vez de fingir efeito.
  tipo: z.enum(['motorista']).optional(),
  codigo_convite: z.string().max(20).optional(),
  plano_id: planoIdSchema.optional(),
  cpf: z.string().max(20).optional(),
  documento_billing: z.string().max(20).optional(),
  documento: z.string().max(20).optional(),
  cnpj: z.string().max(20).optional(),
  placa_veiculo: z.string().max(20).optional(),
  // Fluxo "Autônomo com administrador": dados opcionais do admin a ser criado
  // vinculado à mesma empresa autônoma. Só nome+email; a senha é temporária,
  // gerada no backend. Ignorado no fluxo vinculado (com código de convite).
  administrador: z.object({
    nome: z.string().min(2, 'Nome do administrador deve ter pelo menos 2 caracteres.').max(100),
    email: z.string().email('E-mail do administrador inválido.'),
  }).optional(),
});

// Normaliza (trim + caixa baixa) ANTES de validar: ' User@X.com ' e
// 'user@x.com' são a mesma conta para envio e para a chave do rate limit.
const emailNormalizadoSchema = z.string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.string().email('E-mail inválido.'));

const esqueceuSenhaSchema = z.object({
  email: emailNormalizadoSchema,
});

const confirmarOtpSchema = z.object({
  email: emailNormalizadoSchema,
  codigo: z.string().regex(/^\d{6,8}$/, 'Informe o código enviado ao seu e-mail.'), // OTP Supabase: 6-8 dígitos conforme configuração
});

const resetSenhaSchema = z.object({
  // Troca voluntária (Minha conta) prova a atual; troca obrigatória de
  // senha temporária não envia e segue como antes.
  senha_atual: z.string().min(1).max(100).optional(),
  nova_senha: z.string().min(8, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').regex(/^(?=.*[A-Za-zÀ-ÿ])(?=.*\d).+$/, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.'),
});

const registerEmpresaSchema = z.object({
  nome: z.string().min(2, 'Nome do responsável obrigatório.').max(100),
  email: z.string().email('E-mail inválido.'),
  senha: z.string().min(8, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').regex(/^(?=.*[A-Za-zÀ-ÿ])(?=.*\d).+$/, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').max(100),
  empresa: z.string().min(2, 'Nome da empresa obrigatório.').max(150),
  cnpj: z.string().max(20).optional(),
  telefone: z.string().max(20).optional(),
  // plano_id (UUID do catálogo público) tem precedência; `plano` (alias legado) é fallback.
  plano_id: planoIdSchema.optional(),
  plano: z.enum(['basico', 'profissional', 'empresarial']).optional(),
  // Código promocional opcional (mega-frente comercial). Validado/aplicado no
  // controller; código inválido NÃO bloqueia o cadastro.
  codigo_promocional: z.string().max(40).optional(),
});

const validarCodigoMotoristaSchema = z.object({
  codigo_convite: z.string().min(4, 'Informe o código da empresa.').max(20),
});

const reivindicarMotoristaSchema = z.object({
  codigo_convite: z.string().min(4, 'Informe o código da empresa.').max(20),
  email: emailNormalizadoSchema,
  cpf: z.string().min(11, 'Informe o CPF.').max(20),
  senha: z.string().min(8, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').regex(/^(?=.*[A-Za-zÀ-ÿ])(?=.*\d).+$/, 'Use uma senha com pelo menos 8 caracteres, com letras e números. Símbolo não é obrigatório.').max(100),
});

module.exports = { loginSchema, registerSchema, esqueceuSenhaSchema, confirmarOtpSchema, resetSenhaSchema, registerEmpresaSchema, validarCodigoMotoristaSchema, reivindicarMotoristaSchema };
