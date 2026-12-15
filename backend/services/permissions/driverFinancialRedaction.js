// driverFinancialRedaction.js — Redação de campos financeiros do frete para o
// motorista. É SEGURANÇA DE DADOS: os campos são OMITIDOS da resposta do
// backend (não basta esconder no app). Vale para leitura E escrita
// (create/update/finalizar devolvem o frete já redigido).
//
// Regra por TIPO DE REMUNERAÇÃO (decisão Jordão, frente app 2026-12-15) —
// teto que nenhuma visibility policy da empresa ultrapassa:
//   autonomo             → tudo (é o dono; sem comissão derivada).
//   vinculado_comissao   → SÓ a comissão (valor + percentual); nenhum bruto.
//   vinculado_salario    → nenhum valor: sem bruto, sem comissão, sem acerto.
// Sem tipo informado (chamadores legados/testes antigos), mantém a visibility
// policy histórica (commission_only|commission_plus_base|full_freight_financial),
// com paga_comissao === false já zerando a comissão.
//
// Campos financeiros do frete: valor_frete (bruto), valor_tonelada_km,
// valor_km, valor_tonelada, toneladas. Comissão = valor_frete *
// (percentual_comissao/100) — derivada.

'use strict';

const { DRIVER_FINANCIAL_VISIBILITY } = require('./permissionRegistry');
const { TIPOS_REMUNERACAO } = require('../../utils/comissao');

const GROSS_FIELDS = ['valor_frete', 'valor_tonelada_km', 'valor_km', 'valor_tonelada', 'toneladas'];
const COMMISSION_FIELDS = ['comissao_valor', 'comissao_percentual', 'comissao_calculada'];

/**
 * @param {object} frete            objeto do frete (será clonado, não mutado)
 * @param {string} mode             commission_only|commission_plus_base|full_freight_financial
 * @param {number|null} percentualComissao  % de comissão do motorista (motoristas.percentual_comissao)
 * @param {boolean} [pagaComissao]  motoristas.paga_comissao (false = salário fechado)
 * @param {string} [tipoRemuneracao] autonomo|vinculado_comissao|vinculado_salario
 * @returns {object} frete redigido para o motorista (com tipo_remuneracao quando conhecido)
 */
function redactFreteForDriver(frete, mode, percentualComissao = null, pagaComissao, tipoRemuneracao) {
  if (!frete || typeof frete !== 'object') return frete;
  const out = { ...frete };

  const valorFrete = toNumber(frete.valor_frete);
  // Empresa não paga comissão → percentual efetivo 0 (percentual preservado no cadastro).
  const pct = pagaComissao === false ? 0 : toNumber(percentualComissao);
  const comissao = (valorFrete != null && pct != null) ? round2(valorFrete * (pct / 100)) : null;

  if (tipoRemuneracao) out.tipo_remuneracao = tipoRemuneracao;

  if (tipoRemuneracao === TIPOS_REMUNERACAO.VINCULADO_SALARIO) {
    // Salário fechado: nenhum valor — nem bruto, nem comissão, nem acerto.
    for (const f of [...GROSS_FIELDS, ...COMMISSION_FIELDS]) delete out[f];
    return out;
  }

  if (tipoRemuneracao === TIPOS_REMUNERACAO.VINCULADO_COMISSAO) {
    // Salário + comissão: só a comissão, qualquer que seja a visibility policy.
    for (const f of GROSS_FIELDS) delete out[f];
    delete out.comissao_calculada;
    out.comissao_percentual = pct;
    out.comissao_valor = comissao;
    return out;
  }

  if (tipoRemuneracao === TIPOS_REMUNERACAO.AUTONOMO) {
    // Autônomo vê tudo; comissão não se aplica (não fabrica acerto).
    delete out.comissao_calculada;
    out.comissao_percentual = null;
    out.comissao_valor = null;
    return out;
  }

  // Legado sem tipo: visibility policy histórica.
  out.comissao_percentual = pct;
  out.comissao_valor = comissao;

  if (mode === DRIVER_FINANCIAL_VISIBILITY.FULL_FREIGHT_FINANCIAL) {
    return out; // sem redação
  }

  if (mode === DRIVER_FINANCIAL_VISIBILITY.COMMISSION_PLUS_BASE) {
    // mantém valor_frete (base do cálculo); remove os demais brutos de precificação
    for (const f of GROSS_FIELDS) {
      if (f !== 'valor_frete') delete out[f];
    }
    return out;
  }

  // COMMISSION_ONLY (default): remove todos os brutos.
  for (const f of GROSS_FIELDS) delete out[f];
  return out;
}

/** Redige uma lista de fretes (mesmo modo/percentual/tipo). */
function redactFretesForDriver(fretes, mode, percentualComissao = null, pagaComissao, tipoRemuneracao) {
  if (!Array.isArray(fretes)) return fretes;
  return fretes.map((f) => redactFreteForDriver(f, mode, percentualComissao, pagaComissao, tipoRemuneracao));
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

module.exports = { redactFreteForDriver, redactFretesForDriver, GROSS_FIELDS, COMMISSION_FIELDS };
