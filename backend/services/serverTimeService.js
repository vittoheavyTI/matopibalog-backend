'use strict';

// Relógio autoritativo do servidor para saudação/data do painel.
// O aparelho pode estar com hora/fuso errados; a API devolve o instante do
// servidor (UTC/epoch) e o fuso da operação. Resolução do fuso, nesta ordem:
// usuário -> unidade selecionada -> unidade primária do usuário -> unidade
// padrão da empresa -> empresa -> America/Sao_Paulo. Qualquer falha de leitura
// degrada para o padrão, nunca derruba o endpoint.
//
// Incidente 2026-12-16: /auth/server-time levava 3–4,8s repetidamente. A
// resolução fazia até 6 consultas SEQUENCIAIS ao Supabase (usuário,
// membership, unidade, unidade padrão, empresa), sem cache, a cada sync do
// cabeçalho (5 min + foco). Correção: consultas independentes em ondas
// paralelas (precedência e isolamento por empresa preservados) e cache do
// fuso resolvido por usuário+unidade por 5 min, com dedupe em voo. O
// instante devolvido continua sendo o do momento da resposta.

const TIMEZONE_PADRAO = 'America/Sao_Paulo';
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 2000;
const cacheFuso = new Map(); // chave -> { valor, expiraEm } | { promessa }

function timezoneValido(valor) {
  if (typeof valor !== 'string') return null;
  const tz = valor.trim();
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

function timezoneDeRegistro(registro) {
  if (!registro || typeof registro !== 'object') return null;
  return timezoneValido(registro.timezone)
    || timezoneValido(registro.fuso_horario)
    || timezoneValido(registro.time_zone)
    || null;
}

async function lerUm(db, tabela, aplicar) {
  try {
    let query = db.from(tabela).select('*');
    query = aplicar(query);
    const { data, error } = await query.maybeSingle();
    if (error) return null;
    return data || null;
  } catch {
    return null;
  }
}

async function lerMembershipPrimaria(db, usuarioId) {
  try {
    const { data, error } = await db
      .from('usuario_operacional_memberships')
      .select('unidade_operacional_id, is_primary, status')
      .eq('usuario_id', usuarioId)
      .eq('status', 'ativo')
      .not('unidade_operacional_id', 'is', null)
      .order('is_primary', { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) return null;
    return data[0]?.unidade_operacional_id || null;
  } catch {
    return null;
  }
}

async function resolverTimezoneOperacao(db, { usuarioId, unidadeSelecionadaId } = {}) {
  // Onda 1: leituras independentes em paralelo. A unidade selecionada é
  // lida sem filtro de empresa aqui, mas só é ACEITA depois de conferir
  // empresa_id contra a do usuário (mesmo isolamento de antes).
  const [usuario, unidadePrimariaId, unidadeSelecionada] = await Promise.all([
    usuarioId ? lerUm(db, 'usuarios', (q) => q.eq('id', usuarioId)) : null,
    usuarioId ? lerMembershipPrimaria(db, usuarioId) : null,
    unidadeSelecionadaId
      ? lerUm(db, 'unidades_operacionais', (q) => q.eq('id', unidadeSelecionadaId).eq('status', 'ativo'))
      : null,
  ]);

  const tzUsuario = timezoneDeRegistro(usuario);
  if (tzUsuario) return { timezone: tzUsuario, source: 'usuario' };

  const empresaId = usuario?.empresa_id || null;

  if (unidadeSelecionada && (!empresaId || unidadeSelecionada.empresa_id === empresaId)) {
    const tz = timezoneDeRegistro(unidadeSelecionada);
    if (tz) return { timezone: tz, source: 'unidade_selecionada' };
  }

  // Onda 2: candidatos restantes em paralelo; precedência aplicada na
  // leitura dos resultados, não na ordem das consultas.
  const [unidadeUsuario, unidadePadrao, empresa] = await Promise.all([
    unidadePrimariaId
      ? lerUm(db, 'unidades_operacionais', (q) => q.eq('id', unidadePrimariaId).eq('status', 'ativo'))
      : null,
    empresaId
      ? lerUm(db, 'unidades_operacionais', (q) => q
        .eq('empresa_id', empresaId)
        .eq('status', 'ativo')
        .eq('is_default', true))
      : null,
    empresaId ? lerUm(db, 'empresas', (q) => q.eq('id', empresaId)) : null,
  ]);

  const tzUnidadeUsuario = timezoneDeRegistro(unidadeUsuario);
  if (tzUnidadeUsuario) return { timezone: tzUnidadeUsuario, source: 'unidade_usuario' };

  const tzUnidadePadrao = timezoneDeRegistro(unidadePadrao);
  if (tzUnidadePadrao) return { timezone: tzUnidadePadrao, source: 'unidade_padrao_empresa' };

  const tzEmpresa = timezoneDeRegistro(empresa);
  if (tzEmpresa) return { timezone: tzEmpresa, source: 'empresa' };

  return { timezone: TIMEZONE_PADRAO, source: 'padrao' };
}

async function resolverComCache(db, opcoes) {
  const chave = `${opcoes.usuarioId || ''}|${opcoes.unidadeSelecionadaId || ''}`;
  const agoraMs = Date.now();
  const entrada = cacheFuso.get(chave);
  if (entrada?.valor && entrada.expiraEm > agoraMs) return entrada.valor;
  if (entrada?.promessa) return entrada.promessa;

  const promessa = resolverTimezoneOperacao(db, opcoes)
    .then((valor) => {
      if (cacheFuso.size >= CACHE_MAX) cacheFuso.delete(cacheFuso.keys().next().value);
      cacheFuso.set(chave, { valor, expiraEm: Date.now() + CACHE_TTL_MS });
      return valor;
    })
    .catch((erro) => {
      cacheFuso.delete(chave);
      throw erro;
    });
  cacheFuso.set(chave, { promessa });
  return promessa;
}

async function montarServerTime(db, opcoes = {}, agora = new Date()) {
  const { timezone, source } = await resolverComCache(db, opcoes);
  return {
    server_time: agora.toISOString(),
    server_epoch_ms: agora.getTime(),
    timezone,
    timezone_source: source,
  };
}

function limparCacheServerTime() {
  cacheFuso.clear();
}

module.exports = {
  TIMEZONE_PADRAO,
  timezoneValido,
  timezoneDeRegistro,
  resolverTimezoneOperacao,
  montarServerTime,
  limparCacheServerTime,
};
