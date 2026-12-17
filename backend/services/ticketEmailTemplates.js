'use strict';

// Templates de e-mail dos chamados editáveis pelo super-admin (2026-12-17).
// Guardados em support_sla_definitions.definicoes.email_templates (jsonb,
// sem migration nova), com auditoria na rota. Regras de segurança:
// - variáveis por whitelist de cada tipo; desconhecida não salva;
// - links de decisão do gestor só existem no tipo autorizacao_gestor e são
//   obrigatórios nele (sem eles o fluxo de permissão morre); token nunca é
//   variável editável nem aparece em prévia;
// - autorizacao_gestor não pode ser desativado (gestor precisa decidir);
// - template salvo inválido/corrompido cai no padrão do código (fallback),
//   nunca quebra o envio nem vaza variável crua.

const VARIAVEIS_BASE = ['numero', 'titulo', 'severidade', 'status'];

function acaoPadrao(rotulo, assuntoExtra, corpo) {
  return {
    rotulo,
    variaveis: [...VARIAVEIS_BASE, 'acao', 'motivo', 'resolucao'],
    assunto: `[Matopiba Log] Chamado ML-{{numero}} — ${assuntoExtra}`,
    corpo,
  };
}
const corpoAcao = 'O chamado ML-{{numero}} agora está: {{status}}. Abra o painel para acompanhar.';

const TEMPLATES_PADRAO = {
  criado: {
    rotulo: 'Chamado aberto (confirmação)',
    variaveis: [...VARIAVEIS_BASE, 'primeira_resposta_min'],
    assunto: '[Matopiba Log] Chamado ML-{{numero}} aberto — {{titulo}}',
    corpo: 'Seu chamado ML-{{numero}} foi aberto ({{severidade}}). Primeira resposta em até {{primeira_resposta_min}} min. Acompanhe em Meus chamados.',
  },
  mensagem: {
    rotulo: 'Nova mensagem no chamado',
    variaveis: VARIAVEIS_BASE,
    assunto: '[Matopiba Log] Chamado ML-{{numero}} — nova mensagem',
    corpo: 'Há uma nova mensagem no seu chamado. Abra o painel para acompanhar e responder.',
  },
  acao_assumir: acaoPadrao('Ação: assumir', 'assumir', corpoAcao),
  acao_transferir: acaoPadrao('Ação: transferir', 'transferir', corpoAcao),
  acao_escalar: acaoPadrao('Ação: escalar', 'escalar', corpoAcao),
  acao_pausar: acaoPadrao('Ação: pausar', 'pausar', corpoAcao),
  acao_retomar: acaoPadrao('Ação: retomar', 'retomar', corpoAcao),
  acao_aprovacao_pausa: acaoPadrao('Ação: aprovação de pausa', 'aprovacao_pausa', corpoAcao),
  acao_resolver: acaoPadrao('Ação: resolver', 'resolver',
    'O chamado ML-{{numero}} foi resolvido. Resolução: {{resolucao}}\n\nSe o problema voltar, reabra pelo painel em Meus chamados.'),
  acao_assumir_e_resolver: acaoPadrao('Ação: assumir e resolver', 'assumir_e_resolver',
    'O chamado ML-{{numero}} foi resolvido. Resolução: {{resolucao}}\n\nSe o problema voltar, reabra pelo painel em Meus chamados.'),
  acao_reabrir: acaoPadrao('Ação: reabrir', 'reabrir', corpoAcao),
  acao_prioridade: acaoPadrao('Ação: prioridade', 'prioridade', corpoAcao),
  acao_setor: acaoPadrao('Ação: setor', 'setor', corpoAcao),
  acao_agendar: acaoPadrao('Ação: agendar', 'agendar', corpoAcao),
  acao_cancelar_agendamento: acaoPadrao('Ação: cancelar agendamento', 'cancelar_agendamento', corpoAcao),
  acao_mover: acaoPadrao('Ação: mover etapa', 'mover', corpoAcao),
  assumido_super_admin: {
    rotulo: 'Assumido pela administração',
    variaveis: VARIAVEIS_BASE,
    assunto: '[Matopiba Log] Chamado ML-{{numero}} assumido pela administração',
    corpo: 'A administração da plataforma assumiu o chamado. SLA, histórico e anexos preservados.',
  },
  autorizacao_gestor: {
    rotulo: 'Autorização ao gestor (com links de decisão)',
    variaveis: [...VARIAVEIS_BASE, 'solicitante', 'permissao', 'justificativa', 'link_autorizar', 'link_recusar'],
    assunto: '[Matopiba Log] Autorização de acesso solicitada — chamado ML-{{numero}}',
    corpo: '{{solicitante}} solicitou a permissão "{{permissao}}" no chamado ML-{{numero}} ({{titulo}}). Justificativa: {{justificativa}}\n\nAutorizar: {{link_autorizar}}\nRecusar: {{link_recusar}}\n\nSem a sua autorização, a permissão não é elevada. O link expira em 7 dias e é só seu: o solicitante recebe aviso sem os links e tudo fica registrado no chamado.',
    obrigatorio: true,
    variaveis_obrigatorias: ['link_autorizar', 'link_recusar'],
  },
  autorizacao_gestor_copia: {
    rotulo: 'Cópia ao solicitante (sem links)',
    variaveis: [...VARIAVEIS_BASE, 'solicitante', 'permissao', 'justificativa'],
    assunto: '[Matopiba Log] Cópia: autorização solicitada ao gestor — chamado ML-{{numero}}',
    corpo: 'Cópia do pedido enviado ao seu gestor: {{solicitante}} solicitou a permissão "{{permissao}}" no chamado ML-{{numero}} ({{titulo}}). Justificativa: {{justificativa}}\n\nOs links de decisão vão só para o gestor. Você será avisado aqui e por e-mail quando ele decidir; o SLA fica pausado aguardando.',
  },
  autorizacao_autorizada: {
    rotulo: 'Gestor autorizou',
    variaveis: [...VARIAVEIS_BASE, 'decisao'],
    assunto: '[Matopiba Log] Chamado ML-{{numero}} — autorização {{decisao}}',
    corpo: 'O gestor autorizou a elevação de permissão solicitada.',
  },
  autorizacao_recusada: {
    rotulo: 'Gestor recusou',
    variaveis: [...VARIAVEIS_BASE, 'decisao'],
    assunto: '[Matopiba Log] Chamado ML-{{numero}} — autorização {{decisao}}',
    corpo: 'O gestor recusou a elevação de permissão solicitada. Nada foi alterado.',
  },
};

