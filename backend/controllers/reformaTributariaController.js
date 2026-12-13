'use strict';

// Reforma Tributária (preparo jan/2027): perfil fiscal, parâmetros por
// vigência, simulador de impacto no frete e destaque CBS/IBS preparado.
// Auditoria §12 via empresa_configuracao_fiscal_events + middleware global;
// notificação §14 aos administradores quando perfil/parâmetros mudam.
// Nenhuma emissão fiscal acontece aqui (gate fiscal/homologação fechado).

const supabase = require('../config/supabase');
const fiscal = require('../services/fiscal/reformaTributariaService');
const notificacaoService = require('../services/notificacaoService');

function responderErro(res, error) {
  if (error instanceof fiscal.ReformaTributariaError) {
    return res.status(error.status).json({ message: error.message, code: error.code });
  }
  console.error('[reformaTributariaController] erro:', error?.message || error);
  return res.status(500).json({ message: 'Erro ao processar a configuração fiscal.' });
}

const actorId = (req) => req.user?.uid || req.user?.id || null;

async function configuracaoDaEmpresa(req) {
  if (!req.empresa_id) {
    return {
      available: false,
      perfil: { ...fiscal.PERFIL_PADRAO },
      parametros: { ...fiscal.PARAMETROS_PADRAO },
      updatedAt: null,
      updatedBy: null,
    };
  }
  return fiscal.obterConfiguracao(supabase, { empresaId: req.empresa_id });
}

const obter = async (req, res) => {
  try {
    const config = await configuracaoDaEmpresa(req);
    return res.json({
      ...config,
      fases: fiscal.FASES,
      regimes: fiscal.REGIMES,
      calendario: fiscal.calendarioComStatus(),
      gateFiscal: {
        emissaoProducao: 'bloqueada',
        motivo: 'Emissão de CT-e/NF-e/MDF-e com destaque CBS/IBS só após homologação do leiaute e validação do contador.',
      },
    });
  } catch (error) {
    return responderErro(res, error);
  }
};

const salvar = async (req, res) => {
  try {
    if (!req.empresa_id) {
      return res.status(422).json({ message: 'Empresa não identificada para salvar a configuração fiscal.' });
    }
    const salvo = await fiscal.salvarConfiguracao(supabase, {
      empresaId: req.empresa_id,
      actorId: actorId(req),
      perfil: req.body?.perfil,
      parametros: req.body?.parametros,
    });
    // §14: administradores precisam saber que a base fiscal mudou (exceto o ator).
    notificacaoService.criarParaEmpresa(req.empresa_id, {
      tipo: 'reforma_tributaria_configuracao',
      titulo: 'Configuração fiscal da reforma tributária atualizada',
      mensagem: 'O perfil fiscal e/ou os parâmetros tributários da empresa foram alterados. Confira a página Tributação no Financeiro.',
      entidade_tipo: 'empresa_configuracao_fiscal',
      entidade_id: req.empresa_id,
      dedupe_key: `reforma_tributaria_configuracao:${req.empresa_id}:${Date.now()}`,
      metadata: { link: '/financeiro/reforma-tributaria', modulo: 'financeiro', auditoria: 'empresa_configuracao_fiscal_events' },
    }, { permissao: 'finance.tax.view', excluir_usuario_id: actorId(req) }).catch(() => {});
    const { anterior, ...resposta } = salvo;
    return res.json(resposta);
  } catch (error) {
    return responderErro(res, error);
  }
};

// Simulador e destaque usam a configuração salva, com sobrescrita opcional
// enviada pela tela (cenário "e se?") sem gravar nada.
async function perfilEParametros(req) {
  const config = await configuracaoDaEmpresa(req);
  const perfil = req.body?.perfil
    ? fiscal.normalizarPerfil({ ...config.perfil, ...req.body.perfil })
    : config.perfil;
  const parametros = req.body?.parametros
    ? fiscal.normalizarParametros({ ...config.parametros, ...req.body.parametros })
    : config.parametros;
  return { perfil, parametros };
}

const simular = async (req, res) => {
  try {
    const { perfil, parametros } = await perfilEParametros(req);
    return res.json(fiscal.simularImpactoFrete(req.body || {}, perfil, parametros));
  } catch (error) {
    return responderErro(res, error);
  }
};

const destaqueDocumento = async (req, res) => {
  try {
    const { perfil, parametros } = await perfilEParametros(req);
    return res.json(fiscal.montarDestaqueDocumento(req.body || {}, perfil, parametros));
  } catch (error) {
    return responderErro(res, error);
  }
};

module.exports = { obter, salvar, simular, destaqueDocumento };
