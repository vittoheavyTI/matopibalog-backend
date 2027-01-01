'use strict';

// Relatório de auditoria de operadores: quem fez o quê, quando, com motivo,
// antes/depois e contexto. Tenant-scoped; formato JSON ou CSV (?formato=csv).
//
// Lote 2 (2026-12-14) — correções da auditoria de PDFs/Relatórios:
// - paginação real: `offset` + `total` (count exato), não só o tamanho da página;
// - filtro de resultado (`resultado=sucesso|falha`);
// - `ate` só-data (yyyy-MM-dd) é INCLUSIVO até o fim do dia (antes excluía o dia);
// - CSV com BOM (Excel pt-BR), cabeçalho em pt-BR e aviso quando truncar no teto;
// - gerente com audit.view (sem permissions.manage) só vê módulos
//   OPERACIONAIS — governança/financeiro/plataforma ficam com
//   Administrador/Gestor/super-admin. A trilha não guarda unidade/região,
//   então o recorte do gerente é por módulo (limite documentado).

const supabase = require('../config/supabase');
const {
  SUPPORT_TEMPLATE_KEYS, TEMPLATE_META,
} = require('../services/permissions/permissionRegistry');
const { idsPlataformaEntre } = require('../services/permissions/platformUsers');

function csvEscape(value) {
  let text = value == null ? '' : String(value);
  // Anti CSV/formula injection: célula iniciada por = + - @ (com tab/CR/LF/
  // espaço antes) ou por tab/CR é neutralizada com apóstrofo ao abrir em
  // planilha. Citar sempre que houver separador, vírgula, aspas ou quebra
  // (CR inclusive, senão a célula quebra a linha do CSV).
  if (/^[\t\r\n ]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return /[";,\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Whitelist explícita: nunca request_payload nem colunas futuras da tabela.
const COLUNAS_AUDITORIA = 'id, empresa_id, actor_user_id, actor_name, actor_role, is_super_admin, action, module, entity_type, entity_id, method, path, status_code, success, reason, before_snapshot, after_snapshot, ip, user_agent, request_id, correlation_id, duration_ms, created_at';

// Módulos (primeiro segmento da rota) que o gerente enxerga na auditoria.
// Fora da lista: admin (usuários/permissões), configuracoes, painel-admin,
// planos/contratacao/pagamentos (financeiro SaaS), integracoes,
// observabilidade, fiscal, ai — governança/plataforma.
const MODULOS_OPERACIONAIS_AUDITORIA = Object.freeze([
  'fretes', 'despesas', 'abastecimentos', 'vales', 'fleet',
  'operation-campaigns', 'dispatch', 'operacional', 'rede-parceiros',
  'shipper-inbox', 'portal', 'dashboard', 'relatorios', 'notificacoes',
]);

const LIMITE_MAXIMO = 500;
// Teto de offset: paginação profunda sem teto permite range gigante no
// PostgREST (erro/custo) para quem tem audit.view. 10.000 = 20 páginas no
// limite máximo (500) ou 100 no padrão (100) — além disso o caminho é
// refinar período/filtros; o `total` exato continua informado e o offset
// devolvido é o já limitado (sem fingir página que não foi entregue).
const OFFSET_MAXIMO = 10000;

// Data de calendário real: regex sozinha aceita 2026-02-30/mês 13/dia 00 e
// `new Date` transborda 30/02 para março. Validar ano/mês/dia (bissexto
// inclusive) e hora/minuto/segundo antes de aceitar qualquer formato.
function dataCalendarioValida(ano, mes, dia) {
  if (mes < 1 || mes > 12 || dia < 1) return false;
  const bissexto = ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0);
  const diasNoMes = [31, bissexto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return dia <= diasNoMes[mes - 1];
}

const SO_DATA = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATA_HORA_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;

// `ate=2026-12-14` (só data) vira fim do dia; datetime ISO válido usa como
// veio. Retorna null para vazio e undefined para inválido (400 no chamador).
// Formatos não-ISO (2026/02/30, 2026-2-3, 30/02/2026) são rejeitados: a tela
// envia só AAAA-MM-DD e aceitar formato ambíguo muda o período em silêncio.
function normalizarLimite(valor, fimDoDia) {
  const texto = String(valor || '').trim();
  if (!texto) return null;
  const soData = SO_DATA.exec(texto);
  if (soData) {
    if (!dataCalendarioValida(Number(soData[1]), Number(soData[2]), Number(soData[3]))) return undefined;
    return fimDoDia ? `${texto}T23:59:59.999` : `${texto}T00:00:00.000`;
  }
  const dataHora = DATA_HORA_ISO.exec(texto);
  if (!dataHora) return undefined;
  const [, ano, mes, dia, hora, minuto, segundo] = dataHora;
  if (!dataCalendarioValida(Number(ano), Number(mes), Number(dia))) return undefined;
  if (Number(hora) > 23 || Number(minuto) > 59 || Number(segundo || 0) > 59) return undefined;
  return Number.isNaN(new Date(texto).getTime()) ? undefined : texto;
}

function normalizarAte(valor) {
  return normalizarLimite(valor, true);
}

function normalizarDe(valor) {
  return normalizarLimite(valor, false);
}

// Quem enxerga tudo: super-admin ou quem tem permissions.manage
// (Administrador/Gestor). Gerente só com audit.view = recorte operacional.
function escopoOperacionalApenas(req) {
  if (req.user && req.user.is_super_admin === true) return false;
  const eff = req._effectivePermissions && req._effectivePermissions.permissions;
  return !(eff && eff['permissions.manage'] === true);
}

// Escopo de empresa (2026-12-14, mesmo do Centro de Relatórios):
// super-admin pode pedir empresa_id=todas (todas as empresas) ou uma
// empresa; cliente NUNCA — para ele o parâmetro é ignorado pelo tenant e
// aqui a empresa é sempre a da conta dele (req.empresa_id do token).
function todasAsEmpresas(req) {
  return req.user && req.user.is_super_admin === true
    && String(req.query.empresa_id || '') === 'todas';
}

// Cliente nunca vê perfil interno da plataforma (suporte/super-admin —
// mesma regra de adminController/permissões, vazamento confirmado por
// Jordão em 2026-12-17). Formato REAL do evento (operatorAudit.js):
// actor_role = user.role || user.tipo, ou seja 'admin'/'motorista' — o
// suporte NÃO aparece como stable_key no actor_role. Quem denuncia o ator
// interno é is_super_admin=true e a classificação de plataforma do
// actor_user_id (template de suporte/platformOnly/override, via
// platformUsers — fail-closed: erro ao classificar derruba a resposta,
// nunca entrega sem mascarar). Para quem não é super-admin:
// - ator da plataforma vira "Suporte Matopiba", sem nome real, papel,
//   actor_user_id nem flag is_super_admin (payload JSON, CSV e PDF, que
//   consome o mesmo payload);
// - snapshots (antes/depois = payload/resposta sanitizados) perdem
//   stable_key/display_name de suporte, is_super_admin/
//   actor_is_super_admin verdadeiros e o nome de objeto identificado
//   como da plataforma, em qualquer profundidade.
// Ator da própria empresa (admin/motorista) é preservado: a auditoria é
// justamente quem fez o quê dentro da empresa.
const NOME_SUPORTE = 'Suporte Matopiba';
const DISPLAY_SUPORTE = SUPPORT_TEMPLATE_KEYS
  .map((key) => TEMPLATE_META[key] && TEMPLATE_META[key].display_name)
  .filter(Boolean);
// Textos livres (ex.: descricao do template legado) podem embutir a chave
// ou o nome do perfil de suporte; trocar a ocorrência, maior primeiro.
const TERMOS_SUPORTE = [...SUPPORT_TEMPLATE_KEYS, ...DISPLAY_SUPORTE]
  .sort((a, b) => b.length - a.length);

function mascararTexto(valor) {
  let texto = valor;
  for (const termo of TERMOS_SUPORTE) {
    if (texto.includes(termo)) texto = texto.split(termo).join(NOME_SUPORTE);
  }
  return texto;
}

function objetoDaPlataforma(obj) {
  return obj.is_super_admin === true
    || obj.actor_is_super_admin === true
    || SUPPORT_TEMPLATE_KEYS.includes(obj.stable_key)
    || DISPLAY_SUPORTE.includes(obj.display_name);
}

function mascararSnapshot(valor) {
  if (Array.isArray(valor)) return valor.map(mascararSnapshot);
  if (valor && typeof valor === 'object') {
    const plataforma = objetoDaPlataforma(valor);
    const out = {};
    for (const [chaveBruta, v] of Object.entries(valor)) {
      const chave = mascararTexto(chaveBruta);
      if (chave === 'is_super_admin' || chave === 'actor_is_super_admin') {
        out[chave] = false;
      } else if (chave === 'stable_key' && SUPPORT_TEMPLATE_KEYS.includes(v)) {
        out[chave] = null;
      } else if (chave === 'display_name' && DISPLAY_SUPORTE.includes(v)) {
        out[chave] = NOME_SUPORTE;
      } else if (plataforma && ['nome', 'name', 'actor_name', 'email'].includes(chave)) {
        out[chave] = NOME_SUPORTE;
      } else if (plataforma && chave === 'actor_user_id') {
        out[chave] = null;
      } else {
        out[chave] = mascararSnapshot(v);
      }
    }
    return out;
  }
  if (typeof valor !== 'string') return valor;
  return SUPPORT_TEMPLATE_KEYS.includes(valor) || DISPLAY_SUPORTE.includes(valor)
    ? NOME_SUPORTE
    : mascararTexto(valor);
}

async function sanitizarEventos(req, eventos) {
  const lista = eventos || [];
  if (req.user && req.user.is_super_admin === true) return lista;
  const atoresPlataforma = await idsPlataformaEntre(
    supabase, lista.map((e) => e.actor_user_id));
  return lista.map((e) => {
    const interno = e.is_super_admin === true
      || SUPPORT_TEMPLATE_KEYS.includes(e.actor_role)
      || (e.actor_user_id && atoresPlataforma.has(e.actor_user_id));
    return {
      ...e,
      actor_user_id: interno ? null : e.actor_user_id,
      actor_name: interno ? NOME_SUPORTE : e.actor_name,
      actor_role: interno ? null : e.actor_role,
      is_super_admin: false,
      reason: typeof e.reason === 'string' ? mascararTexto(e.reason) : e.reason,
      before_snapshot: mascararSnapshot(e.before_snapshot ?? null),
      after_snapshot: mascararSnapshot(e.after_snapshot ?? null),
    };
  });
}

function aplicarFiltros(query, req, { de, ate }) {
  let q = todasAsEmpresas(req) ? query : query.eq('empresa_id', req.empresa_id);
  if (escopoOperacionalApenas(req)) q = q.in('module', [...MODULOS_OPERACIONAIS_AUDITORIA]);
  if (req.query.modulo) q = q.eq('module', String(req.query.modulo));
  if (req.query.acao) q = q.eq('action', String(req.query.acao));
  if (req.query.ator) q = q.eq('actor_user_id', String(req.query.ator));
  if (req.query.entidade_id) q = q.eq('entity_id', String(req.query.entidade_id));
  if (req.query.resultado === 'sucesso') q = q.eq('success', true);
  if (req.query.resultado === 'falha') q = q.eq('success', false);
  if (de) q = q.gte('created_at', de);
  if (ate) q = q.lte('created_at', ate);
  return q;
}

async function getAuditoriaOperadores(req, res) {
  try {
    if (!req.empresa_id && !todasAsEmpresas(req)) {
      return res.status(400).json({
        message: 'Selecione uma empresa para consultar a auditoria de operadores.',
        eventos: [], total: 0,
      });
    }
    const de = normalizarDe(req.query.de);
    const ate = normalizarAte(req.query.ate);
    if (de === undefined || ate === undefined) {
      return res.status(400).json({ message: 'Período inválido: confira as datas de início e fim.' });
    }
    if (de && ate && new Date(de).getTime() > new Date(ate).getTime()) {
      return res.status(400).json({ message: 'Período inválido: a data inicial é posterior à data final.' });
    }
    if (req.query.resultado && !['sucesso', 'falha'].includes(String(req.query.resultado))) {
      return res.status(400).json({ message: 'Resultado inválido: use sucesso ou falha.' });
    }
    // IDs malformados viram 400 pt-BR, não erro 500 do banco (uuid).
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!todasAsEmpresas(req) && !UUID.test(String(req.empresa_id))) {
      return res.status(400).json({ message: 'Empresa inválida para consultar a auditoria.' });
    }
    if (req.query.ator && !UUID.test(String(req.query.ator))) {
      return res.status(400).json({ message: 'Filtro de operador inválido.' });
    }

    // Paginação inteira: fracionário/NaN não pode virar erro do PostgREST.
    const limiteBruto = Number(req.query.limite);
    const limite = Math.min(LIMITE_MAXIMO, Math.max(1,
      Number.isFinite(limiteBruto) && req.query.limite !== undefined && req.query.limite !== ''
        ? Math.floor(limiteBruto) : 100));
    const offsetBruto = Number(req.query.offset);
    const offset = offsetBruto === Infinity
      ? OFFSET_MAXIMO
      : Number.isFinite(offsetBruto)
        ? Math.min(OFFSET_MAXIMO, Math.max(0, Math.floor(offsetBruto)))
        : 0;
    const formatoCsv = String(req.query.formato || '').toLowerCase() === 'csv';

    // CSV exporta até o teto a partir do offset pedido; JSON pagina.
    const teto = formatoCsv ? LIMITE_MAXIMO : limite;
    const query = aplicarFiltros(
      supabase.from('operator_audit_events').select(COLUNAS_AUDITORIA, { count: 'exact' }),
      req, { de, ate },
    )
      // Desempate por id: created_at igual entre páginas/CSV duplicaria ou
      // pularia itens sem ordem secundária estável.
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + teto - 1);

    const { data, error, count } = await query;
    if (error) {
      // Antes da migration 092: relatório vazio com aviso, sem erro 500.
      if (/operator_audit_events/.test(error.message || '')) {
        return res.json({ eventos: [], total: 0, offset, limite, aviso: 'Auditoria global ainda não ativada (migration 092 pendente).' });
      }
      throw error;
    }

    const total = typeof count === 'number' ? count : (data || []).length;
    const truncado = offset + (data || []).length < total;
    const eventos = await sanitizarEventos(req, data || []);

    if (formatoCsv) {
      const header = ['quando', 'empresa_id', 'quem', 'papel', 'acao', 'modulo', 'entidade', 'entidade_id', 'metodo', 'rota', 'status', 'resultado', 'motivo', 'ip', 'antes', 'depois'];
      const lines = [header.join(';')];
      for (const e of eventos) {
        lines.push([
          e.created_at, e.empresa_id, e.actor_name || e.actor_user_id || 'Sistema', e.actor_role,
          e.action, e.module, e.entity_type, e.entity_id, e.method, e.path,
          e.status_code, e.success ? 'sucesso' : 'falha', e.reason, e.ip,
          e.before_snapshot ? JSON.stringify(e.before_snapshot) : '',
          e.after_snapshot ? JSON.stringify(e.after_snapshot) : '',
        ].map(csvEscape).join(';'));
      }
      if (truncado) {
        lines.push(csvEscape(`AVISO: exportação truncada em ${(data || []).length} de ${total} registros. Refine o período ou os filtros para exportar o restante.`));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="auditoria-operadores.csv"');
      // BOM para o Excel pt-BR abrir acentos corretamente.
      return res.send(`\uFEFF${lines.join('\r\n')}`);
    }

    return res.json({
      eventos,
      total,
      offset,
      limite,
      truncado,
      escopo: escopoOperacionalApenas(req) ? 'operacional' : 'completo',
    });
  } catch (err) {
    console.error('[auditoria] erro:', err && err.message);
    return res.status(500).json({ message: 'Erro ao gerar relatório de auditoria.' });
  }
}

module.exports = {
  getAuditoriaOperadores,
  todasAsEmpresas,
  csvEscape,
  normalizarAte,
  normalizarDe,
  escopoOperacionalApenas,
  sanitizarEventos,
  MODULOS_OPERACIONAIS_AUDITORIA,
  LIMITE_MAXIMO,
  OFFSET_MAXIMO,
};
