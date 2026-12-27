'use strict';

// Reconciliação de identidades Auth órfãs (B3/B5, PR #918) — SOMENTE
// LEITURA, por desenho e sem exceção neste módulo.
//
// Contexto: compensação incompleta de cadastro (B3) e falha da fase 2 da
// ativação de convite (B5) podem deixar identidade no Supabase Auth sem
// vínculo de domínio. A decisão registrada é NÃO apagar nem reaproveitar
// automaticamente: apagar pode destruir conta que uma tentativa gêmea já
// provou controlar, e reaproveitar sem prova de posse do e-mail é tomada
// de conta. O passo viável sem gate de produto é ENXERGAR os órfãos para
// a reconciliação assistida — esta varredura. Prazo de expiração,
// agendamento (job semanal) e qualquer exclusão seguem decisão de
// Jordão; nada aqui agenda, apaga ou altera.
//
// Vínculos de domínio conhecidos de uma identidade Auth:
//   - usuarios.id                (interno/motorista/admin/super-admin)
//   - shipper_portal_users.id    (Portal do Embarcador: id = auth id)
//   - partner_portal_users.auth_user_id (Rede de Parceiros)
// Identidade sem nenhum dos três não autoriza nada em nenhum fluxo.
//
// Fail-closed: erro de leitura em QUALQUER fonte aborta a varredura
// (lança). Classificar órfão por falha de leitura de uma tabela de
// vínculo produziria falso órfão — exatamente o erro que, um dia,
// apagaria conta legítima. Relatório parcial nunca é devolvido como se
// fosse completo.
//
// Minimização: o relatório padrão NÃO carrega e-mail (só id, idade,
// confirmação e último login) — basta para cruzar com o protocolo dos
// logs B3/B5. `incluirEmail: true` é opt-in explícito do operador.

const FONTES_VINCULO = [
  { tabela: 'usuarios', coluna: 'id' },
  { tabela: 'shipper_portal_users', coluna: 'id' },
  { tabela: 'partner_portal_users', coluna: 'auth_user_id' },
];

const PAGINA = 1000;

async function listarAuthPaginado(supabase) {
  const usuarios = [];
  for (let pagina = 1; ; pagina += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page: pagina, perPage: PAGINA,
    });
    if (error) {
      throw new Error(`varredura abortada: leitura do Auth falhou (${error.message || error})`);
    }
    const lote = (data && data.users) || [];
    usuarios.push(...lote);
    if (lote.length < PAGINA) return usuarios;
  }
}

async function listarVinculosPaginado(supabase, { tabela, coluna }) {
  const ids = new Set();
  for (let offset = 0; ; offset += PAGINA) {
    const { data, error } = await supabase
      .from(tabela)
      .select(coluna)
      .order(coluna, { ascending: true })
      .range(offset, offset + PAGINA - 1);
    if (error) {
      throw new Error(
        `varredura abortada: leitura de ${tabela} falhou (${error.message || error})`);
    }
    const lote = data || [];
    for (const linha of lote) {
      if (linha && linha[coluna]) ids.add(String(linha[coluna]));
    }
    if (lote.length < PAGINA) return ids;
  }
}

// idadeMinimaDias: abaixo disso a identidade é "recente" (pode ser
// cadastro/ativação em andamento ou retry legítimo pendente) e não entra
// na lista de candidatas à reconciliação assistida. É filtro de
// relatório, NÃO regra de expiração — nenhum prazo de exclusão é
// definido aqui.
async function varrerIdentidadesOrfas(supabase, {
  idadeMinimaDias = 7,
  incluirEmail = false,
  agora = new Date(),
} = {}) {
  const minimo = Number(idadeMinimaDias);
  if (!Number.isFinite(minimo) || minimo < 0) {
    throw new Error('idadeMinimaDias inválida');
  }
  const [authUsers, ...conjuntos] = await Promise.all([
    listarAuthPaginado(supabase),
    ...FONTES_VINCULO.map((fonte) => listarVinculosPaginado(supabase, fonte)),
  ]);
  const vinculados = new Set();
  for (const conjunto of conjuntos) {
    for (const id of conjunto) vinculados.add(id);
  }

  const orfas = [];
  let comVinculo = 0;
  let recentes = 0;
  for (const user of authUsers) {
    if (!user || !user.id) continue;
    if (vinculados.has(String(user.id))) { comVinculo += 1; continue; }
    const criadoEm = user.created_at ? new Date(user.created_at) : null;
    const idadeDias = criadoEm && !Number.isNaN(criadoEm.getTime())
      ? Math.floor((agora.getTime() - criadoEm.getTime()) / 86400000)
      : null;
    if (idadeDias !== null && idadeDias < minimo) { recentes += 1; continue; }
    const item = {
      auth_user_id: String(user.id),
      criado_em: user.created_at || null,
      idade_dias: idadeDias,
      email_confirmado: Boolean(user.email_confirmed_at || user.confirmed_at),
      ultimo_login_em: user.last_sign_in_at || null,
    };
    if (incluirEmail) item.email = user.email || null;
    orfas.push(item);
  }
  orfas.sort((a, b) => String(a.criado_em || '').localeCompare(String(b.criado_em || '')));

  return {
    somente_leitura: true,
    gerado_em: agora.toISOString(),
    idade_minima_dias: minimo,
    total_auth: authUsers.length,
    com_vinculo: comVinculo,
    orfas_recentes_abaixo_da_idade_minima: recentes,
    orfas_candidatas_reconciliacao: orfas.length,
    orfas,
  };
}

module.exports = { varrerIdentidadesOrfas, FONTES_VINCULO };
