const test = require('node:test');
const assert = require('node:assert/strict');
const {
  montarEmailCadastroMotorista,
  enviarEmailCadastroMotorista,
} = require('../services/motoristaCadastroEmailService');

test('e-mail de cadastro traz dados, código, instruções e validação', () => {
  const email = montarEmailCadastroMotorista({
    nome: 'Pedro <Teste>', email: 'pedro@x.com', empresaNome: 'Bravo',
    codigoConvite: 'MATO-ABC123', cpf: '52998224725', placaVeiculo: 'ABC1D23',
  });
  assert.match(email.texto, /MATO-ABC123/);
  assert.match(email.texto, /Tenho código da empresa/);
  assert.match(email.texto, /validar este e-mail/);
  assert.match(email.texto, /código sozinho não libera/);
  assert.match(email.texto, /\*\*\*\.\*\*\*\.247-25/);
  assert.doesNotMatch(email.html, /Pedro <Teste>/);
  assert.match(email.html, /Pedro &lt;Teste&gt;/);
});

test('envio busca empresa/código e dispara dados + confirmação', async () => {
  const supabase = {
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
    env: { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' },
    criarClienteAnon: () => ({
      auth: {
        resend: async (payload) => { confirmacao = payload; return { error: null }; },
      },
    }),
  });
  assert.equal(r.enviado, true);
  assert.equal(r.confirmacao_enviada, true);
  assert.match(enviado.msg.texto, /MATO-ABC123/);
  assert.equal(enviado.deps.usarSmtpSalvo, true);
  assert.equal(confirmacao.type, 'signup');
  assert.equal(confirmacao.email, 'pedro@x.com');
});
