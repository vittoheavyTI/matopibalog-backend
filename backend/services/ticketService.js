'use strict';

// Lote 7 (2026-12-14) — Tickets/SLA (prévia aprovada + modo trabalho).
// Domínio puro: SLA, severidade, anexos, segredo, transições e relógio.
// Analista tem liberdade operacional SEM poderes de dono: nada aqui concede
// exclusão, cobrança, segredos ou regra de SLA (isso é do super-admin).

const crypto = require('crypto');

const SEVERIDADES = Object.freeze(['S1', 'S2', 'S3', 'S4']);
const CATEGORIAS = Object.freeze(['frete', 'acesso', 'documento', 'pagamento', 'duvida', 'outro']);
const TIPOS = Object.freeze(['problema', 'duvida', 'acesso', 'melhoria']);
const STATUS = Object.freeze([
  'novo', 'em_atendimento', 'aguardando_cliente', 'aguardando_gestor',
  'escalado', 'resolvido', 'fechado', 'reaberto',
]);

// Evolução aprovada da fila (2026-12-14): setores com cor/rótulo e etapas
// dos balões. Setor/pausa/agendamento vivem em `contexto` (jsonb da 109),
// sem migration nova além da 109 pendente.
const SETORES = Object.freeze([
  'Financeiro', 'Operação/Fretes', 'Acesso/Permissões', 'Fiscal', 'App do Motorista',
]);
const ETAPAS = Object.freeze(['novos', 'atendimento', 'aguardando', 'resolvidos']);
const MOTIVOS_PAUSA = Object.freeze([
  'Aguardando cliente', 'Aguardando aprovação', 'Aguardando documentos',
  'Aguardando outro setor/equipe', 'Aguardando terceiro/fornecedor',
  'Aguardando janela/agendamento', 'Outro motivo',
]);

function etapaDe(status) {
  if (status === 'novo' || status === 'reaberto') return 'novos';
  if (status === 'em_atendimento' || status === 'escalado') return 'atendimento';
  if (status === 'aguardando_cliente' || status === 'aguardando_gestor') return 'aguardando';
  return 'resolvidos';
}

function setorDe(ticket = {}) {
  const salvo = ticket.contexto && ticket.contexto.setor;
  if (SETORES.includes(salvo)) return salvo;
  const parte = String(ticket.parte_sistema || '');
  if (/app do motorista/i.test(parte)) return 'App do Motorista';
  if (ticket.categoria === 'pagamento' || /financeiro/i.test(parte)) return 'Financeiro';
  if (ticket.categoria === 'acesso' || /permiss/i.test(parte)) return 'Acesso/Permissões';
  if (ticket.categoria === 'documento' || /fiscal|nf-e|md-e/i.test(parte)) return 'Fiscal';
  return 'Operação/Fretes';
}

function validarPausa(pausa = {}) {
  const erros = [];
  if (!MOTIVOS_PAUSA.includes(pausa.motivo)) erros.push('Escolha o motivo da pausa.');
  if (pausa.motivo === 'Aguardando aprovação' && !String(pausa.aprovador || '').trim()) {
    erros.push('Para aguardar aprovação, informe quem precisa aprovar.');
  }
  if (pausa.previsao && !/^\d{4}-\d{2}-\d{2}$/.test(String(pausa.previsao))) {
    erros.push('Previsão de retorno inválida.');
  }
  if (contemSegredo(pausa.detalhe)) erros.push('Não envie senha, chave ou código de acesso no chamado.');
  return { ok: erros.length === 0, erros };
}

