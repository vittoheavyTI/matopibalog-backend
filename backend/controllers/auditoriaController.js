'use strict';

// Relatório de auditoria de operadores: quem fez o quê, quando, com motivo,
// antes/depois e contexto. Tenant-scoped; formato JSON ou CSV (?formato=csv).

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

async function getAuditoriaOperadores(req, res) {
  try {
    const limite = Math.min(500, Math.max(1, Number(req.query.limite) || 100));
    let query = supabase
      .from('operator_audit_events')
      .select(COLUNAS_AUDITORIA)
      .eq('empresa_id', req.empresa_id)
      .order('created_at', { ascending: false })
      .limit(limite);
    if (req.query.modulo) query = query.eq('module', String(req.query.modulo));
    if (req.query.acao) query = query.eq('action', String(req.query.acao));
    if (req.query.ator) query = query.eq('actor_user_id', String(req.query.ator));
    if (req.query.entidade_id) query = query.eq('entity_id', String(req.query.entidade_id));
    if (req.query.de) query = query.gte('created_at', String(req.query.de));
    if (req.query.ate) query = query.lte('created_at', String(req.query.ate));

    const { data, error } = await query;
    if (error) {
      // Antes da migration 092: relatório vazio com aviso, sem erro 500.
      if (/operator_audit_events/.test(error.message || '')) {
        return res.json({ eventos: [], aviso: 'Auditoria global ainda não ativada (migration 092 pendente).' });
      }
      throw error;
    }

    if (String(req.query.formato || '').toLowerCase() === 'csv') {
      const header = ['quando', 'quem', 'papel', 'acao', 'modulo', 'entidade', 'entidade_id', 'metodo', 'rota', 'status', 'motivo', 'ip', 'antes', 'depois'];
      const lines = [header.join(';')];
      for (const e of data || []) {
        lines.push([
          e.created_at, e.actor_name || e.actor_user_id || 'Sistema', e.actor_role,
          e.action, e.module, e.entity_type, e.entity_id, e.method, e.path,
          e.status_code, e.reason, e.ip,
          e.before_snapshot ? JSON.stringify(e.before_snapshot) : '',
          e.after_snapshot ? JSON.stringify(e.after_snapshot) : '',
        ].map(csvEscape).join(';'));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="auditoria-operadores.csv"');
      return res.send(lines.join('\n'));
    }

    return res.json({ eventos: data || [], total: (data || []).length });
  } catch (err) {
    console.error('[auditoria] erro:', err && err.message);
    return res.status(500).json({ message: 'Erro ao gerar relatório de auditoria.' });
  }
}

module.exports = { getAuditoriaOperadores, csvEscape };
