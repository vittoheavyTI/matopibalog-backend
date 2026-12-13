// Mensagens padrão do Zod vêm em inglês ("Invalid input: expected string,
// received undefined"); o contrato da API é pt-BR, então traduzimos as
// issues genéricas e preservamos mensagens customizadas dos schemas.
const mensagemPtBr = (issue) => {
  const msg = issue.message || '';
  if (/^Invalid input: expected/i.test(msg) || issue.code === 'invalid_type') {
    return issue.received === 'undefined' || /received undefined/i.test(msg)
      ? 'Campo obrigatório.'
      : 'Valor inválido para este campo.';
  }
  if (/^Too small/i.test(msg)) return 'Valor abaixo do mínimo permitido.';
  if (/^Too big/i.test(msg)) return 'Valor acima do máximo permitido.';
  if (/^Invalid (string|email|url|uuid)/i.test(msg)) return 'Formato inválido.';
  return msg;
};

const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const errors = result.error.issues.map((e) => ({
      campo: e.path.join('.') || 'body',
      mensagem: mensagemPtBr(e),
    }));
    return res.status(400).json({ message: 'Dados inválidos.', errors });
  }
  req.body = result.data;
  next();
};

module.exports = validate;
