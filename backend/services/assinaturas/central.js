'use strict';
const crypto = require('crypto');

const TIPOS = ['contrato', 'aditivo', 'termo', 'ciencia', 'comprovante', 'outro'];
const NIVEIS = ['simples', 'avancada', 'qualificada'];
const METODOS = ['interno_otp', 'docuseal_selfhost', 'opensign_selfhost', 'govbr', 'icp_brasil', 'manual'];
const PAPEIS = ['signatario', 'testemunha', 'aprovador', 'ciencia'];
const CONSENTIMENTO_VERSAO = 'assinatura-simples-otp-v1';
const CONSENTIMENTO_TEXTO = 'Li o documento, concordo com seu conteúdo e autorizo o registro desta assinatura eletrônica simples, com código enviado ao meu e-mail, data/hora, hash do documento e trilha de auditoria.';

const texto = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const hashSegredo = (v) => sha256(`matopiba-assinatura:${v}`);
const novoToken = () => crypto.randomBytes(32).toString('base64url');
const novoOtp = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const emailValido = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim().toLowerCase());
function compararHash(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function inteiro(v, padrao, min, max) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : padrao;
}
function normalizarModelo(body = {}) {
  const modelo = {
    nome: texto(body.nome, 160), tipo: TIPOS.includes(body.tipo) ? body.tipo : 'contrato',
    descricao: texto(body.descricao, 500) || null, conteudo: texto(body.conteudo, 100000),
    versao: inteiro(body.versao, 1, 1, 10000),
    nivel: NIVEIS.includes(body.nivel) ? body.nivel : 'simples',
    metodo: METODOS.includes(body.metodo) ? body.metodo : 'interno_otp',
    provider_template_id: texto(body.provider_template_id, 160) || null,
    expiracao_dias: inteiro(body.expiracao_dias, 15, 1, 365),
    lembrete_horas: inteiro(body.lembrete_horas, 48, 1, 720),
    ativo: body.ativo !== false,
  };
  const erros = [];
  if (modelo.nome.length < 3) erros.push('Informe o nome do modelo.');
  if (modelo.conteudo.length < 20) erros.push('Informe o conteúdo do modelo (mínimo de 20 caracteres).');
  return { modelo, erros };
}
function normalizarSignatarios(lista) {
  const erros = []; const vistos = new Set();
  const signatarios = (Array.isArray(lista) ? lista : []).slice(0, 20).map((s, i) => {
    const email = texto(s?.email, 240).toLowerCase();
    const item = {
      nome: texto(s?.nome, 180), email, telefone: texto(s?.telefone, 40) || null,
      papel: PAPEIS.includes(s?.papel) ? s.papel : 'signatario',
      ordem: inteiro(s?.ordem, i + 1, 1, 100),
    };
    if (item.nome.length < 3) erros.push(`Signatário ${i + 1}: informe o nome.`);
    if (!emailValido(email)) erros.push(`Signatário ${i + 1}: e-mail inválido.`);
    if (vistos.has(email)) erros.push(`E-mail repetido no envelope: ${email}.`);
    vistos.add(email);
    return item;
  }).sort((a, b) => a.ordem - b.ordem);
  if (!signatarios.length) erros.push('Informe ao menos um signatário.');
  if (new Set(signatarios.map((s) => s.ordem)).size !== signatarios.length) erros.push('A ordem dos signatários não pode se repetir.');
  signatarios.forEach((s, i) => { s.ordem = i + 1; });
  return { signatarios, erros };
}
function normalizarEnvelope(body = {}, modelo = null, agora = new Date()) {
  const documento = texto(body.documento_texto || modelo?.conteudo, 100000);
  const { signatarios, erros } = normalizarSignatarios(body.signatarios);
  const expiracaoDias = inteiro(body.expiracao_dias || modelo?.expiracao_dias, 15, 1, 365);
  const envelope = {
    modelo_id: body.modelo_id || modelo?.id || null,
    titulo: texto(body.titulo || modelo?.nome, 200),
    tipo: TIPOS.includes(body.tipo || modelo?.tipo) ? (body.tipo || modelo.tipo) : 'contrato',
    descricao: texto(body.descricao, 1000) || null, documento_texto: documento,
    documento_hash: sha256(documento),
    nivel: NIVEIS.includes(body.nivel || modelo?.nivel) ? (body.nivel || modelo.nivel) : 'simples',
    metodo: METODOS.includes(body.metodo || modelo?.metodo) ? (body.metodo || modelo.metodo) : 'interno_otp',
    ambiente: body.ambiente === 'producao' ? 'producao' : 'homologacao',
    status: 'aguardando_assinaturas',
    chave_idempotencia: texto(body.chave_idempotencia, 200) || crypto.randomUUID(),
    expira_em: new Date(agora.getTime() + expiracaoDias * 86400000).toISOString(),
    lembrete_horas: inteiro(body.lembrete_horas || modelo?.lembrete_horas, 48, 1, 720),
  };
  if (envelope.titulo.length < 3) erros.push('Informe o título do envelope.');
  if (documento.length < 20) erros.push('Informe o documento (mínimo de 20 caracteres).');
  envelope.payload_hash = sha256(JSON.stringify({ ...envelope, signatarios }));
  return { envelope, signatarios, erros };
}
function signatarioAtual(signatarios = []) {
  return [...signatarios].sort((a, b) => a.ordem - b.ordem).find((s) => s.status === 'pendente') || null;
}
function camposRotacaoToken(signatario, token, expiraEm, agora = new Date().toISOString()) {
  return {
    // Mantém o link já compartilhado válido: rotacionar para chamar a
    // próxima parte não pode invalidar o link original da testemunha.
    token_hash_anterior: signatario?.token_hash || null,
    token_hash: hashSegredo(token),
    token_expira_em: expiraEm,
    atualizado_em: agora,
  };
}
function statusEnvelope(envelope, signatarios = [], agora = new Date()) {
  if (['cancelado', 'recusado', 'concluido'].includes(envelope.status)) return envelope.status;
  if (signatarios.length && signatarios.every((s) => s.status === 'assinado')) return 'concluido';
  if (signatarios.some((s) => s.status === 'recusado')) return 'recusado';
  if (new Date(envelope.expira_em) <= agora) return 'expirado';
  return envelope.status === 'bloqueado_provedor' ? 'bloqueado_provedor' : 'aguardando_assinaturas';
}
function hashEvento(anterior, evento) {
  return sha256(JSON.stringify({ anterior: anterior || null, ...evento }));
}
function objetoSeguro(v) {
  if (!v || typeof v !== 'object') return {};
  const saida = {};
  for (const [k, valor] of Object.entries(v)) {
    if (/token|otp|codigo|secret|senha|password|authorization/i.test(k)) continue;
    saida[k] = typeof valor === 'string' ? valor.slice(0, 500) : valor;
  }
  return saida;
}
function verificarWebhookDocuSeal(rawBody, assinatura, segredo, agoraSegundos = Math.floor(Date.now() / 1000)) {
  if (!rawBody || !assinatura || !segredo) return false;
  const [ts, hex] = String(assinatura).split('.');
  if (!ts || !hex || Math.abs(agoraSegundos - Number(ts)) > 300) return false;
  const esperado = crypto.createHmac('sha256', segredo).update(`${ts}.`).update(rawBody).digest('hex');
  return compararHash(esperado, hex);
}
async function criarSubmissaoDocuSeal({ config, token, modelo, envelope, signatarios, http }) {
  const base = String(config?.base_url || '').replace(/\/$/, '');
  if (!base || !token || !modelo?.provider_template_id) {
    const e = new Error('DocuSeal exige URL base, token e template criado na interface do DocuSeal.');
    e.codigo = 'docuseal_nao_configurado'; throw e;
  }
  const client = http || require('axios');
  const resp = await client.post(`${base}/api/submissions`, {
    template_id: Number.isNaN(Number(modelo.provider_template_id)) ? modelo.provider_template_id : Number(modelo.provider_template_id),
    send_email: false, external_id: envelope.id,
    submitters: signatarios.map((s) => ({ name: s.nome, email: s.email, role: s.papel })),
  }, { headers: { 'X-Auth-Token': token, 'Content-Type': 'application/json' }, timeout: 10000 });
  const dados = resp?.data || {};
  const submitters = Array.isArray(dados) ? dados : (dados.submitters || []);
  return {
    provider_id: String(dados.id || dados.submission_id || submitters[0]?.submission_id || ''),
    submitters: submitters.map((s) => ({
      id: s.id ? String(s.id) : null, email: String(s.email || '').toLowerCase(),
      signing_url: s.embed_src || s.signing_url || s.url || null,
    })),
    bruto_status: dados.status || null,
  };
}
function escaparPdf(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\n]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function quebrarLinhas(textoBruto, largura = 92) {
  const linhas = [];
  for (const paragrafo of String(textoBruto || '').split(/\r?\n/)) {
    const palavras = paragrafo.split(/\s+/).filter(Boolean); let atual = '';
    if (!palavras.length) { linhas.push(''); continue; }
    for (const palavra of palavras) {
      if ((atual + ' ' + palavra).trim().length > largura) { linhas.push(atual); atual = palavra; }
      else atual = (atual + ' ' + palavra).trim();
    }
    if (atual) linhas.push(atual);
  }
  return linhas;
}
function gerarPdf(envelope, signatarios = [], eventos = []) {
  const linhas = [
    'MATOPIBA LOG - DOCUMENTO E CERTIFICADO DE ASSINATURA', '',
    envelope.titulo, `Status: ${envelope.status}`, `Ambiente: ${envelope.ambiente}`,
    `Nivel/metodo: ${envelope.nivel} / ${envelope.metodo}`,
    `Hash SHA-256 do documento: ${envelope.documento_hash}`, '',
    'DOCUMENTO', ...quebrarLinhas(envelope.documento_texto), '', 'SIGNATARIOS',
    ...signatarios.flatMap((s) => [
      `${s.ordem}. ${s.nome} (${s.papel}) - ${s.status}`,
      `   E-mail: ${s.email}`,
      ...(s.assinado_em ? [`   Assinado em: ${s.assinado_em}; nome: ${s.nome_assinatura || s.nome}`] : []),
      ...(s.recusado_em ? [`   Recusado em: ${s.recusado_em}; motivo: ${s.motivo_recusa || '-'}`] : []),
    ]), '', 'LINHA DO TEMPO / AUDITORIA',
    ...eventos.map((e) => `${e.criado_em} - ${e.tipo_evento}: ${e.mensagem || ''} [${String(e.hash_evento || '').slice(0, 16)}]`),
    '', 'Assinatura eletronica simples por codigo de e-mail, quando aplicavel.',
    'Este certificado nao e assinatura qualificada ICP-Brasil nem avancada Gov.br.',
  ];
  const paginas = [];
  for (let i = 0; i < linhas.length; i += 46) paginas.push(linhas.slice(i, i + 46));
  const objetos = [];
  const add = (s) => { objetos.push(s); return objetos.length; };
  const fonte = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const paginaIds = [];
  for (const pagina of paginas) {
    const conteudo = ['BT /F1 10 Tf 48 792 Td 14 TL', ...pagina.map((l) => `(${escaparPdf(l)}) Tj T*`), 'ET'].join('\n');
    const stream = add(`<< /Length ${Buffer.byteLength(conteudo)} >>\nstream\n${conteudo}\nendstream`);
    paginaIds.push(add(`<< /Type /Page /Parent 0 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fonte} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  const paginasId = add(`<< /Type /Pages /Kids [${paginaIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${paginaIds.length} >>`);
  paginaIds.forEach((id) => { objetos[id - 1] = objetos[id - 1].replace('/Parent 0 0 R', `/Parent ${paginasId} 0 R`); });
  const catalogo = add(`<< /Type /Catalog /Pages ${paginasId} 0 R >>`);
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objetos.forEach((obj, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objetos.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root ${catalogo} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}
function resumoEnvioEmail(envio) {
  const enviado = envio?.enviado === true;
  return { enviado, motivo: enviado ? null : (envio?.motivo || 'falha_envio') };
}
module.exports = {
  TIPOS, NIVEIS, METODOS, PAPEIS, CONSENTIMENTO_VERSAO, CONSENTIMENTO_TEXTO,
  sha256, hashSegredo, novoToken, novoOtp, compararHash, normalizarModelo,
  normalizarEnvelope, signatarioAtual, camposRotacaoToken, statusEnvelope, hashEvento, objetoSeguro,
  verificarWebhookDocuSeal, criarSubmissaoDocuSeal, gerarPdf, resumoEnvioEmail,
};
