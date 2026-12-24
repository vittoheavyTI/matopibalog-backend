'use strict';

const emailService = require('./emailService');

function escaparHtml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function cpfMascarado(cpf) {
  const d = String(cpf || '').replace(/\D/g, '');
  if (d.length !== 11) return '';
  return `***.***.${d.slice(6, 9)}-${d.slice(9)}`;
}

function montarEmailCadastroMotorista({ nome, email, empresaNome, codigoConvite, cpf, placaVeiculo, telefone, cidade, codigoValidacao } = {}) {
  const linhas = [
    `Olá, ${nome || 'motorista'}!`,
    '',
    `A empresa ${empresaNome || 'contratante'} cadastrou você como motorista no Matopiba Log.`,
    '',
    ...(codigoValidacao ? [`SEU CÓDIGO DE VALIDAÇÃO DO E-MAIL: ${codigoValidacao}`, `Informe esse código de ${String(codigoValidacao).length} números no aplicativo para validar este e-mail.`, ''] : []),
    'Dados do cadastro:',
    `- Nome: ${nome || '-'}`,
    `- E-mail: ${email || '-'}`,
    ...(cpfMascarado(cpf) ? [`- CPF: ${cpfMascarado(cpf)}`] : []),
    ...(placaVeiculo ? [`- Placa: ${placaVeiculo}`] : []),
    ...(telefone ? [`- Telefone: ${telefone}`] : []),
    ...(cidade ? [`- Cidade: ${cidade}`] : []),
    `- Empresa: ${empresaNome || '-'}`,
    `- Código da empresa: ${codigoConvite || '-'}`,
    '',
    'Para ativar seu acesso:',
    '1. Instale e abra o aplicativo Matopiba Log.',
    '2. Toque em "Tenho código da empresa".',
    '3. Informe o código da empresa acima, este e-mail e seu CPF.',
    codigoValidacao ? `4. Quando o aplicativo pedir, informe o código de validação do e-mail: ${codigoValidacao}` : '4. Quando o aplicativo pedir, solicite e informe o código de validação deste e-mail.',
    '5. Defina sua própria senha.',
    '',
    'Por segurança, o código sozinho não libera o acesso: é preciso ter este cadastro prévio feito pela empresa, validar o e-mail e conferir o CPF.',
    'Se você não reconhece este cadastro, ignore esta mensagem e avise a empresa.',
  ];
  const texto = linhas.join('\n');
  const html = `<div style="font-family:Arial,sans-serif;line-height:1.55;color:#24352a">`
    + `<h2 style="color:#175c3a">Cadastro de motorista no Matopiba Log</h2>`
    + linhas.slice(2).map((l) => l ? `<p style="margin:6px 0">${escaparHtml(l)}</p>` : '').join('')
    + '</div>';
  return {
    assunto: `Seu cadastro de motorista na ${empresaNome || 'empresa'} — Matopiba Log`,
    texto,
    html,
  };
}

async function enviarEmailCadastroMotorista(supabase, {
  empresaId, nome, email, cpf, placaVeiculo, telefone, cidade,
} = {}, deps = {}) {
  let empresa = null;
  try {
    const { data, error } = await supabase.from('empresas')
      .select('nome, codigo_convite').eq('id', empresaId).maybeSingle();
    if (error) throw error;
    empresa = data;
  } catch (_) {
    empresa = null;
  }
  let codigoValidacao = null;
  try {
    const { data, error } = await supabase.auth.admin.generateLink({ type: 'magiclink', email });
    if (!error) codigoValidacao = data?.properties?.email_otp || null;
  } catch (_) {}
  const conteudo = montarEmailCadastroMotorista({
    codigoValidacao,
    nome, email, cpf, placaVeiculo, telefone, cidade,
    empresaNome: empresa?.nome,
    codigoConvite: empresa?.codigo_convite,
  });
  const enviar = deps.enviarEmail || emailService.enviarEmail;
  const dados = await enviar(
    { para: email, assunto: conteudo.assunto, texto: conteudo.texto, html: conteudo.html },
    { supabase, empresaId, usarSmtpSalvo: true, ...(deps.emailDeps || {}) },
  );
  const confirmacao = { enviado: Boolean(codigoValidacao && dados.enviado), motivo: codigoValidacao ? null : 'otp_indisponivel' };
  return {
    enviado: dados.enviado === true,
    motivo: dados.motivo || null,
    canal: dados.canal || null,
    confirmacao_enviada: confirmacao.enviado === true,
    confirmacao_motivo: confirmacao.motivo || null,
  };
}

async function enviarCodigoValidacaoMotorista(supabase, email, deps = {}) {
  try {
    const { data, error } = await supabase.auth.admin.generateLink({ type: 'magiclink', email });
    const codigo = !error && data?.properties?.email_otp;
    if (!codigo) return { enviado: false, motivo: 'otp_indisponivel' };
    const enviar = deps.enviarEmail || emailService.enviarEmail;
    const texto = `Seu código de validação do e-mail no Matopiba Log é: ${codigo}\n\nInforme esse código de ${String(codigo).length} números no aplicativo para validar seu e-mail e ativar seu acesso. Se você não reconhece este cadastro, ignore esta mensagem.`;
    const r = await enviar({ para: email, assunto: 'Seu código de validação — Matopiba Log', texto, html: `<div style="font-family:Arial,sans-serif;line-height:1.55;color:#24352a"><h2 style="color:#175c3a">Validação de e-mail</h2><p>Seu código de validação do e-mail no Matopiba Log é: <strong>${codigo}</strong></p><p>Informe esse código de ${String(codigo).length} números no aplicativo para validar seu e-mail e ativar seu acesso.</p></div>` }, { supabase, usarSmtpSalvo: true, ...(deps.emailDeps || {}) });
    return { enviado: r.enviado === true, motivo: r.motivo || null };
  } catch (_) { return { enviado: false, motivo: 'erro_envio' }; }
}

// Motorista pré-cadastrado pela empresa (ainda não definiu a própria senha):
// a validação dele é o código do e-mail próprio (magiclink OTP, 6-8 dígitos
// via generateLink, sem enviar o link). Nunca usar signInWithOtp/resend
// signup para ele: o template do Supabase manda link, não o código que o app
// pede. Para o self-service (senha já definida no cadastro) vale o inverso:
// resend type:'signup', porque confirmar por magiclink limpa a senha.
async function buscarMotoristaPreCadastro(supabase, email) {
  const destino = String(email || '').trim().toLowerCase();
  if (!supabase || !destino) return null;
  const emailLike = destino.replace(/[%_\\]/g, '\\$&');
  const { data, error } = await supabase
    .from('usuarios')
    .select('id, email, tipo, status, senha_temporaria, empresa_id')
    .eq('tipo', 'motorista')
    .eq('senha_temporaria', true)
    .ilike('email', emailLike);
  if (error) throw error;
  return (data || []).find(
    (u) => String(u.email || '').trim().toLowerCase() === destino && u.status === 'ativo'
  ) || null;
}

module.exports = {
  montarEmailCadastroMotorista,
  enviarEmailCadastroMotorista,
  enviarCodigoValidacaoMotorista,
  buscarMotoristaPreCadastro,
  cpfMascarado,
};
