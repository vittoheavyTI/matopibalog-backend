const supabase = require('../config/supabase');
const { ensureEffective } = require('./../middlewares/requirePermission');
const {
  resolverEscopoOperacional,
  canAccessUnit,
} = require('../services/operationalScopeService');

// Acesso contextual ao frete (ePOD, ocorrências, localização, documentos e
// odômetro). Auditoria Frente B (2026-12-13): a regra anterior era
// `role === 'admin'` = todo usuário interno (a classe da conta, não o perfil),
// sem permissão efetiva e sem escopo de unidade. Um perfil sem
// freight.view/manage (ex.: Financeiro em escrita, perfil customizado sem
// fretes) ou um Gerente de Filial fora da sua unidade alcançava qualquer
// frete do tenant por estas sub-rotas, embora GET /fretes/:id já exigisse
// permissão + escopo. A autoridade passa a ser a mesma do restante do
// sistema:
//   • super-admin: plataforma;
//   • motorista dono do frete: ação contextual do próprio frete (app);
//   • usuário interno: mesma empresa + permissão EFETIVA da ação
//     (leitura freight.view, escrita freight.manage, ou a chave explícita
//     do recurso, ex.: documents.view/manage) + escopo operacional
//     (canAccessUnit; modo legacy = empresa inteira, como no restante).
const ehMotoristaDono = (req, frete) => Boolean(
  frete && req.user && frete.motorista_id && frete.motorista_id === req.user.uid
    && (req.user.role === 'motorista' || req.user.tipo === 'motorista'),
);

const ehInterno = (req) => {
  const papel = (req.user && (req.user.role || req.user.tipo)) || null;
  return Boolean(papel && papel !== 'motorista');
};

// Compatibilidade síncrona (tenant/ownership), sem permissão/escopo — NÃO é
// autoridade suficiente sozinha; quem autoriza é buscarFreteComAcesso.
const acessoPermitidoAoFrete = (req, frete) => {
  if (req.user.is_super_admin === true) return true;
  if (ehMotoristaDono(req, frete)) return true;
  if (ehInterno(req)) return frete.empresa_id === req.empresa_id;
  return frete.motorista_id === req.user.uid;
};

// Ações administrativas do frete — validar ePOD, resolver ocorrência — são da EMPRESA:
// o motorista registra e anexa, a empresa valida. A autoridade é a permissão efetiva
// `freight.manage`, não a classe de conta (RBV9-INV-110).
async function podeGerenciarFrete(req) {
  if (req.user && req.user.is_super_admin === true) return true;
  const efetivo = await ensureEffective(req);
  return !!(efetivo && efetivo.permissions && efetivo.permissions['freight.manage'] === true);
}

// Nega com a mensagem canônica de permissão. Devolve true quando JÁ respondeu.
async function negarSeNaoGerenciaFrete(req, res) {
  if (await podeGerenciarFrete(req)) return false;
  res.status(403).json({
    message: 'Permissão insuficiente para esta ação.',
    permission: 'freight.manage',
  });
  return true;
}

/**
 * Autoriza o acesso a um frete já carregado. Responde 403 e devolve false
 * quando barrado. `opcoes.permissao` fixa a chave exigida do usuário
 * interno; sem ela, `opcoes.escrita` escolhe freight.manage (escrita) ou
 * freight.view (leitura).
 */
async function autorizarAcessoAoFrete(req, res, frete, opcoes = {}) {
  if (req.user && req.user.is_super_admin === true) return true;
  if (ehMotoristaDono(req, frete)) return true;

  if (!ehInterno(req) || frete.empresa_id !== req.empresa_id) {
    res.status(403).json({ message: 'Acesso negado.' });
    return false;
  }

  const permissao = opcoes.permissao || (opcoes.escrita ? 'freight.manage' : 'freight.view');
  const efetivo = await ensureEffective(req);
  if (!(efetivo && efetivo.permissions && efetivo.permissions[permissao] === true)) {
    res.status(403).json({
      message: 'Permissão insuficiente para esta ação.',
      permission: permissao,
    });
    return false;
  }

  const escopo = await resolverEscopoOperacional(req, { empresaId: frete.empresa_id });
  req.operationalScope = escopo;
  if (!escopo || escopo.mode === 'NO_ACCESS' || !canAccessUnit(escopo, frete.unidade_operacional_id || null)) {
    res.status(403).json({ message: 'Acesso negado.' });
    return false;
  }
  return true;
}

// Busca o frete e valida acesso (tenant + permissão efetiva + escopo).
// Responde 404/403 e retorna null quando barrado.
async function buscarFreteComAcesso(req, res, opcoes = {}) {
  const { data: frete, error } = await supabase
    .from('fretes')
    .select('id, motorista_id, empresa_id, unidade_operacional_id, status, foto_odometro_inicial_path, foto_odometro_final_path')
    .eq('id', req.params.id)
    .single();
  if (error || !frete) {
    res.status(404).json({ message: 'Frete não encontrado.' });
    return null;
  }
  if (!(await autorizarAcessoAoFrete(req, res, frete, opcoes))) return null;
  return frete;
}

module.exports = {
  acessoPermitidoAoFrete,
  autorizarAcessoAoFrete,
  podeGerenciarFrete,
  negarSeNaoGerenciaFrete,
  buscarFreteComAcesso,
};