const TIPOS_AGENDAMENTO = Object.freeze([
  'Retorno ao cliente', 'Ligação', 'Reunião com o cliente',
  'Visita / atendimento agendado', 'Follow-up interno',
]);
function validarAgendamento(ag = {}) {
  const erros = [];
  if (!TIPOS_AGENDAMENTO.includes(ag.tipo)) erros.push('Tipo de agendamento inválido.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ag.data || ''))) erros.push('Informe a data do agendamento.');
  if (!/^\d{2}:\d{2}$/.test(String(ag.hora || ''))) erros.push('Informe a hora do agendamento.');
  if (contemSegredo(ag.observacao)) erros.push('Não envie senha, chave ou código de acesso no chamado.');
  return { ok: erros.length === 0, erros };
}

function validarEmailTicket({ assunto, corpo } = {}) {
  const erros = [];
  if (!String(assunto || '').trim()) erros.push('Informe o assunto do e-mail.');
  if (!String(corpo || '').trim()) erros.push('Escreva o texto do e-mail ou escolha um modelo.');
  if (contemSegredo(corpo)) erros.push('Não envie senha, chave ou código de acesso no chamado.');
  return { ok: erros.length === 0, erros };
}

// Definições SLA padrão (editáveis só pelo super-admin; ticket aberto mantém
// a regra com que nasceu — prazos congelados na criação).
const SLA_PADRAO = Object.freeze({
  S1: { primeira_resposta_min: 15, resolucao_min: 240 },
  S2: { primeira_resposta_min: 120, resolucao_min: 1440 },
  S3: { primeira_resposta_min: 480, resolucao_min: 4320 },
  S4: { primeira_resposta_min: 1440, resolucao_min: 10080 },
  pausar_aguardando_cliente: true,
  escalar_sem_responsavel_pct: 50,
  horario_silencioso: { inicio: 22, fim: 6 },
});

function severidadeDe({ urgencia, tipo, categoria } = {}) {
  if (urgencia === 'alta') return categoria === 'pagamento' ? 'S2' : 'S1';
  if (urgencia === 'baixa' || tipo === 'melhoria') return 'S4';
  if (tipo === 'acesso') return 'S2';
  return 'S3';
}

function calcularPrazos({ severidade, definicoes = SLA_PADRAO, agora = new Date(), planoNome = null } = {}) {
  const def = definicoes[severidade] || SLA_PADRAO[severidade] || SLA_PADRAO.S3;
  // Scale: metade do prazo (prévia aprovada).
  const fator = /scale/i.test(String(planoNome || '')) ? 0.5 : 1;
  const primeira = Math.round(def.primeira_resposta_min * fator);
  const resolucao = Math.round(def.resolucao_min * fator);
  return {
    primeira_resposta_ate: new Date(agora.getTime() + primeira * 60000).toISOString(),
    resolucao_ate: new Date(agora.getTime() + resolucao * 60000).toISOString(),
    primeira_resposta_min: primeira,
    resolucao_min: resolucao,
  };
}

// Relógio SLA: restante, % consumido, risco/estouro, pausa aguardando cliente.
function relogioSla(ticket, agora = new Date()) {
  if (!ticket || !ticket.resolucao_ate) return null;
  if (['resolvido', 'fechado'].includes(ticket.status)) {
    return { pausado: false, encerrado: true, restante_min: null, pct_consumido: 100, em_risco: false, estourado: false };
  }
  const pausado = ['aguardando_cliente', 'aguardando_gestor'].includes(ticket.status) && Boolean(ticket.pausado_em);
  const referencia = pausado ? new Date(ticket.pausado_em) : agora;
  const inicio = new Date(ticket.criado_em || ticket.created_at || agora).getTime();
  const fim = new Date(ticket.resolucao_ate).getTime();
  const total = Math.max(1, fim - inicio);
  const consumido = Math.min(total, Math.max(0, referencia.getTime() - inicio - (ticket.pausa_acumulada_min || 0) * 60000));
  const restanteMin = Math.round((fim - referencia.getTime()) / 60000);
  const pct = Math.round((consumido / total) * 100);
  return {
    pausado,
    encerrado: false,
    restante_min: restanteMin,
    pct_consumido: pct,
    em_risco: !pausado && pct >= 75 && restanteMin > 0,
    estourado: !pausado && restanteMin <= 0,
  };
}

// Anexos: imagem/PDF/Word/Excel/TXT, até 10 MB, máximo 5 (prévia aprovada).
const ANEXO_MAX_BYTES = 10 * 1024 * 1024;
const ANEXO_MAX_ARQUIVOS = 5;
const ANEXO_MIMES = Object.freeze({
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'application/msword': ['doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'text/plain': ['txt'],
});

function validarAnexo({ nome, mimetype, tamanho } = {}) {
  const ext = String(nome || '').split('.').pop().toLowerCase();
  const exts = ANEXO_MIMES[mimetype];
  if (!exts || !exts.includes(ext)) {
    return { ok: false, message: `Arquivo "${nome || 'sem nome'}" recusado: aceitos imagem (PNG/JPG/WebP), PDF, Word, Excel e TXT.` };
  }
  if (!Number.isFinite(tamanho) || tamanho <= 0 || tamanho > ANEXO_MAX_BYTES) {
    return { ok: false, message: `Arquivo "${nome}" recusado: limite de 10 MB por arquivo.` };
  }
  return { ok: true };
}

// Chamado nunca pede nem guarda segredo: bloqueia padrões óbvios.
const PADRAO_SEGREDO = /(senha|password|api[_-]?key|secret|token)\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
function contemSegredo(texto) {
  return PADRAO_SEGREDO.test(String(texto || ''));
}

function validarAbertura(body = {}) {
  const erros = [];
  if (!TIPOS.includes(body.tipo)) erros.push('Tipo de chamado inválido.');
  if (body.urgencia && !['baixa', 'normal', 'alta'].includes(body.urgencia)) erros.push('Urgência inválida.');
  if (!CATEGORIAS.includes(body.categoria)) erros.push('Categoria inválida.');
  if (!String(body.assunto || '').trim()) erros.push('Informe o assunto.');
  if (String(body.descricao || '').trim().length < 10) erros.push('Descreva o que aconteceu (mínimo 10 caracteres).');
  if (contemSegredo(body.descricao) || contemSegredo(body.assunto)) {
    erros.push('Não envie senha, chave ou código de acesso no chamado. O suporte nunca pede isso.');
  }
  if (body.tipo === 'acesso') {
    if (!String(body.permissao_solicitada || '').trim()) erros.push('Informe a permissão solicitada.');
    if (!body.gestor_id) erros.push('Informe o gestor que autoriza a elevação.');
    if (String(body.justificativa || '').trim().length < 5) erros.push('Justifique a solicitação de acesso.');
  }
  return { ok: erros.length === 0, erros };
}

// Transições permitidas (analista não fecha sem resolução registrada).
const TRANSICOES = Object.freeze({
  novo: ['em_atendimento', 'escalado'],
  em_atendimento: ['aguardando_cliente', 'aguardando_gestor', 'escalado', 'resolvido'],
  aguardando_cliente: ['em_atendimento', 'escalado', 'resolvido'],
  aguardando_gestor: ['em_atendimento', 'escalado'],
  escalado: ['em_atendimento', 'aguardando_cliente', 'resolvido'],
  resolvido: ['fechado', 'reaberto'],
  fechado: ['reaberto'],
  reaberto: ['em_atendimento', 'escalado'],
});
function transicaoValida(de, para) {
  return (TRANSICOES[de] || []).includes(para);
}

// Plano de resolução para a UX e para a trava do backend: chamado novo ou
// reaberto ainda não foi assumido, então não resolve direto. Quem pode
// assumir resolve em uma ação atômica (assumir_e_resolver) sem perder o
// texto digitado; ticket de outro analista continua bloqueado para analista
// comum e, para super-admin, exige motivo de assumir por cima.
function planoResolver(ticket = {}, { uid = null, superAdmin = false } = {}) {
  const encerrado = ['resolvido', 'fechado'].includes(ticket.status);
  const aguardandoGestor = ticket.autorizacao_status === 'pendente'
    || ticket.status === 'aguardando_gestor';
  const deOutro = Boolean(ticket.responsavel_id && uid && ticket.responsavel_id !== uid);
  const precisaAssumir = !encerrado && (!ticket.responsavel_id || deOutro
    || ['novo', 'reaberto'].includes(ticket.status));
  const podeAssumir = !encerrado && !aguardandoGestor && (superAdmin || !deOutro);
  return {
    encerrado,
    aguardando_gestor: aguardandoGestor,
    de_outro: deOutro,
    precisa_assumir: precisaAssumir,
    pode_resolver_direto: !encerrado && !aguardandoGestor && !precisaAssumir
      && transicaoValida(ticket.status, 'resolvido'),
    pode_assumir_e_resolver: precisaAssumir && podeAssumir,
    exige_motivo_assumir: Boolean(superAdmin && deOutro),
    bloqueado_outro_analista: Boolean(deOutro && !superAdmin),
  };
}

// Token de autorização do gestor (link por e-mail): só o hash é guardado.
function gerarTokenAutorizacao() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') };
}
// O link de decisão do gestor carrega o token: ele NUNCA pode ir para o
// log do chamado nem para cópia ao solicitante/analista (quem lê aprovaria a
// própria elevação). Redação na escrita e na leitura (logs antigos).
function redigirTokenAutorizacao(texto) {
  if (!texto) return texto;
  return String(texto)
    .replace(/([?&]token=)[^&\s]+/gi, '$1[redigido]')
    .replace(/(token\s*[:=]\s*)[A-Za-z0-9._-]{16,}/gi, '$1[redigido]');
}
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

// WhatsApp/Teams do solicitante (analista abre direto, sem adivinhar).
function linksContato({ telefone, celular, email, teamsUpn, canalPreferido, assunto } = {}) {
  const { telefoneWhatsApp } = require('../utils/perfilContato');
  telefone = telefoneWhatsApp({ telefone, celular }) || telefone || celular;
  let digitos = String(telefone || '').replace(/\D/g, '').replace(/^0+/, '');
  if ((digitos.length === 10 || digitos.length === 11) && !digitos.startsWith('55')) digitos = `55${digitos}`;
  const assinante = digitos.slice(4);
  const numero = /^55[1-9]\d\d{8,9}$/.test(digitos) && (assinante.length === 8 || assinante.startsWith('9')) ? digitos : null;
  return {
    whatsapp: numero ? `https://wa.me/${numero}?text=${encodeURIComponent(`Olá! Sou do suporte Matopiba Log sobre o chamado ${assunto || ''}.`)}` : null,
    whatsapp_disponivel: Boolean(numero),
    whatsapp_motivo: numero ? null : (String(telefone || '').trim() ? 'telefone_invalido' : 'sem_telefone'),
    teams: (teamsUpn || email) ? `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(teamsUpn || email)}` : null,
    canal_preferido: ['whatsapp','teams','email'].includes(canalPreferido) ? canalPreferido : 'whatsapp',
  };
}

// Encerramento (2026-12-16): reabertura com prazo, satisfação validada e
// ranking só de feedback aprovado. Config vive nas definições SLA (jsonb),
// editável só pelo super-admin; padrão seguro sem migration de config.
const ENCERRAMENTO_PADRAO = Object.freeze({
  reabertura_prazo_dias: 7,
  avaliacao_prazo_dias: 30,
  reabertura_destino: 'mesmo_analista',
});
function configEncerramento(definicoes = {}) {
  const dias = (v, padrao) => (Number.isInteger(v) && v >= 0 && v <= 365 ? v : padrao);
  return {
    reabertura_prazo_dias: dias(definicoes.reabertura_prazo_dias, ENCERRAMENTO_PADRAO.reabertura_prazo_dias),
    avaliacao_prazo_dias: dias(definicoes.avaliacao_prazo_dias, ENCERRAMENTO_PADRAO.avaliacao_prazo_dias),
    reabertura_destino: definicoes.reabertura_destino === 'fila' ? 'fila' : 'mesmo_analista',
  };
}
function validarConfigEncerramento(body = {}) {
  const erros = [];
  for (const campo of ['reabertura_prazo_dias', 'avaliacao_prazo_dias']) {
    if (!Number.isInteger(body[campo]) || body[campo] < 0 || body[campo] > 365) {
      erros.push(`${campo} deve ser inteiro entre 0 e 365 dias.`);
    }
  }
  if (!['mesmo_analista', 'fila'].includes(body.reabertura_destino)) {
    erros.push('Destino da reabertura inválido: mesmo_analista ou fila.');
  }
  return { ok: erros.length === 0, erros };
}
function baseEncerramento(ticket = {}) {
  return ticket.ultima_resolucao_em || ticket.resolvido_em || ticket.fechado_em || null;
}
function prazoAte(baseIso, dias) {
  if (!baseIso) return null;
  return new Date(new Date(baseIso).getTime() + dias * 86400000).toISOString();
}
function estadoEncerramento(ticket = {}, definicoes = {}, agora = new Date()) {
  const config = configEncerramento(definicoes);
  const encerrado = ['resolvido', 'fechado'].includes(ticket.status);
  const base = baseEncerramento(ticket);
  const reabrirAte = encerrado ? prazoAte(base, config.reabertura_prazo_dias) : null;
  const avaliarAte = encerrado ? prazoAte(base, config.avaliacao_prazo_dias) : null;
  return {
    ...config, encerrado, base_encerramento: base,
    reabrir_ate: reabrirAte, avaliar_ate: avaliarAte,
    pode_reabrir: Boolean(encerrado && reabrirAte && agora <= new Date(reabrirAte)),
    pode_avaliar: Boolean(encerrado && avaliarAte && agora <= new Date(avaliarAte)),
  };
}
function validarFeedback(body = {}) {
  const erros = [];
  for (const campo of ['nota_analista', 'nota_sistema']) {
    if (!Number.isInteger(body[campo]) || body[campo] < 1 || body[campo] > 5) {
      erros.push(`${campo} deve ser nota inteira de 1 a 5.`);
    }
  }
  if (typeof body.resolveu !== 'boolean') erros.push('Informe se o atendimento resolveu o problema.');
  const comentario = String(body.comentario || '').trim();
  if (comentario.length > 1000) erros.push('Comentário com no máximo 1000 caracteres.');
  if (contemSegredo(comentario)) erros.push('Não envie senha, chave ou código de acesso no feedback.');
  return { ok: erros.length === 0, erros, comentario: comentario || null };
}
// Ranking de analistas: SÓ feedback aprovado entra nas médias; comentário
// nunca sai daqui (sensível). Resolução/reabertura vêm dos tickets.
function rankingAnalistas({ feedbacks = [], tickets = [], nomes = new Map() } = {}) {
  const por = new Map();
  const linha = (id) => {
    if (!por.has(id)) por.set(id, {
      analista_id: id, nome: nomes.get(id) || 'Analista',
      avaliacoes: 0, soma_analista: 0, soma_sistema: 0, resolvidos_avaliados: 0,
      resolvidos: 0, reaberturas: 0, sla_cumprido: 0, sla_avaliado: 0,
    });
    return por.get(id);
  };
  for (const f of feedbacks) {
    if (f.status !== 'aprovado' || !f.analista_id) continue;
    const l = linha(f.analista_id);
    l.avaliacoes += 1; l.soma_analista += f.nota_analista; l.soma_sistema += f.nota_sistema;
    if (f.resolveu) l.resolvidos_avaliados += 1;
  }
  for (const t of tickets) {
    if (!t.responsavel_id) continue;
    const l = linha(t.responsavel_id);
    if (['resolvido', 'fechado'].includes(t.status) || t.ultima_resolucao_em || t.resolvido_em) l.resolvidos += 1;
    l.reaberturas += Number(t.reaberturas_qtd || 0);
    const fim = baseEncerramento(t);
    if (fim && t.resolucao_ate) {
      l.sla_avaliado += 1;
      if (new Date(fim) <= new Date(t.resolucao_ate)) l.sla_cumprido += 1;
    }
  }
  const media = (soma, qtd) => (qtd ? Number((soma / qtd).toFixed(2)) : null);
  return [...por.values()].map((l) => ({
    analista_id: l.analista_id, nome: l.nome,
    avaliacoes: l.avaliacoes,
    media_analista: media(l.soma_analista, l.avaliacoes),
    media_sistema: media(l.soma_sistema, l.avaliacoes),
    resolveu_pct: l.avaliacoes ? Math.round((l.resolvidos_avaliados / l.avaliacoes) * 100) : null,
    resolvidos: l.resolvidos, reaberturas: l.reaberturas,
    reabertura_pct: l.resolvidos ? Math.round((l.reaberturas / l.resolvidos) * 100) : null,
    sla_pct: l.sla_avaliado ? Math.round((l.sla_cumprido / l.sla_avaliado) * 100) : null,
  })).sort((a, b) => (b.media_analista ?? -1) - (a.media_analista ?? -1)
    || b.avaliacoes - a.avaliacoes || b.resolvidos - a.resolvidos);
}


module.exports = {
  SEVERIDADES, CATEGORIAS, TIPOS, STATUS, SLA_PADRAO,
  SETORES, ETAPAS, MOTIVOS_PAUSA, TIPOS_AGENDAMENTO,
  etapaDe, setorDe, validarPausa, validarAgendamento, validarEmailTicket,
  severidadeDe, calcularPrazos, relogioSla,
  ANEXO_MAX_BYTES, ANEXO_MAX_ARQUIVOS, ANEXO_MIMES, validarAnexo,
  contemSegredo, validarAbertura, transicaoValida, planoResolver,
  gerarTokenAutorizacao, hashToken, redigirTokenAutorizacao, linksContato,
  ENCERRAMENTO_PADRAO, configEncerramento, validarConfigEncerramento,
  baseEncerramento, estadoEncerramento, validarFeedback, rankingAnalistas,
};
