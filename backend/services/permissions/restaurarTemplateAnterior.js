'use strict';

// Restauração compensatória do template anterior (M1, auditoria
// 2026-12-27, PR #918): quando o vínculo de escopo falha DEPOIS de a RPC
// `atribuir_template_guardando_ultimo_admin` gravar o template novo, o
// estado anterior real precisa voltar — inclusive template null e o
// `tipo` que a RPC sobrescreveu com o stable_key novo.
//
// Caminho preferencial (migration 154, NÃO aplicada por esta PR): RPC
// `restaurar_template_anterior_guardando_ultimo_admin`, que faz tudo numa
// transação sob o MESMO advisory lock por empresa da guarda de último
// admin ('guarda_ultimo_admin'): CAS no template gravado por esta
// requisição, guarda de governança, update template+tipo e evento de
// auditoria. Sem ela, o update direto de restauração roda fora do lock —
// o PostgREST não permite adquirir advisory lock transacional pelo
// cliente (cada chamada é uma transação própria).
//
// Fallback pré-154 (deploy do backend pode preceder a aplicação da
// migration, que é gate próprio): SÓ quando a RPC está ausente
// (PGRST202/42883 — função inexistente no schema cache/banco), reproduz
// o caminho anterior da #918: template anterior não-null volta pela RPC
// guardada existente; o acerto final de template+tipo é update
// condicional (id+empresa+template ainda igual ao esperado, exatamente
// 1 linha) e, com anterior null, o evento de auditoria é inserido à mão.
// Qualquer outro erro da RPC nova (guarda de último admin, CAS
// divergente, template inexistente) NÃO cai no fallback: é recusa
// deliberada do banco e vira compensação incompleta declarada — repetir
// por fora do lock desfaria a proteção que a RPC acabou de aplicar.
//
// Contrato: nunca lança. Retorna
//   { ok: true, via: 'rpc' | 'fallback' }
//   { ok: false, via, etapa: 'perfil_anterior' | 'perfil_anterior_auditoria', erro }
// `etapa=perfil_anterior_auditoria` significa: perfil restaurado, só o
// evento de auditoria não gravou (só alcançável no fallback; na RPC o
// evento é da mesma transação).

const RPC_RESTAURAR = 'restaurar_template_anterior_guardando_ultimo_admin';

function rpcAusente(error) {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  const msg = String(error.message || '');
  return msg.includes(RPC_RESTAURAR)
    && /does not exist|not found|schema cache|could not find/i.test(msg);
}

async function restaurarViaFallback(supabase, {
  empresaId, usuarioId, actorId, templateAnterior, tipoAnterior,
  templateGravado, motivo,
}) {
  try {
    if (templateAnterior) {
      const { error: rollbackError } = await supabase.rpc(
        'atribuir_template_guardando_ultimo_admin', {
          p_usuario_id: usuarioId, p_empresa_id: empresaId,
          p_template_id: templateAnterior, p_actor_user_id: actorId || null,
        });
      if (rollbackError) throw rollbackError;
    }
    const restauracao = { permission_template_id: templateAnterior ?? null };
    if (tipoAnterior !== undefined && tipoAnterior !== null) {
      restauracao.tipo = tipoAnterior;
    }
    // CAS: só restaura se o template vigente ainda é o que ESTA
    // requisição gravou (ou o anterior já restaurado pela RPC acima).
    // Mudança concorrente de outro operador não é sobrescrita.
    const { data: restaurado, error: erroRestaurar } = await supabase
      .from('usuarios')
      .update(restauracao)
      .eq('id', usuarioId)
      .eq('empresa_id', empresaId)
      .eq('permission_template_id', templateAnterior || templateGravado)
      .select('id');
    if (erroRestaurar) throw erroRestaurar;
    if (!Array.isArray(restaurado) || restaurado.length !== 1) {
      throw new Error('restauração do perfil anterior não afetou exatamente 1 registro');
    }
    // Com template anterior, a RPC guardada já inseriu o evento; com
    // anterior null, sem este insert a trilha mostraria a atribuição
    // nova sem a restauração. Action dentro do CHECK da migration 072.
    if (!templateAnterior) {
      const { error: erroEvento } = await supabase
        .from('permission_change_events')
        .insert({
          empresa_id: empresaId,
          action: 'user.template_changed',
          actor_user_id: actorId || null,
          target_type: 'user',
          target_id: usuarioId,
          before_value: templateGravado || null,
          after_value: null,
          metadata: {
            restauracao_compensatoria: true,
            motivo,
            tipo_anterior: tipoAnterior ?? null,
          },
        });
      if (erroEvento) {
        return {
          ok: false, via: 'fallback', etapa: 'perfil_anterior_auditoria',
          erro: erroEvento,
        };
      }
    }
    return { ok: true, via: 'fallback' };
  } catch (erro) {
    return { ok: false, via: 'fallback', etapa: 'perfil_anterior', erro };
  }
}

async function restaurarTemplateAnterior(supabase, {
  empresaId, usuarioId, actorId = null, templateAnterior = null,
  tipoAnterior = null, templateGravado, motivo = 'vinculo_escopo_falhou',
  logger = console,
} = {}) {
  let rpcError = null;
  try {
    const { error } = await supabase.rpc(RPC_RESTAURAR, {
      p_usuario_id: usuarioId,
      p_empresa_id: empresaId,
      p_template_id: templateAnterior ?? null,
      p_tipo_anterior: tipoAnterior ?? null,
      p_template_esperado: templateGravado,
      p_actor_user_id: actorId || null,
      p_motivo: motivo,
    });
    rpcError = error || null;
  } catch (e) {
    rpcError = e;
  }
  if (!rpcError) return { ok: true, via: 'rpc' };
  if (!rpcAusente(rpcError)) {
    return { ok: false, via: 'rpc', etapa: 'perfil_anterior', erro: rpcError };
  }
  // Migration 154 ainda não aplicada neste ambiente: fallback fora do
  // advisory lock (risco residual registrado na migration e no relatório
  // da frente). Log em nível de aviso para a ausência ser visível na
  // operação até a aplicação — nunca silenciosa.
  (logger.warn || logger.error || console.warn).call(logger,
    `[restaurarTemplateAnterior] RPC ${RPC_RESTAURAR} ausente `
    + '(migration 154 não aplicada); restauração pelo fallback fora do '
    + `advisory lock empresa=${empresaId} usuario=${usuarioId}`);
  return restaurarViaFallback(supabase, {
    empresaId, usuarioId, actorId, templateAnterior, tipoAnterior,
    templateGravado, motivo,
  });
}

module.exports = { restaurarTemplateAnterior, rpcAusente, RPC_RESTAURAR };
