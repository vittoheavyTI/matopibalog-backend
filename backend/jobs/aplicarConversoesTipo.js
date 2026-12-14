'use strict';

// Job one-shot (padrão cron externo Railway, como expirarTrials): efetiva
// conversões de tipo de conta agendadas cuja vigência chegou (migration 107).
// Idempotente: só toca linhas com tipo_pendente vencido e limpa o pendente no
// mesmo update; rodar de novo não reaplica. Sem cobrança real: muda
// tipo/plano/quantidade; fatura/Asaas seguem o fluxo normal de sync.
// Uso: node jobs/aplicarConversoesTipo.js

const supabase = require('../config/supabase');

async function aplicarConversoesVencidas({ agora = new Date(), db = supabase } = {}) {
  const { data, error } = await db
    .from('empresas')
    .select('id, nome, tipo, tipo_pendente, tipo_pendente_vigencia, tipo_pendente_plano_id, tipo_pendente_quantidade')
    .not('tipo_pendente', 'is', null)
    .lte('tipo_pendente_vigencia', agora.toISOString());
  if (error) throw error;
  let aplicadas = 0;
  for (const empresa of data || []) {
    const upd = {
      tipo: empresa.tipo_pendente,
      plano_id: empresa.tipo_pendente_plano_id || null,
      quantidade_contratada: empresa.tipo_pendente_quantidade || (empresa.tipo_pendente === 'autonomo' ? 1 : null),
      quantidade_contratada_atualizada_em: agora.toISOString(),
      quantidade_contratada_motivo: 'conversao_tipo_conta_vigencia',
      tipo_pendente: null,
      tipo_pendente_vigencia: null,
      tipo_pendente_plano_id: null,
      tipo_pendente_quantidade: null,
    };
    // CAS: só aplica se o pendente continua o mesmo (corrida com outro job).
    const { data: rows, error: updErr } = await db
      .from('empresas').update(upd)
      .eq('id', empresa.id).eq('tipo_pendente', empresa.tipo_pendente)
      .select('id');
    if (updErr) throw updErr;
    if (rows && rows.length > 0) aplicadas += 1;
  }
  return { vencidas: (data || []).length, aplicadas };
}

if (require.main === module) {
  aplicarConversoesVencidas()
    .then((r) => { console.log('[conversoes-tipo]', r); process.exit(0); })
    .catch((err) => { console.error('[conversoes-tipo] falha', err.message || err); process.exit(1); });
}

module.exports = { aplicarConversoesVencidas };
