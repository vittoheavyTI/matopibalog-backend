const test = require('node:test');
const assert = require('node:assert/strict');

const { enviarEmail, habilitado, statusEmail } = require('../services/emailService');

// http spy que registra chamadas — os testes NUNCA tocam a rede real.
function spyHttp(resposta = { data: { id: 'email-123' } }) {
  const chamadas = [];
  return {
    chamadas,
    post: async (url, body, opts) => { chamadas.push({ url, body, opts }); return resposta; },
  };
}

const MSG = { para: 'admin@empresa.com', assunto: 'Fatura vencida', texto: 'Regularize.' };

test('DESLIGADO por padrão (sem env) → não envia, não toca a rede', async () => {
  const http = spyHttp();
  const r = await enviarEmail(MSG, { http, env: {} });
  assert.equal(r.enviado, false);
  assert.equal(r.motivo, 'desabilitado');
  assert.equal(http.chamadas.length, 0);
});

test('opt-in sem RESEND_API_KEY → sem_api_key, não toca a rede', async () => {
  const http = spyHttp();
  const r = await enviarEmail(MSG, { http, env: { EMAIL_ENVIO_HABILITADO: 'true' } });
  assert.equal(r.enviado, false);
  assert.equal(r.motivo, 'sem_api_key');
  assert.equal(http.chamadas.length, 0);
});

test('payload inválido → payload_invalido', async () => {
  const http = spyHttp();
  const r = await enviarEmail({ para: '', assunto: '', texto: '' }, { http, env: { EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k' } });
  assert.equal(r.motivo, 'payload_invalido');
  assert.equal(http.chamadas.length, 0);
});

test('opt-in + api key mas sem remetente → sem_remetente', async () => {
  const http = spyHttp();
  const r = await enviarEmail(MSG, { http, env: { EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k' } });
  assert.equal(r.motivo, 'sem_remetente');
  assert.equal(http.chamadas.length, 0);
});

test('habilitado + credencial + remetente → envia via http mock com Bearer', async () => {
  const http = spyHttp();
  const env = { EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k-secreta', EMAIL_REMETENTE: 'no-reply@matopibalog.com.br' };
  const r = await enviarEmail(MSG, { http, env });
  assert.equal(r.enviado, true);
  assert.equal(r.id, 'email-123');
  assert.equal(http.chamadas.length, 1);
  const c = http.chamadas[0];
  assert.equal(c.url, 'https://api.resend.com/emails');
  assert.equal(c.body.from, 'no-reply@matopibalog.com.br');
  assert.equal(c.body.to, 'admin@empresa.com');
  assert.equal(c.opts.headers.Authorization, 'Bearer k-secreta');
});

test('erro de rede → best-effort, não lança', async () => {
  const http = { post: async () => { throw new Error('timeout'); } };
  const env = { EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k', EMAIL_REMETENTE: 'x@y.com' };
  const r = await enviarEmail(MSG, { http, env });
  assert.equal(r.enviado, false);
  assert.equal(r.motivo, 'erro_envio');
});

test('habilitado(): exige opt-in, api key E remetente válido', () => {
  assert.equal(habilitado({}), false);
  assert.equal(habilitado({ EMAIL_ENVIO_HABILITADO: 'true' }), false);
  assert.equal(habilitado({ RESEND_API_KEY: 'k' }), false);
  assert.equal(habilitado({ EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k' }), false);
  assert.equal(habilitado({ EMAIL_ENVIO_HABILITADO: ' true ', RESEND_API_KEY: 'k', EMAIL_REMETENTE: 'no-reply@matopibalog.com.br' }), true);
});

test('statusEmail: só booleanos, sem chave nem remetente', () => {
  const st = statusEmail({ EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'segredo', EMAIL_REMETENTE: 'no-reply@matopibalog.com.br' });
  assert.deepEqual(st, { envio_habilitado: true, provedor_configurado: true, remetente_configurado: true, pronto: true });
  assert.equal(JSON.stringify(st).includes('segredo'), false);
  assert.equal(JSON.stringify(st).includes('no-reply'), false);
});

test('Resend 2xx sem id ou com error → enviado:false (sem falso sucesso)', async () => {
  const env = { EMAIL_ENVIO_HABILITADO: 'true', RESEND_API_KEY: 'k', EMAIL_REMETENTE: 'x@y.com' };
  const semId = await enviarEmail(MSG, { http: spyHttp({ data: {} }), env });
  assert.equal(semId.enviado, false);
  assert.equal(semId.motivo, 'erro_provedor');
  const comErro = await enviarEmail(MSG, { http: spyHttp({ data: { error: { name: 'validation_error' } } }), env });
  assert.equal(comErro.enviado, false);
  assert.equal(comErro.codigo, 'validation_error');
});

const { statusEmailAssinaturas } = require('../services/emailService');
function supabaseFake(smtp) {
  return { from: (tabela) => ({ select: () => ({ eq: () => tabela === 'configuracoes'
    ? { maybeSingle: async () => ({ data: { dados: { integracao_smtp: smtp } }, error: null }) }
    : { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) } }) }) };
}
test('assinaturas reutiliza SMTP salvo sem expor segredo no status', async () => {
  const smtp = { host: 'smtp.exemplo.com', port: '587', user: 'no-reply@exemplo.com', pass: 'segredo-smtp' };
  const st = await statusEmailAssinaturas({ env: {}, supabase: supabaseFake(smtp), empresaId: 'e1' });
  assert.equal(st.pronto, true); assert.equal(st.canal, 'smtp');
  assert.equal(JSON.stringify(st).includes('segredo-smtp'), false);
  let enviado;
  const r = await enviarEmail(MSG, { env: {}, supabase: supabaseFake(smtp), empresaId: 'e1', usarSmtpSalvo: true,
    transporteSmtp: { sendMail: async (m) => { enviado = m; return { messageId: 'smtp-1', accepted: [MSG.para], rejected: [] }; } } });
  assert.equal(r.enviado, true); assert.equal(r.canal, 'smtp'); assert.equal(enviado.from, 'no-reply@exemplo.com');
});
test('SMTP salvo incompleto não envia nem finge sucesso', async () => {
  const r = await enviarEmail(MSG, { env: {}, supabase: supabaseFake({ host: 'smtp.exemplo.com' }), usarSmtpSalvo: true,
    transporteSmtp: { sendMail: async () => { throw new Error('não deveria chamar'); } } });
  assert.deepEqual(r, { enviado: false, motivo: 'email_nao_configurado' });
});