// Modelos que o analista escolhe ao enviar e-mail pelo chamado.
// Variáveis de uma chave só, como a tela já preenchia: {codigo} {titulo}
// {solicitante}. Editáveis pelo super-admin; analista continua podendo
// ajustar o texto antes de enviar.
const MODELOS_ANALISTA_PADRAO = {
  atualizacao: {
    rotulo: 'Modelo do analista: atualização do chamado',
    assunto: 'Atualização do seu chamado {codigo} — {titulo}',
    corpo: 'Olá, {solicitante},\n\nPassando para atualizar o seu chamado {codigo} ({titulo}): estamos trabalhando nele e o próximo passo é [descreva aqui].\n\nQualquer dúvida, responda este e-mail.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  documentos: {
    rotulo: 'Modelo do analista: solicitação de documentos',
    assunto: 'Precisamos de documentos — chamado {codigo}',
    corpo: 'Olá, {solicitante},\n\nPara avançar no chamado {codigo} ({titulo}), precisamos dos seguintes documentos:\n\n- [documento 1]\n- [documento 2]\n\nVocê pode responder este e-mail com os arquivos anexados (imagem ou PDF).\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  resolucao: {
    rotulo: 'Modelo do analista: resolução do chamado',
    assunto: 'Chamado {codigo} resolvido — {titulo}',
    corpo: 'Olá, {solicitante},\n\nSeu chamado {codigo} ({titulo}) foi resolvido. [Explique em uma frase o que foi feito.]\n\nSe o problema voltar, responda este e-mail que reabrimos o atendimento.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
  financeiro: {
    rotulo: 'Modelo do analista: financeiro / boleto',
    assunto: 'Sobre o chamado {codigo} — {titulo}',
    corpo: 'Olá, {solicitante},\n\nSobre o chamado {codigo} ({titulo}): [explique a situação do boleto/fatura e o que foi ajustado].\n\nSegue anexo o documento atualizado, se aplicável.\n\nAtenciosamente,\nEquipe Matopiba Log',
  },
};
const VARIAVEIS_MODELO = ['codigo', 'titulo', 'solicitante'];

const ASSUNTO_MAX = 200;
const CORPO_MAX = 8000;

function variaveisUsadas(texto) {
  const achadas = [];
  const re = /\{\{\s*([a-z_]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(String(texto || ''))) !== null) achadas.push(m[1]);
  return achadas;
}

function validarTemplate(chave, tpl) {
  const padrao = TEMPLATES_PADRAO[chave];
  if (!padrao) return { ok: false, erro: `Tipo de e-mail desconhecido: ${chave}.` };
  if (!tpl || typeof tpl !== 'object') return { ok: false, erro: `Template ${chave} inválido.` };
  const assunto = String(tpl.assunto || '').trim();
  const corpo = String(tpl.corpo || '').trim();
  if (!assunto || assunto.length > ASSUNTO_MAX) return { ok: false, erro: `Assunto de "${padrao.rotulo}" precisa ter de 1 a ${ASSUNTO_MAX} caracteres.` };
  if (!corpo || corpo.length > CORPO_MAX) return { ok: false, erro: `Texto de "${padrao.rotulo}" precisa ter de 1 a ${CORPO_MAX} caracteres.` };
  if (/[\r\n]/.test(assunto)) return { ok: false, erro: `Assunto de "${padrao.rotulo}" não pode ter quebra de linha.` };
  const usadas = [...variaveisUsadas(assunto), ...variaveisUsadas(corpo)];
  const desconhecida = usadas.find((v) => !padrao.variaveis.includes(v));
  if (desconhecida) {
    return { ok: false, erro: `Variável {{${desconhecida}}} não é permitida em "${padrao.rotulo}". Permitidas: ${padrao.variaveis.map((v) => `{{${v}}}`).join(', ')}.` };
  }
  for (const obrigatoria of padrao.variaveis_obrigatorias || []) {
    if (!usadas.includes(obrigatoria)) {
      return { ok: false, erro: `"${padrao.rotulo}" precisa manter {{${obrigatoria}}}: sem ela o gestor não consegue decidir.` };
    }
  }
  if (padrao.obrigatorio && tpl.ativo === false) {
    return { ok: false, erro: `"${padrao.rotulo}" não pode ser desativado: sem ele o gestor nunca recebe os links de decisão.` };
  }
  return { ok: true, template: { assunto, corpo, ativo: tpl.ativo !== false } };
}

function validarModelo(chave, modelo) {
  const padrao = MODELOS_ANALISTA_PADRAO[chave];
  if (!padrao) return { ok: false, erro: `Modelo desconhecido: ${chave}.` };
  if (!modelo || typeof modelo !== 'object') return { ok: false, erro: `Modelo ${chave} inválido.` };
  const assunto = String(modelo.assunto || '').trim();
  const corpo = String(modelo.corpo || '').trim();
  if (!assunto || assunto.length > ASSUNTO_MAX || /[\r\n]/.test(assunto)) return { ok: false, erro: `Assunto de "${padrao.rotulo}" inválido.` };
  if (!corpo || corpo.length > CORPO_MAX) return { ok: false, erro: `Texto de "${padrao.rotulo}" precisa ter de 1 a ${CORPO_MAX} caracteres.` };
  const usadas = [...String(assunto).matchAll(/\{([a-z_]+)\}/g), ...String(corpo).matchAll(/\{([a-z_]+)\}/g)]
    .map((m) => m[1]);
  const desconhecida = usadas.find((v) => !VARIAVEIS_MODELO.includes(v));
  if (desconhecida) return { ok: false, erro: `Variável {${desconhecida}} não é permitida nos modelos do analista. Permitidas: {codigo}, {titulo}, {solicitante}.` };
  return { ok: true, modelo: { assunto, corpo } };
}

// Configuração efetiva: salvo válido por cima do padrão; salvo inválido
// (edição antiga, jsonb corrompido) volta ao padrão daquele tipo.
function configEfetiva(salvo) {
  const templates = {};
  for (const [chave, padrao] of Object.entries(TEMPLATES_PADRAO)) {
    const candidato = salvo?.templates?.[chave];
    const v = candidato ? validarTemplate(chave, candidato) : { ok: false };
    templates[chave] = {
      rotulo: padrao.rotulo,
      variaveis: padrao.variaveis,
      obrigatorio: padrao.obrigatorio === true,
      padrao: { assunto: padrao.assunto, corpo: padrao.corpo, ativo: true },
      atual: v.ok ? v.template : { assunto: padrao.assunto, corpo: padrao.corpo, ativo: true },
      personalizado: v.ok,
    };
  }
  const modelos = {};
  for (const [chave, padrao] of Object.entries(MODELOS_ANALISTA_PADRAO)) {
    const candidato = salvo?.modelos?.[chave];
    const v = candidato ? validarModelo(chave, candidato) : { ok: false };
    modelos[chave] = {
      rotulo: padrao.rotulo,
      padrao: { assunto: padrao.assunto, corpo: padrao.corpo },
      atual: v.ok ? v.modelo : { assunto: padrao.assunto, corpo: padrao.corpo },
      personalizado: v.ok,
    };
  }
  return { templates, modelos };
}

function renderizar(texto, valores) {
  return String(texto || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, nome) => {
    const valor = valores?.[nome];
    return valor === null || valor === undefined ? '' : String(valor);
  });
}

// Renderiza um tipo para envio. Retorna null quando desativado (o chamador
// não envia nem registra como enviado). Template inválido -> padrão.
function renderizarEmail(salvo, chave, valores) {
  const efetiva = configEfetiva(salvo).templates[chave];
  if (!efetiva) return null;
  if (!efetiva.atual.ativo) return null;
  return {
    assunto: renderizar(efetiva.atual.assunto, valores).trim(),
    corpo: renderizar(efetiva.atual.corpo, valores).trim(),
  };
}

const VALORES_EXEMPLO = {
  numero: '1004', titulo: 'Teste real whatsapp', severidade: 'S3', status: 'em_atendimento',
  acao: 'resolver', motivo: 'Exemplo de motivo', resolucao: 'Exemplo de resolução registrada.',
  primeira_resposta_min: '120', solicitante: 'Maria Exemplo', permissao: 'financeiro.view',
  justificativa: 'Preciso conferir as faturas da empresa.', decisao: 'autorizada',
  link_autorizar: 'https://matopibalog.com.br/tickets/exemplo?autorizar=1&decisao=autorizada&token=EXEMPLO-SEM-TOKEN-REAL',
  link_recusar: 'https://matopibalog.com.br/tickets/exemplo?autorizar=1&decisao=recusada&token=EXEMPLO-SEM-TOKEN-REAL',
};

function previa(chave, tpl) {
  const v = validarTemplate(chave, tpl);
  if (!v.ok) return v;
  return {
    ok: true,
    assunto: renderizar(v.template.assunto, VALORES_EXEMPLO),
    corpo: renderizar(v.template.corpo, VALORES_EXEMPLO),
  };
}

module.exports = {
  TEMPLATES_PADRAO, MODELOS_ANALISTA_PADRAO, VARIAVEIS_MODELO,
  validarTemplate, validarModelo, configEfetiva, renderizarEmail, previa,
};
