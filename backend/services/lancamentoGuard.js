'use strict';

// Guardas funcionais dos lançamentos (despesa/abastecimento/vale) — Frente C.
// Regras puras e testáveis, sem acesso a banco:
// 1. Tenant: admin só lança para motorista da própria empresa (super-admin
//    atravessa empresas por desenho). Sem isto, um admin podia criar
//    lançamento aprovado na empresa de outro tenant informando motorista_id
//    alheio, e o replay idempotente devolvia lançamento de outro tenant.
// 2. PATCH legado: status só 'pendente'/'finalizado' (aprovado/rejeitado/
//    cancelado vão pela máquina de estados auditável) e só admin/super-admin
//    muda status. Motorista vinculado só edita o próprio lançamento enquanto
//    'pendente' — depois de aprovado, alterar valor seria fraudar o acerto.
// 3. Números do PATCH validados como na criação (schema Zod só cobre POST):
//    valor/litros finitos e positivos (litros de vale pode ser zero).

const STATUS_LEGADO_PATCH = new Set(['pendente', 'finalizado']);

function motoristaNoTenant({ isSuperAdmin, empresaAtor, empresaMotorista }) {
  if (isSuperAdmin) return true;
  return Boolean(empresaAtor) && empresaAtor === empresaMotorista;
}

function validarPatchLancamento({ role, isSuperAdmin, statusAtual, body, camposNumericos = {} }) {
  const dados = body || {};
  const ehAdmin = isSuperAdmin || role === 'admin';

  if (dados.status !== undefined) {
    if (!STATUS_LEGADO_PATCH.has(String(dados.status))) {
      return { ok: false, status: 400, message: 'Status inválido para edição direta. Use aprovar, rejeitar ou cancelar.' };
    }
    if (!ehAdmin) {
      return { ok: false, status: 403, message: 'Somente a administração pode alterar o status do lançamento.' };
    }
  }

  const camposEditaveis = Object.keys(dados).filter((c) => c !== 'status');
  if (!ehAdmin && camposEditaveis.length > 0 && statusAtual !== 'pendente') {
    return { ok: false, status: 409, message: 'Lançamento já resolvido não pode ser editado. Fale com a administração.' };
  }

  for (const [campo, regra] of Object.entries(camposNumericos)) {
    if (dados[campo] === undefined) continue;
    const numero = Number(dados[campo]);
    if (!Number.isFinite(numero) || (regra === 'positivo' ? numero <= 0 : numero < 0)) {
      return { ok: false, status: 400, message: `Informe um valor válido para ${campo}.` };
    }
  }

  for (const campo of ['descricao', 'posto', 'observacao', 'tipo', 'obs_resolucao']) {
    if (dados[campo] !== undefined && dados[campo] !== null
      && (typeof dados[campo] !== 'string' || dados[campo].length > 300)) {
      return { ok: false, status: 400, message: `Campo ${campo} inválido.` };
    }
  }

  return { ok: true };
}

module.exports = { motoristaNoTenant, validarPatchLancamento, STATUS_LEGADO_PATCH };
