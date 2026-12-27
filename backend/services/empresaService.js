const supabase = require('../config/supabase');
const { gerarCodigoConvite } = require('../utils/codigoConvite');
const { conflitoUnico } = require('../utils/pgError');
const { documentoValido, apenasDigitos } = require('../utils/documento');
const {
  compensarIdentidade, camposCompensacaoIncompleta, mensagemComCompensacao,
} = require('./compensacaoCadastro');


// Aliases curtos vindos do formulário público → nome real do plano no catálogo
// atual. Os nomes antigos ('Plano Básico' etc.) não existem mais em produção:
// o alias resolvia para null e a empresa nascia sem plano_id (NOT NULL → 500).
const PLANOS_ALIAS = {
  basico: 'Empresa Start',
  profissional: 'Empresa Essencial',
  empresarial: 'Empresa Scale',
};

const CAMPOS_PLANO = 'id, dias_trial, ativo, categoria, requer_negociacao, preco_mensal';

// Categorias de plano compatíveis com o tipo da conta. 'ambos' serve aos dois.
function categoriasDoTipo(tipo) {
  return tipo === 'autonomo' ? ['autonomo', 'ambos'] : ['empresa', 'ambos'];
}

function planoCompativel(plano, tipo, { selfService = false } = {}) {
  if (!plano || plano.ativo === false) return false;
  if (plano.categoria && !categoriasDoTipo(tipo).includes(plano.categoria)) return false;
  // Cadastro público nunca cai em plano sob negociação (Enterprise): ele é
  // vitrine, não self-service. Painel admin pode atribuí-lo manualmente.
  if (selfService && plano.requer_negociacao === true) return false;
  return true;
}

/**
 * Cria uma empresa com trial automático.
 * Centraliza a lógica usada pelo cadastro público e pelo painel admin.
 *
 * @param {Object} opts
 * @param {string} opts.nome - Nome da empresa (obrigatório)
 * @param {string} [opts.cnpj]
 * @param {string} [opts.email_contato]
 * @param {string} [opts.telefone]
 * @param {string} [opts.plano_id] - UUID do plano (precedência sobre planoAlias)
 * @param {string} [opts.planoAlias] - "basico" / "profissional" / "empresarial" ou nome do plano
 * @param {string} [opts.tipo] - 'transportadora' (default) ou 'autonomo'
 * @returns {Promise<{ empresa: Object|null, error: string|null }>}
 */
