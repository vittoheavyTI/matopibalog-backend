'use strict';

// Mensagem de negação da caixa de entrada do embarcador, POR CHAVE que falta.
//
// Incidente 2026-12-23: Gestor com pedido visível na lista clicou em
// "Aceitar e criar operação" e leu "O Portal do Embarcador não está
// habilitado para esta empresa". O portal estava habilitado (pedido e
// vínculo existiam e a lista carregava); o que faltava era o entitlement
// `operation_campaign` da chave `campaign.create` — funcionalidade sem
// mapeamento comercial de planos (migration 076), negada para toda empresa
// não-super-admin. Atribuir essa negação ao portal é falso e manda o
// operador procurar o problema no lugar errado: o caminho disponível é
// lançar o pedido na Mesa de Frete.
function mensagemNegacaoInbox(chave, source) {
  const entitlementDenied = source === 'entitlement_denied';
  if (chave === 'campaign.create') {
    return entitlementDenied
      ? 'A criação de operação de escoamento não está habilitada no plano desta empresa. Lance o pedido na Mesa de Frete.'
      : 'Você não tem permissão para criar a operação desta solicitação. Lance o pedido na Mesa de Frete ou peça a um administrador.';
  }
  if (typeof chave === 'string' && chave.startsWith('shipper_portal.') && entitlementDenied) {
    return 'O Portal do Embarcador não está habilitado para esta empresa.';
  }
  return 'Permissão insuficiente para esta ação no Portal do Embarcador.';
}

module.exports = { mensagemNegacaoInbox };
