'use strict';

// Relógio autoritativo do servidor para saudação/data do painel.
// O aparelho pode estar com hora/fuso errados; a API devolve o instante do
// servidor (UTC/epoch) e o fuso da operação. Resolução do fuso, nesta ordem:
// usuário -> unidade selecionada -> unidade primária do usuário -> unidade
// padrão da empresa -> empresa -> America/Sao_Paulo. Qualquer falha de leitura
// degrada para o padrão, nunca derruba o endpoint.

const TIMEZONE_PADRAO = 'America/Sao_Paulo';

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

async function resolverTimezoneOperacao(db, { usuarioId, unidadeSelecionadaId } = {}) {
  const usuario = usuarioId
    ? await lerUm(db, 'usuarios', (q) => q.eq('id', usuarioId))
    : null;
  const tzUsuario = timezoneDeRegistro(usuario);
  if (tzUsuario) return { timezone: tzUsuario, source: 'usuario' };

  const empresaId = usuario?.empresa_id || null;

  if (unidadeSelecionadaId) {
    const unidade = await lerUm(db, 'unidades_operacionais', (q) => {
      let query = q.eq('id', unidadeSelecionadaId).eq('status', 'ativo');
      if (empresaId) query = query.eq('empresa_id', empresaId);
      return query;
    });
    const tz = timezoneDeRegistro(unidade);
    if (tz) return { timezone: tz, source: 'unidade_selecionada' };
  }

  if (usuarioId) {
    try {
      const { data, error } = await db
        .from('usuario_operacional_memberships')
        .select('unidade_operacional_id, is_primary, status')
        .eq('usuario_id', usuarioId)
        .eq('status', 'ativo')
        .not('unidade_operacional_id', 'is', null)
        .order('is_primary', { ascending: false })
        .limit(1);
      const unidadeId = !error && Array.isArray(data) ? data[0]?.unidade_operacional_id : null;
      if (unidadeId) {
        const unidade = await lerUm(db, 'unidades_operacionais', (q) => q.eq('id', unidadeId).eq('status', 'ativo'));
        const tz = timezoneDeRegistro(unidade);
        if (tz) return { timezone: tz, source: 'unidade_usuario' };
      }
    } catch { /* degrada para os próximos níveis */ }
  }

  if (empresaId) {
    const unidadePadrao = await lerUm(db, 'unidades_operacionais', (q) => q
      .eq('empresa_id', empresaId)
      .eq('status', 'ativo')
      .eq('is_default', true));
    const tzUnidade = timezoneDeRegistro(unidadePadrao);
    if (tzUnidade) return { timezone: tzUnidade, source: 'unidade_padrao_empresa' };

    const empresa = await lerUm(db, 'empresas', (q) => q.eq('id', empresaId));
    const tzEmpresa = timezoneDeRegistro(empresa);
    if (tzEmpresa) return { timezone: tzEmpresa, source: 'empresa' };
  }

  return { timezone: TIMEZONE_PADRAO, source: 'padrao' };
}

async function montarServerTime(db, opcoes = {}, agora = new Date()) {
  const { timezone, source } = await resolverTimezoneOperacao(db, opcoes);
  return {
    server_time: agora.toISOString(),
    server_epoch_ms: agora.getTime(),
    timezone,
    timezone_source: source,
  };
}

module.exports = {
  TIMEZONE_PADRAO,
  timezoneValido,
  timezoneDeRegistro,
  resolverTimezoneOperacao,
  montarServerTime,
};
