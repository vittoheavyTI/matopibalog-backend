'use strict';
// Aprovação do gestor configurável por empresa (2026-12-21).
// Opção em empresas.config_empresa.exige_aprovacao_gestor_frete (JSON já
// existente, sem migration para a opção). Desligada (padrão): Comercial fecha
// direto, como sempre. Ligada: quem NÃO tem launch.approve lança aguardando;
// gestor aprova/recusa e só então motorista é notificado/chamado. Quem já
// pode aprovar (gestor/administrador lançando) fecha direto com registro —
// empresa de uma pessoa não trava esperando a si mesma.
const CHAVE_CONFIG = 'exige_aprovacao_gestor_frete';

function exigeAprovacaoGestor(configEmpresa) {
  return Boolean(configEmpresa && typeof configEmpresa === 'object'
    && configEmpresa[CHAVE_CONFIG] === true);
}

// 'aguardando' | 'aprovada' (quem lança já aprova) | 'nao_exigida'
function decidirAprovacao({ exige = false, criadorPodeAprovar = false } = {}) {
  if (!exige) return 'nao_exigida';
  return criadorPodeAprovar ? 'aprovada' : 'aguardando';
}

async function carregarExigeAprovacao(supabase, empresaId) {
  if (!empresaId) return false;
  try {
    const { data, error } = await supabase
      .from('empresas').select('config_empresa').eq('id', empresaId).maybeSingle();
    if (error) return false;
    return exigeAprovacaoGestor(data?.config_empresa);
  } catch (_) {
    return false;
  }
}

// Migration 140 ainda não aplicada: opção ligada NÃO pode degradar em
// silêncio para fechar direto (seria furar a trava que a empresa pediu).
// Responde 503 nomeando a migration, como 129/132.
function ehSchemaAprovacaoAusente(error) {
  const texto = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`;
  return /aprovacao_status|aprovacao_solicitada_por|aprovacao_decidida|aprovacao_motivo|aguardando_aprovacao/.test(texto)
    && (error?.code === 'PGRST204' || error?.code === '42703' || error?.code === '23514'
      || /column|check constraint|schema cache/i.test(texto));
}

class AprovacaoSchemaError extends Error {
  constructor() {
    super('A aprovação do gestor está ligada nesta empresa, mas a migration 140 ainda não foi aplicada. Aplique a migration 140 para lançar fretes com aprovação.');
    this.status = 503;
    this.code = 'aprovacao_gestor_schema_missing';
  }
}

module.exports = {
  CHAVE_CONFIG,
  exigeAprovacaoGestor,
  decidirAprovacao,
  carregarExigeAprovacao,
  ehSchemaAprovacaoAusente,
  AprovacaoSchemaError,
};
