const { createClient } = require('@supabase/supabase-js');

function clienteAnonimo() {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  return createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function enviarCodigoConfirmacao(email, { cliente = clienteAnonimo() } = {}) {
  const destino = String(email || '').trim().toLowerCase();
  if (!cliente || !destino) return { enviado: false, motivo: 'canal_nao_configurado' };
  try {
    const { error } = await cliente.auth.signInWithOtp({
      email: destino,
      options: { shouldCreateUser: false },
    });
    if (error) return { enviado: false, motivo: error.message || 'erro_envio' };
    return { enviado: true };
  } catch (err) {
    return { enviado: false, motivo: err.message || 'erro_envio' };
  }
}

async function verificarCodigoConfirmacao(email, codigo, { cliente = clienteAnonimo() } = {}) {
  const destino = String(email || '').trim().toLowerCase();
  const token = String(codigo || '').replace(/\D/g, '');
  if (!cliente) return { ok: false, status: 503, message: 'Confirmação indisponível agora. Tente novamente.' };
  if (!destino || token.length !== 6) {
    return { ok: false, status: 422, message: 'Informe o código de 6 números enviado ao seu e-mail.' };
  }
  try {
    // Código de confirmação de cadastro (resend signup) verifica como
    // 'signup' e preserva a senha definida no cadastro. O fallback 'email'
    // cobre o motorista pré-cadastrado pela empresa, que ainda vai definir
    // a própria senha após validar o e-mail.
    let { data, error } = await cliente.auth.verifyOtp({ email: destino, token, type: 'signup' });
    if (error || !data || !data.user) {
      ({ data, error } = await cliente.auth.verifyOtp({ email: destino, token, type: 'email' }));
    }
    if (error || !data || !data.user) {
      return { ok: false, status: 401, message: 'Código inválido ou expirado. Peça um novo código.' };
    }
    // Não devolvemos sessão: confirmar e-mail não substitui senha/vínculo.
    return { ok: true, email: destino };
  } catch (_) {
    return { ok: false, status: 503, message: 'Confirmação indisponível agora. Tente novamente.' };
  }
}

module.exports = { enviarCodigoConfirmacao, verificarCodigoConfirmacao };
