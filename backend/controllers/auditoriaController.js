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

function csvEscape(value) {
  let text = value == null ? '' : String(value);
  // Anti CSV/formula injection: célula iniciada por = + - @ (ou tab/CR antes)
  // é neutralizada com apóstrofo ao abrir em planilha.
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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

// `ate=2026-12-14` (só data) vira fim do dia; com hora, usa como veio.
// Retorna null para vazio e undefined para inválido (chamador responde 400).
function normalizarAte(valor) {
  const texto = String(valor || '').trim();
  if (!texto) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return `${texto}T23:59:59.999`;
  const d = new Date(texto);
  return Number.isNaN(d.getTime()) ? undefined : texto;
}

function normalizarDe(valor) {
  const texto = String(valor || '').trim();
  if (!texto) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return `${texto}T00:00:00.000`;
  const d = new Date(texto);
  return Number.isNaN(d.getTime()) ? undefined : texto;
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
    if (de && ate && de > ate) {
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

    const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number(req.query.limite) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const formatoCsv = String(req.query.formato || '').toLowerCase() === 'csv';

    // CSV exporta até o teto a partir do offset pedido; JSON pagina.
    const teto = formatoCsv ? LIMITE_MAXIMO : limite;
    const query = aplicarFiltros(
      supabase.from('operator_audit_events').select(COLUNAS_AUDITORIA, { count: 'exact' }),
      req, { de, ate },
    )
      .order('created_at', { ascending: false })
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

    if (formatoCsv) {
      const header = ['quando', 'empresa_id', 'quem', 'papel', 'acao', 'modulo', 'entidade', 'entidade_id', 'metodo', 'rota', 'status', 'resultado', 'motivo', 'ip', 'antes', 'depois'];
      const lines = [header.join(';')];
      for (const e of data || []) {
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
      eventos: data || [],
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
  MODULOS_OPERACIONAIS_AUDITORIA,
  LIMITE_MAXIMO,
};