async function criarEmpresaCompleta(opts) {
  const {
    nome,
    cnpj = '',
    email_contato = '',
    telefone = '',
    plano_id,
    planoAlias,
    tipo = 'transportadora',
    // Fluxo comercial v2 (macrofrente fechamento comercial): quando true, a conta
    // NÃO inicia o trial na criação. O trial só começa quando o contrato estiver
    // plenamente assinado (assinaturaEletronicaInternaService). Contas legadas
    // (default false) mantêm o comportamento atual: trial inicia aqui.
    commercialFlowV2 = false,
    // Cadastro público (register-empresa): plano sob negociação não é
    // self-service e o default é o plano de empresa mais barato ativo.
    planoSelfService = false,
  } = opts;

  if (!nome || !nome.trim()) {
    return { empresa: null, error: 'Nome da empresa é obrigatório.' };
  }

  // Documento informado precisa passar no dígito verificador (CPF/CNPJ):
  // documento inválido não cria conta para quebrar depois no billing.
  // Ausência continua permitida aqui (super-admin pode completar depois);
  // os fluxos públicos exigem o documento antes de chegar neste ponto.
  if (cnpj && apenasDigitos(cnpj) && !documentoValido(cnpj)) {
    return { empresa: null, error: 'Documento (CPF/CNPJ) inválido. Confira os dígitos e tente novamente.', status: 400 };
  }

  // 1. Resolver plano. empresas.plano_id é NOT NULL em produção: nascer sem
  // plano é 500, não uma opção. Plano informado é VALIDADO (existe, ativo,
  // categoria compatível com o tipo e, no cadastro público, self-service);
  // sem plano informado, o default é o plano ativo mais barato da categoria
  // do tipo — nunca um nome fixo que o catálogo pode renomear.
  let plano = null;
  if (plano_id) {
    const { data, error } = await supabase
      .from('planos')
      .select(CAMPOS_PLANO)
      .eq('id', plano_id)
      .maybeSingle();
    if (error) {
      console.error('[empresaService] Erro ao buscar plano por id:', error);
      return { empresa: null, error: 'Plano informado inválido.', status: 400 };
    }
    if (!planoCompativel(data, tipo, { selfService: planoSelfService })) {
      return { empresa: null, error: 'Plano selecionado inválido ou indisponível.', status: 400 };
    }
    plano = data;
  }
  if (!plano && planoAlias) {
    const nomePlano = PLANOS_ALIAS[planoAlias] || planoAlias;
    const { data, error } = await supabase
      .from('planos')
      .select(CAMPOS_PLANO)
      .eq('nome', nomePlano)
      .maybeSingle();
    if (error) {
      console.error('[empresaService] Erro ao buscar plano por nome:', error);
    }
    if (planoCompativel(data, tipo, { selfService: planoSelfService })) plano = data;
  }
  if (!plano) {
    const { data, error } = await supabase
      .from('planos')
      .select(CAMPOS_PLANO)
      .eq('ativo', true)
      .in('categoria', categoriasDoTipo(tipo))
      .order('preco_mensal', { ascending: true })
      .limit(10);
    if (error) {
      console.error('[empresaService] Erro ao buscar plano padrão:', error);
      return { empresa: null, error: 'Erro ao validar plano. Tente novamente.', status: 500 };
    }
    plano = (data || []).find((p) => planoCompativel(p, tipo, { selfService: planoSelfService })) || null;
    if (!plano) {
      return {
        empresa: null,
        error: 'Nenhum plano disponível para este tipo de conta no momento. Contate o suporte.',
        status: 400,
      };
    }
  }

  // 2. Gerar código de convite único
  let codigoUnico = null;
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const candidato = gerarCodigoConvite();
    const { data: existente } = await supabase
      .from('empresas')
      .select('id')
      .eq('codigo_convite', candidato)
      .maybeSingle();
    if (!existente) {
      codigoUnico = candidato;
      break;
    }
  }
  if (!codigoUnico) {
    console.error('[empresaService] Não foi possível gerar codigo_convite único após 5 tentativas');
    return { empresa: null, error: 'Falha ao gerar código de convite.' };
  }

  // 3. Calcular trial (só para o fluxo LEGADO — v2 não inicia trial na criação).
  const diasTrial = plano?.dias_trial || 7;
  const agora = new Date();
  const trialEnd = new Date(agora.getTime() + diasTrial * 24 * 60 * 60 * 1000);

  // No v2 o trial NÃO começa aqui: nasce sem datas de trial e marcado como v2.
  // O trial só é iniciado quando o contrato ficar plenamente assinado.
  const camposTrial = commercialFlowV2
    ? { status: 'trial', trial_started_at: null, trial_ends_at: null, commercial_flow_version: 'v2' }
    : { status: 'trial', trial_started_at: agora.toISOString(), trial_ends_at: trialEnd.toISOString() };

  // 4. Inserir empresa
  const { data: empresa, error: insertError } = await supabase
    .from('empresas')
    .insert({
      nome: nome.trim(),
      cnpj: cnpj && cnpj.trim() ? cnpj.trim() : null,
      email_contato: email_contato && email_contato.trim() ? email_contato.trim() : null,
      telefone_contato: telefone && telefone.trim() ? telefone.trim() : null,
      plano_id: plano.id,
      codigo_convite: codigoUnico,
      tipo,
      ...camposTrial,
    })
    .select()
    .single();

  if (insertError) {
    console.error('[empresaService] Erro ao inserir empresa:', insertError);
    // Conflito de unicidade (ex.: CNPJ/CPF já cadastrado) → mensagem amigável e
    // status 409, sem vazar constraint/SQL. Demais erros → genérico 500.
    const conflito = conflitoUnico(insertError);
    if (conflito) return { empresa: null, error: conflito.message, status: conflito.status };
    return { empresa: null, error: 'Erro ao criar empresa.', status: 500 };
  }

  // P2.9 — provisionamento ESTRITO dos templates baseline da empresa NOVA (ponto único
  // de criação: register autônomo, registerEmpresa e painel-admin passam por aqui).
  // ATÔMICO/idempotente via RPC. Uma empresa NÃO é considerada totalmente provisionada
  // sem seus templates: se o provisionamento FALHA, COMPENSAMOS (removemos a empresa
  // recém-criada — ainda sem usuários/motoristas neste ponto) e retornamos ERRO. Sem
  // sucesso silencioso. Roda ANTES de marcar plano.ja_utilizado para a compensação ser
  // apenas o DELETE da empresa. O resolver mantém safety net p/ tenants LEGADOS, mas ele
  // não transforma falha de provisioning de empresa NOVA em sucesso administrativo.
  try {
    const { ensurePermissionTemplatesForEmpresa } = require('./permissions/permissionProvisioning');
    const prov = await ensurePermissionTemplatesForEmpresa(supabase, empresa.id);
    if (!prov?.ok) throw new Error(prov?.message || prov?.reason || 'provisionamento_falhou');
  } catch (e) {
    console.error('[empresaService] Provisionamento de templates FALHOU — compensando (delete empresa):', e.message || e);
    // Verifica { error } E exceção: delete que retorna { error } sem
    // lançar não é compensação feita.
    const comp = await compensarIdentidade(supabase, {
      contexto: 'empresaService-provisionamento', apagarAuth: false, empresaId: empresa.id,
      // A empresa nasceu NESTA requisição (insert acima): prova que
      // autoriza apagar também templates/overrides provisionados (M2).
      empresaCriadaNestaRequisicao: true,
    });
    return {
      empresa: null,
      error: mensagemComCompensacao(
        'Não foi possível concluir o provisionamento de permissões da empresa. Tente novamente.', comp),
      status: 500,
      // Contrato INTERNO do service (M3): flag + ids de recuperação
      // para o chamador logar/propagar. Chamador público NUNCA repassa
      // `recuperacao` ao cliente não autenticado — só a flag; chamador
      // autenticado (painel-admin) pode incluir os ids na resposta.
      ...camposCompensacaoIncompleta(comp, { incluirIds: true }),
    };
  }

  // Marca durável de "plano já utilizado" (base do critério de exclusão de plano
  // — frente #6). Ponto único de atribuição de empresas.plano_id. Não-fatal:
  // falha aqui não desfaz o cadastro (a rede de segurança do DELETE recontagem
  // por empresas cobre eventual dessincronia).
  if (plano?.id) {
    try {
      const { error: planoErr } = await supabase.from('planos').update({ ja_utilizado: true }).eq('id', plano.id);
      if (planoErr) throw planoErr;
    } catch (e) {
      console.error('[empresaService] Falha ao marcar plano.ja_utilizado (não-fatal):', e.message || e);
    }
  }

  console.log(`[empresaService] Empresa criada: ${empresa.id}`);
  return { empresa, error: null };
}

module.exports = { criarEmpresaCompleta, gerarCodigoConvite };
