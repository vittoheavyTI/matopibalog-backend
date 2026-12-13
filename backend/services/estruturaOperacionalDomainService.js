'use strict';
// Etapa 4 — Estrutura Operacional: regras puras (sem banco) de filial/unidade
// e centro de custo. Regra de leitura do gestor: tem CNPJ próprio = empresa
// do grupo; não tem = unidade da empresa (documento opcional, mas válido).

function apenasDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

// CNPJ com dígitos verificadores (aceita formatado ou só dígitos).
function cnpjValido(valor) {
  const cnpj = apenasDigitos(valor);
  if (cnpj.length !== 14 || /^(\d)\1+$/.test(cnpj)) return false;
  const digito = (base) => {
    let soma = 0;
    let peso = base.length - 7;
    for (const ch of base) {
      soma += Number(ch) * peso;
      peso = peso === 2 ? 9 : peso - 1;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(cnpj.slice(0, 12)) === Number(cnpj[12])
    && digito(cnpj.slice(0, 13)) === Number(cnpj[13]);
}

function formatarCnpj(valor) {
  const d = apenasDigitos(valor);
  if (d.length !== 14) return String(valor || '').trim() || null;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

const texto = (v, max = 200) => {
  const t = String(v ?? '').trim();
  return t ? t.slice(0, max) : null;
};

// Campos complementares da unidade (migration 101). Retorna {ok, erros, dados}.
function validarCamposUnidade(body = {}) {
  const erros = [];
  const documentoBruto = texto(body.documento ?? body.cnpj, 32);
  let documento = null;
  if (documentoBruto) {
    if (!cnpjValido(documentoBruto)) erros.push('CNPJ da filial inválido. Confira os dígitos ou deixe em branco para unidade sem CNPJ próprio.');
    else documento = formatarCnpj(documentoBruto);
  }
  const pais = (texto(body.pais, 8) || 'BR').toUpperCase();
  if (!/^[A-Z]{2}$/.test(pais)) erros.push('País deve ser o código de 2 letras (ex.: BR).');
  const moeda = (texto(body.moeda, 8) || 'BRL').toUpperCase();
  if (!/^[A-Z]{3}$/.test(moeda)) erros.push('Moeda deve ser o código de 3 letras (ex.: BRL).');
  const cepBruto = texto(body.cep, 16);
  const cep = cepBruto ? apenasDigitos(cepBruto) : null;
  if (cepBruto && pais === 'BR' && cep.length !== 8) erros.push('CEP deve ter 8 dígitos.');
  const uf = texto(body.uf, 2)?.toUpperCase() || null;
  if (uf && !/^[A-Z]{2}$/.test(uf)) erros.push('UF deve ter 2 letras.');
  return {
    ok: erros.length === 0,
    erros,
    dados: {
      documento,
      endereco: texto(body.endereco, 300),
      cep: cep || null,
      pais,
      moeda,
      uf,
      responsavel_nome: texto(body.responsavel_nome, 160),
      responsavel_usuario_id: texto(body.responsavel_usuario_id, 64),
    },
  };
}

function validarCentroCusto(body = {}) {
  const erros = [];
  const nome = texto(body.nome, 160);
  const codigo = texto(body.codigo, 40);
  if (!nome) erros.push('Informe o nome do centro de custo.');
  if (!codigo) erros.push('Informe o código do centro de custo.');
  const status = texto(body.status, 16) || 'ativo';
  if (!['ativo', 'arquivado'].includes(status)) erros.push('Status do centro de custo inválido.');
  return {
    ok: erros.length === 0,
    erros,
    dados: {
      nome,
      codigo,
      codigo_erp: texto(body.codigo_erp, 60),
      unidade_operacional_id: texto(body.unidade_operacional_id, 64),
      status,
    },
  };
}

// Progresso do setup guiado a partir do que já existe (empresa pequena sem
// estrutura não é cobrada: passos são orientação, não bloqueio).
function progressoSetup({ unidades = [], regioes = [], centrosCusto = [], memberships = [] } = {}) {
  const ativas = unidades.filter((u) => u.status !== 'arquivado');
  const passos = [
    { chave: 'unidade', titulo: 'Matriz ou primeira unidade', feito: ativas.length > 0 },
    { chave: 'filial', titulo: 'Filiais com CNPJ, endereço e responsável', feito: ativas.some((u) => u.documento) },
    { chave: 'regiao', titulo: 'Regiões agrupando unidades', feito: regioes.some((r) => r.status !== 'arquivado') },
    { chave: 'centro_custo', titulo: 'Centros de custo', feito: centrosCusto.some((c) => c.status !== 'arquivado') },
    { chave: 'escopos', titulo: 'Pessoas e escopos de acesso', feito: memberships.some((m) => m.status === 'ativo') },
  ];
  return { passos, concluidos: passos.filter((p) => p.feito).length, total: passos.length };
}

module.exports = { apenasDigitos, cnpjValido, formatarCnpj, validarCamposUnidade, validarCentroCusto, progressoSetup };
