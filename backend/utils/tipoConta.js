// Tipo de conta do motorista (decisão de produto 2026-12-15).
//
// Três tipos, derivados da empresa e da existência de administrador:
//   - 'vinculado'      motorista de empresa (transportadora); entra no app
//                      por código da empresa;
//   - 'autonomo'       autônomo puro: empresa própria tipo 'autonomo' SEM
//                      administrador; só cria conta pelo app e NÃO pega
//                      vale (não há quem adiante para ele);
//   - 'autonomo_admin' autônomo com administrador: empresa própria tipo
//                      'autonomo' COM um administrador ativo atuando no
//                      painel web (ex.: a esposa cuida das finanças). Tem
//                      todas as opções do autônomo puro e, além disso,
//                      pode pegar vale (o administrador adiante/desconta).
//
// O tipo NÃO é coluna nova: é derivado (empresa.tipo + admin ativo), então
// adicionar/remover o administrador pelo painel muda o tipo na hora, sem
// migration e sem estado para dessincronizar.

function resolverTipoConta({ empresaTipo, temAdministrador } = {}) {
  if (empresaTipo !== 'autonomo') return 'vinculado';
  return temAdministrador ? 'autonomo_admin' : 'autonomo';
}

/// Vale (adiantamento) só para vinculado e autônomo com administrador.
/// Autônomo puro não pega vale — a opção nem aparece no app.
function podePegarVale(tipoConta) {
  return tipoConta === 'vinculado' || tipoConta === 'autonomo_admin';
}

/// Existe administrador ativo nesta empresa? (usuário tipo 'admin', status
/// 'ativo'). Fail-safe: erro de consulta devolve null (desconhecido) para o
/// chamador decidir — nunca derruba login//auth/me.
async function temAdministradorAtivo(supabase, empresaId) {
  if (!supabase || !empresaId) return null;
  try {
    const { count, error } = await supabase
      .from('usuarios')
      .select('id', { count: 'exact', head: true })
      .eq('empresa_id', empresaId)
      .eq('tipo', 'admin')
      .eq('status', 'ativo');
    if (error) return null;
    return (count || 0) > 0;
  } catch (_) {
    return null;
  }
}

/// Tipo de conta completo a partir do usuário (consulta o admin só quando a
/// empresa é autônoma; vinculado não paga a consulta).
async function tipoContaDoMotorista(supabase, userData) {
  if (!userData || userData.tipo !== 'motorista') return null;
  const empresaTipo = userData.empresas?.tipo ?? null;
  if (empresaTipo !== 'autonomo') return 'vinculado';
  const temAdmin = await temAdministradorAtivo(supabase, userData.empresa_id);
  // Desconhecido (erro) → autônomo puro: vale fica oculto/bloqueado até
  // confirmar o administrador (fail-closed só para o vale, resto igual).
  return resolverTipoConta({ empresaTipo, temAdministrador: temAdmin === true });
}

/// Cadastro de motorista (autônomo puro, autônomo com administrador e
/// vinculado por código) é SÓ pelo app — nunca pela plataforma web.
/// O app assina a requisição com `X-Client-Platform: app` (e/ou
/// `client_type` android/ios). Cliente web explícito é recusado; cliente
/// legado sem assinatura (APK antigo, que também é app) continua aceito
/// para não quebrar cadastro em aparelho já instalado.
function cadastroMotoristaBloqueadoNaWeb(req) {
  const plataforma = String(req?.headers?.['x-client-platform'] || '').trim().toLowerCase();
  const clientType = String(req?.body?.client_type || '').trim().toLowerCase();
  if (plataforma === 'app' || clientType === 'android' || clientType === 'ios') return false;
  return plataforma === 'web' || clientType === 'web';
}

module.exports = {
  resolverTipoConta,
  podePegarVale,
  temAdministradorAtivo,
  tipoContaDoMotorista,
  cadastroMotoristaBloqueadoNaWeb,
};
