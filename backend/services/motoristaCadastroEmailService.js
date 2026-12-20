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

function montarEmailCadastroMotorista({ nome, email, empresaNome, codigoConvite, cpf, placaVeiculo, telefone, cidade } = {}) {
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
    '1. Abra o e-mail de confirmação enviado pelo Matopiba Log e clique no link para validar este e-mail.',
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
  const env = deps.env || process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !email) {
    return { enviado: false, motivo: 'confirmacao_nao_configurada' };
  }
  try {
    const criarCliente = deps.criarClienteAnon
      || ((url, chave) => require('@supabase/supabase-js').createClient(url, chave, {
        auth: { persistSession: false, autoRefreshToken: false },
      }));
    const anon = criarCliente(env.SUPABASE_URL, env.SUPABASE_ANON_KEY);
    const redirect = `${String(env.FRONTEND_URL || 'https://matopibalog.com.br').replace(/\/$/, '')}/confirmado`;
    const { error } = await anon.auth.resend({
      type: 'signup', email, options: { emailRedirectTo: redirect },
    });
    if (error) return { enviado: false, motivo: 'erro_confirmacao', codigo: error.code || null };
    return { enviado: true, canal: 'supabase_auth' };
  } catch (error) {
    return { enviado: false, motivo: 'erro_confirmacao', codigo: error?.code || null };
  }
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
  const conteudo = montarEmailCadastroMotorista({
    nome, email, cpf, placaVeiculo, telefone, cidade,
    empresaNome: empresa?.nome,
    codigoConvite: empresa?.codigo_convite,
  });
  const enviar = deps.enviarEmail || emailService.enviarEmail;
  const dados = await enviar(
    { para: email, assunto: conteudo.assunto, texto: conteudo.texto, html: conteudo.html },
    { supabase, empresaId, usarSmtpSalvo: true, ...(deps.emailDeps || {}) },
  );
  const confirmacao = await enviarConfirmacaoSupabase(email, deps);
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
