'use strict';

// Job one-shot (cron externo Railway a cada 5 min, padrão torreAlertas):
// expira chamadas de frete 'aberta' vencidas e avisa o gestor, sem esperar
// alguém listar (Frente O, 2026-12-19). Sem redistribuição automática
// (decisão do Jordão): o aviso pede nova chamada para as vagas restantes.
// A expiração e o aviso vivem no claim CAS de
// freightCallService.expirarChamadasVencidas — o mesmo caminho da
// expiração preguiçosa, então job e listagem nunca avisam duas vezes.
// Uso: node jobs/expirarChamadasFrete.js
//
// Registro do serviço de cron no Railway é passo externo (gate de
// custo/navegador) e NÃO faz parte deste código: sem ele o job não roda
// em produção e a expiração segue preguiçosa, já com aviso ao gestor
// quando ela acontecer (railway.cron.expirar-chamadas.toml).

const supabase = require('../config/supabase');
const { expirarChamadasVencidas } = require('../services/freightCalls/freightCallService');

const LIMITE_RODADA = 500;

async function expirarChamadasVencidasJob({ agora = new Date(), db = supabase, limite = LIMITE_RODADA } = {}) {
  const instante = agora instanceof Date ? agora : new Date(agora);
  const teto = Number.isFinite(Number(limite)) && Number(limite) > 0
    ? Math.floor(Number(limite))
    : LIMITE_RODADA;
  // Varredura da plataforma (job não é de um tenant), mas a escrita é por
  // empresa: agrupar e chamar expirarChamadasVencidas com escopo preserva
  // a trava anti cross-tenant da Frente G. Vencidas mais antigas primeiro;
  // lê teto+1 só para declarar `truncado` honesto (a próxima rodada pega
  // o resto, sem duplicar aviso — claim CAS + dedupe_key).
  const { data: vencidas, error } = await db
    .from('freight_calls')
    .select('id, empresa_id')
    .eq('status', 'aberta')
    .lte('expires_at', instante.toISOString())
    .order('expires_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(teto + 1);
  if (error) throw error;

  const truncado = (vencidas || []).length > teto;
  const lote = (vencidas || []).slice(0, teto);
  const idsPorEmpresa = new Map();
  for (const chamada of lote) {
    if (!idsPorEmpresa.has(chamada.empresa_id)) idsPorEmpresa.set(chamada.empresa_id, []);
    idsPorEmpresa.get(chamada.empresa_id).push(chamada.id);
  }

  let expiradas = 0;
  let falhas = 0;
  for (const [empresaId, ids] of idsPorEmpresa) {
    try {
      const idsExpirados = await expirarChamadasVencidas(db, empresaId, ids);
      expiradas += idsExpirados.length;
    } catch (erro) {
      // Erro numa empresa não impede as demais; a próxima rodada tenta de
      // novo (a chamada segue 'aberta' vencida até convergir).
      falhas += 1;
      console.error('[expirar-chamadas-frete] empresa', empresaId, erro?.message || erro);
    }
  }

  return {
    avaliadas: lote.length,
    expiradas,
    empresas: idsPorEmpresa.size,
    falhas,
    truncado,
  };
}

if (require.main === module) {
  expirarChamadasVencidasJob()
    .then((r) => { console.log('[expirar-chamadas-frete]', r); process.exit(0); })
    .catch((err) => { console.error('[expirar-chamadas-frete] falha', err.message || err); process.exit(1); });
}

module.exports = { expirarChamadasVencidasJob, LIMITE_RODADA };
