const test = require('node:test');
const assert = require('node:assert/strict');
const {
  montarEmailCadastroMotorista,
  enviarEmailCadastroMotorista,
} = require('../services/motoristaCadastroEmailService');

test('e-mail de cadastro traz dados, código, instruções e validação', () => {
  const email = montarEmailCadastroMotorista({
    nome: 'Pedro <Teste>', email: 'pedro@x.com', empresaNome: 'Bravo',
    codigoConvite: 'MATO-ABC123', cpf: '52998224725', placaVeiculo: 'ABC1D23', codigoValidacao: '123456',
  });
  assert.match(email.texto, /MATO-ABC123/);
  assert.match(email.texto, /Tenho código da empresa/);
  assert.match(email.texto, /informe o código de validação do e-mail: 123456/);
  assert.doesNotMatch(email.texto, /link de validação/);
  assert.doesNotMatch(email.texto, /outro e-mail|http/);
  assert.match(email.texto, /código sozinho não libera/);
  assert.match(email.texto, /\*\*\*\.\*\*\*\.247-25/);
  assert.doesNotMatch(email.html, /Pedro <Teste>/);
  assert.match(email.html, /Pedro &lt;Teste&gt;/);
});

test('envio único com dados + OTP, sem segundo e-mail', async () => {
  const supabase = {
    auth: { admin: { generateLink: async () => ({ data: { properties: { email_otp: '654321' } }, error: null }) } },
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return { data: { nome: 'Bravo', codigo_convite: 'MATO-ABC123' }, error: null };
        },
      };
    },
  };
  let enviado = null;
  let confirmacao = null;
  const r = await enviarEmailCadastroMotorista(supabase, {
    empresaId: 'emp-1', nome: 'Pedro', email: 'pedro@x.com', cpf: '52998224725',
  }, {
    enviarEmail: async (msg, deps) => {
      enviado = { msg, deps };
      return { enviado: true, canal: 'smtp' };
    },
    enviarCodigoConfirmacao: async (email) => { confirmacao = email; return { enviado: true }; },
  });
  assert.equal(r.enviado, true);
  assert.equal(r.confirmacao_enviada, true);
  assert.match(enviado.msg.texto, /MATO-ABC123/);
  assert.equal(enviado.deps.usarSmtpSalvo, true);
  assert.equal(confirmacao, null);
  assert.match(enviado.msg.texto, /654321/);
});

test('reenvio de validação manda o código no e-mail próprio (sem link Supabase)', async () => {
  const { enviarCodigoValidacaoMotorista } = require('../services/motoristaCadastroEmailService');
  const supabase = { auth: { admin: { generateLink: async () => ({ data: { properties: { email_otp: '112233' } }, error: null }) } } };
  let msg = null;
  const r = await enviarCodigoValidacaoMotorista(supabase, 'pedro@x.com', {
    enviarEmail: async (m) => { msg = m; return { enviado: true }; },
  });
  assert.equal(r.enviado, true);
  assert.match(msg.texto, /112233/);
  assert.doesNotMatch(msg.texto, /http/);
});

test('busca pré-cadastro só de motorista ativo com senha temporária', async () => {
  const { buscarMotoristaPreCadastro } = require('../services/motoristaCadastroEmailService');
  const linhas = [
    { id: '1', email: 'Pedro@X.com', tipo: 'motorista', status: 'ativo', senha_temporaria: true },
    { id: '2', email: 'outro@x.com', tipo: 'motorista', status: 'ativo', senha_temporaria: true },
  ];
  const supabase = { from: () => {
    const chain = { select: () => chain, eq: () => chain, ilike: () => chain,
      then: (resolve) => resolve({ data: linhas, error: null }) };
    return chain;
  } };
  const achado = await buscarMotoristaPreCadastro(supabase, ' pedro@x.com ');
  assert.equal(achado.id, '1');
  assert.equal(await buscarMotoristaPreCadastro(supabase, 'ninguem@x.com'), null);
});

test('e-mail de cadastro destaca o código de validação no topo', () => {
  const email = montarEmailCadastroMotorista({ nome: 'Pedro', email: 'p@x.com', empresaNome: 'Bravo', codigoConvite: 'MATO-1', codigoValidacao: '998877' });
  assert.match(email.texto, /SEU CÓDIGO DE VALIDAÇÃO DO E-MAIL: 998877/);
});

test('e-mail com código de 8 dígitos diz 8 números, nunca 6', async () => {
  const email = montarEmailCadastroMotorista({ nome: 'Pedro', email: 'p@x.com', empresaNome: 'Bravo', codigoConvite: 'MATO-1', codigoValidacao: '12345678' });
  assert.match(email.texto, /código de 8 números/);
  assert.doesNotMatch(email.texto, /6 números/);
  assert.doesNotMatch(email.html, /6 números/);

  const { enviarCodigoValidacaoMotorista } = require('../services/motoristaCadastroEmailService');
  const supabase = { auth: { admin: { generateLink: async () => ({ data: { properties: { email_otp: '87654321' } }, error: null }) } } };
  let msg = null;
  const r = await enviarCodigoValidacaoMotorista(supabase, 'pedro@x.com', {
    enviarEmail: async (m) => { msg = m; return { enviado: true }; },
  });
  assert.equal(r.enviado, true);
  assert.match(msg.texto, /87654321/);
  assert.match(msg.texto, /código de 8 números/);
  assert.doesNotMatch(msg.texto, /6 números/);
  assert.match(msg.html, /código de 8 números/);
  assert.doesNotMatch(msg.html, /6 números/);
});
