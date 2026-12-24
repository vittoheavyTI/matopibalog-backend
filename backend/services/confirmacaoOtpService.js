const { createClient } = require('@supabase/supabase-js');

function clienteAnonimo() {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  return createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function verificarCodigoConfirmacao(email, codigo, { cliente = clienteAnonimo() } = {}) {
  const destino = String(email || '').trim().toLowerCase();
  const token = String(codigo || '').replace(/\D/g, '');
  if (!cliente) return { ok: false, status: 503, message: 'Confirmação indisponível agora. Tente novamente.' };
  // O tamanho do OTP é configuração do Supabase (hoje 8 dígitos em
  // produção; 6 é o padrão). Aceitar 6-8 evita travar o motorista quando
  // a configuração muda — quem valida de verdade é o verifyOtp.
  if (!destino || token.length < 6 || token.length > 8) {
    return { ok: false, status: 422, message: 'Informe o código enviado ao seu e-mail.' };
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

// Só verificação: o envio é do cadastro/reenvio de cada fluxo (self-service:
// resend type:'signup' preserva a senha; motorista pré-cadastrado: código
// próprio por generateLink magiclink). signInWithOtp aqui mandava o template
// de link e, ao confirmar, limpava a senha de quem já a tinha definido.
module.exports = { verificarCodigoConfirmacao };
