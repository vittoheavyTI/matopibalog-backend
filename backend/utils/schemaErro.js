'use strict';
// Erro honesto de schema (auditoria financeira/fiscal 2026-12-17, tarefas A/B).
//
// Antes, qualquer erro cuja mensagem citasse a tabela/RPC virava
// "migration pendente" — inclusive coluna inexistente (42703) e assinatura
// de RPC divergente (PGRST202), que significam o contrário: a migration foi
// aplicada em outro formato e reaplicá-la não corrige. Aqui a classificação
// é só pelo código do banco/PostgREST, nunca por regex na mensagem:
//
// - tabela ausente (42P01/PGRST205)          -> migration_<n>_pendente
// - coluna ausente (42703/PGRST204)          -> schema_<dominio>_divergente
// - função/assinatura ausente (42883/PGRST202) -> schema_<dominio>_divergente
// - sem permissão (42501)                    -> schema_<dominio>_sem_permissao
// - qualquer outro erro                      -> null (não mascara; segue 500)
//
// O código do banco vai só para o log do servidor, nunca para o cliente.
const DOMINIOS = {
  integracoes: {
    migration: '123',
    rotulo: 'Integrações por empresa',
    codigoDivergente: 'schema_integracoes_divergente',
    codigoSemPermissao: 'schema_integracoes_sem_permissao',
    reconciliacao: 'a reconciliação da migration 128 (proposta), não reaplicar a 123',
  },
  fiscal_documentos: {
    migration: '124',
    rotulo: 'Documentos fiscais',
    codigoDivergente: 'schema_fiscal_documentos_divergente',
    codigoSemPermissao: 'schema_fiscal_documentos_sem_permissao',
    reconciliacao: 'conferir o schema aplicado contra a migration 124',
  },
  fiscal_operacional: {
    migration: '126',
    rotulo: 'Página fiscal operacional',
    codigoDivergente: 'schema_fiscal_operacional_divergente',
    codigoSemPermissao: 'schema_fiscal_operacional_sem_permissao',
    reconciliacao: 'a reconciliação da migration 128 (proposta), não reaplicar a 126',
  },
};

function classificarErroSchema(err, dominioPadrao) {
  if (!err) return null;
  const dominio = DOMINIOS[err.dominioSchema] ? err.dominioSchema : dominioPadrao;
  const def = DOMINIOS[dominio];
  if (!def) return null;
  const code = String(err.code || '');
  if (code === '42P01' || code === 'PGRST205') {
    return {
      dominio, tipo: 'tabela_ausente', status: 503,
      codigo: `migration_${def.migration}_pendente`,
      message: `${def.rotulo}: a tabela da migration ${def.migration} não existe neste banco.`,
    };
  }
  if (code === '42703' || code === 'PGRST204') {
    return {
      dominio, tipo: 'coluna_ausente', status: 503, codigo: def.codigoDivergente,
      message: `${def.rotulo}: o banco diverge do contrato esperado (coluna ausente). ` +
        `A migration ${def.migration} pode já ter sido aplicada em outro formato; é necessária ${def.reconciliacao}.`,
    };
  }
  if (code === '42883' || code === 'PGRST202') {
    return {
      dominio, tipo: 'funcao_ausente_ou_assinatura_divergente', status: 503, codigo: def.codigoDivergente,
      message: `${def.rotulo}: a função esperada não existe com a assinatura do contrato. ` +
        `A migration ${def.migration} pode já ter sido aplicada em outro formato; é necessária ${def.reconciliacao}.`,
    };
  }
  if (code === '42501') {
    return {
      dominio, tipo: 'sem_permissao', status: 503, codigo: def.codigoSemPermissao,
      message: `${def.rotulo}: o backend não tem permissão nas tabelas/funções deste domínio. Conferir grants de service_role e RLS.`,
    };
  }
  return null;
}

// Marca de qual domínio veio o erro (ex.: leitura de configFiscal dentro de
// uma rota de documentos) para a resposta não culpar a migration errada.
function comDominioSchema(err, dominio) {
  if (err && DOMINIOS[dominio] && !err.dominioSchema) err.dominioSchema = dominio;
  return err;
}

function responderErroSchema(res, err, dominioPadrao, contexto) {
  const classe = classificarErroSchema(err, dominioPadrao);
  if (!classe) return false;
  console.error(
    `[schema:${classe.dominio}] ${contexto || 'erro de schema'} tipo=${classe.tipo} ` +
    `codigo_banco=${err.code || 'sem_codigo'} mensagem=${String(err.message || '').slice(0, 300)}`);
  res.status(classe.status).json({ message: classe.message, codigo: classe.codigo });
  return true;
}

module.exports = { DOMINIOS, classificarErroSchema, comDominioSchema, responderErroSchema };
