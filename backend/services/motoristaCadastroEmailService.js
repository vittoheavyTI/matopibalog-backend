'use strict';

const emailService = require('./emailService');
const confirmacaoOtpService = require('./confirmacaoOtpService');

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
    codigoValidacao ? `1. Seu código de validação do e-mail é: ${codigoValidacao}` : '1. No aplicativo, peça o código de validação deste e-mail.',
    '2. Instale e abra o aplicativo Matopiba Log.',
    '3. Toque em "Tenho código da empresa".',
    '4. Informe o código da empresa acima, este e-mail e seu CPF.',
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

async function enviarConfirmacaoSupabase(email, deps = {}) {
  const enviarOtp = deps.enviarCodigoConfirmacao || confirmacaoOtpService.enviarCodigoConfirmacao;
  const r = await enviarOtp(email, deps.otpDeps || {});
  return r.enviado ? { enviado: true, canal: 'supabase_auth_otp' } : { enviado: false, motivo: r.motivo || 'erro_confirmacao' };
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

module.exports = {
  montarEmailCadastroMotorista,
  enviarEmailCadastroMotorista,
  enviarConfirmacaoSupabase,
  cpfMascarado,
};
