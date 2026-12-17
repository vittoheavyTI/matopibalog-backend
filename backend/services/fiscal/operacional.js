'use strict';
// Página operacional fiscal: monta payload e pendências por tipo a partir do
// frete + frete_fiscal_dados (migration 126). Não emite nada: quem emite é o
// ERP da empresa (registro oficial lá, espelho aqui) ou o emissor configurado.
const { objetoSeguro } = require('./documentos');

const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
const soDigitos = (v) => String(v || '').replace(/\D/g, '');
function documentoValido(v) {
  const d = soDigitos(v);
  if (d.length === 11) { // CPF
    if (/^(\d)\1+$/.test(d)) return false;
    const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
  }
  if (d.length === 14) { // CNPJ
    if (/^(\d)\1+$/.test(d)) return false;
    const dv = (n) => { let s = 0; let p = n - 7; for (let i = 0; i < n; i++) { s += Number(d[i]) * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
    return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
  }
  return false;
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const txt = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizarDados(entrada = {}) {
  const parte = (v) => objetoSeguro(v && typeof v === 'object' && !Array.isArray(v) ? v : {}) || {};
  const itens = Array.isArray(entrada.itens) ? entrada.itens.slice(0, 100).map((i) => objetoSeguro(i || {})) : [];
  return {
    tomador: parte(entrada.tomador), remetente: parte(entrada.remetente),
    destinatario: parte(entrada.destinatario), carga: parte(entrada.carga),
    origem: parte(entrada.origem), destino: parte(entrada.destino),
    itens, impostos: parte(entrada.impostos),
    codigo_servico: txt(entrada.codigo_servico, 40) || null,
    natureza_operacao: txt(entrada.natureza_operacao, 160) || null,
    responsavel: txt(entrada.responsavel, 160) || null,
    responsavel_usuario_id: /^[0-9a-f-]{36}$/i.test(txt(entrada.responsavel_usuario_id, 40))
      ? txt(entrada.responsavel_usuario_id, 40) : null,
  };
}

// Pendências por tipo: o que falta para o responsável fiscal poder enfileirar.
function pendenciasPorTipo(tipo, dados = {}, contexto = {}) {
  const p = [];
  const exige = (ok, codigo, mensagem) => { if (!ok) p.push({ codigo, mensagem }); };
  exige(!!contexto.empresa_cnpj && documentoValido(contexto.empresa_cnpj), 'cnpj_empresa', 'CNPJ da empresa emissora não conferido ou inválido.');
  exige(!!dados.responsavel || !!dados.responsavel_usuario_id || !!contexto.responsavel_config, 'responsavel_fiscal', 'Defina o funcionário ou setor fiscal responsável.');
  if (contexto.modo && contexto.modo !== 'manual') {
    exige(!!contexto.configurado, 'integracao', contexto.modo === 'erp_cliente'
      ? 'ERP da empresa não configurado em Integrações de API.'
      : 'Emissor fiscal não configurado em Integrações de API.');
  }
  const local = (l, rotulo) => {
    exige(UFS.includes(txt(l?.uf, 2).toUpperCase()), `${rotulo}_uf`, `UF de ${rotulo} inválida ou ausente.`);
    exige(!!txt(l?.municipio), `${rotulo}_municipio`, `Município de ${rotulo} não informado.`);
    exige(soDigitos(l?.codigo_ibge).length === 7, `${rotulo}_ibge`, `Código IBGE do município de ${rotulo} (7 dígitos) não informado.`);
  };
  if (['cte', 'mdfe', 'nfse'].includes(tipo)) {
    exige(!!txt(dados.tomador?.nome), 'tomador_nome', 'Nome/razão social do tomador não informado.');
    exige(documentoValido(dados.tomador?.documento), 'tomador_documento', 'CPF/CNPJ do tomador ausente ou inválido.');
    local(dados.origem, 'origem'); local(dados.destino, 'destino');
  }
  if (['cte', 'mdfe'].includes(tipo)) {
    exige(!!txt(dados.carga?.descricao), 'carga_descricao', 'Descrição da carga não informada.');
    exige(num(dados.carga?.peso_kg) > 0, 'carga_peso', 'Peso da carga (kg) não informado.');
    exige(num(dados.carga?.valor_mercadoria) > 0, 'carga_valor', 'Valor da mercadoria não informado.');
    const imp = dados.impostos || {};
    exige(imp.isento === true || num(imp.icms_aliquota) !== null, 'imposto_icms', 'Informe a alíquota de ICMS ou marque isenção/não incidência.');
  }
  if (tipo === 'mdfe') {
    exige(!!txt(contexto.placa), 'veiculo_placa', 'Placa do veículo do frete não informada.');
    exige(!!txt(contexto.motorista_nome), 'motorista', 'Motorista do frete não informado.');
  }
  if (tipo === 'nfe') {
    exige(!!txt(dados.destinatario?.nome) && documentoValido(dados.destinatario?.documento), 'destinatario', 'Destinatário da NF-e ausente ou com documento inválido.');
    const itens = Array.isArray(dados.itens) ? dados.itens : [];
    exige(itens.length > 0, 'itens', 'Itens da NF-e não informados.');
    exige(itens.every((i) => txt(i.descricao) && num(i.quantidade) > 0 && num(i.valor_unitario) >= 0 && soDigitos(i.ncm).length === 8),
      'itens_detalhe', 'Cada item precisa de descrição, quantidade, valor unitário e NCM (8 dígitos).');
    local(dados.destino, 'destino');
  }
  if (tipo === 'nfse') {
    exige(!!txt(dados.codigo_servico) || !!txt(contexto.codigo_servico_config), 'codigo_servico', 'Código nacional/municipal do serviço não informado.');
    const imp = dados.impostos || {};
    exige(imp.isento === true || num(imp.iss_aliquota) !== null, 'imposto_iss', 'Informe a alíquota de ISS ou marque isenção.');
  }
  return p;
}

function montarPayload(tipo, frete = {}, dados = {}, empresa = {}) {
  const valor = num(frete.valor_frete);
  return objetoSeguro({
    tipo, emitente: { nome: empresa.nome || null, documento: soDigitos(empresa.cnpj || empresa.cnpj_cpf) || null },
    tomador: dados.tomador || {}, remetente: dados.remetente || {}, destinatario: dados.destinatario || {},
    carga: dados.carga || {}, origem: dados.origem || {}, destino: dados.destino || {},
    itens: dados.itens || [], impostos: dados.impostos || {},
    codigo_servico: dados.codigo_servico || null, natureza_operacao: dados.natureza_operacao || null,
    frete: {
      id: frete.id || null, placa: frete.placa || null, status: frete.status || null,
      origem_texto: frete.origem || null, destino_texto: frete.destino || null,
      valor, data: frete.data || frete.criado_em || null,
    },
    valor_total: valor,
  });
}

function resumoEstados(documentos = []) {
  const r = { total: documentos.length, com_pendencias: 0, na_fila: 0, autorizado: 0, rejeitado: 0, contingencia: 0, erro: 0 };
  for (const d of documentos) {
    if ((d.pendencias || []).length) r.com_pendencias += 1;
    if (['na_fila', 'enviando', 'aguardando_retorno'].includes(d.status)) r.na_fila += 1;
    if (d.status === 'autorizado') r.autorizado += 1;
    if (d.status === 'rejeitado') r.rejeitado += 1;
    if (d.status === 'contingencia') r.contingencia += 1;
    if (['erro_temporario', 'erro_definitivo', 'bloqueado'].includes(d.status)) r.erro += 1;
  }
  return r;
}

module.exports = { UFS, documentoValido, normalizarDados, pendenciasPorTipo, montarPayload, resumoEstados };
