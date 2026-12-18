'use strict';
const cryptoHelper = require('../../utils/integrationsCrypto');

const campo = (chave, label, tipo = 'text', options, obrigatorio = false) => ({ chave, label, tipo, ...(options ? { options } : {}), obrigatorio });
const ambiente = campo('ambiente', 'Ambiente', 'select', [
  { value: 'homologacao', label: 'Homologação / testes' },
  { value: 'producao', label: 'Produção' },
], true);
const provedor = campo('provedor', 'Provedor ou modo', 'text', null, true);
const baseUrl = campo('base_url', 'URL base da API (HTTPS)');
const apiKey = campo('api_key', 'Chave de API', 'password');
const token = campo('token', 'Token de acesso', 'password');
const webhook = campo('webhook_secret', 'Segredo do webhook', 'password');
const responsavel = campo('responsavel', 'Funcionário ou setor responsável');

const CATALOGO_EMPRESA = [
  {
    servico: 'fiscal_transporte', nome: 'Fiscal de transporte — NF-e, CT-e e MDF-e', categoria: 'fiscal', escopo: 'empresa',
    descricao: 'Documentos do transporte emitidos na conta/CNPJ da empresa, pelo ERP dela, por emissor contratado ou integração direta autorizada. Fundação sem emissão real.',
    campos: [
      campo('modo', 'Modo de emissão', 'select', [
        { value: 'erp_cliente', label: 'ERP da empresa' },
        { value: 'emissor_contratado', label: 'Emissor/API contratado' },
        { value: 'direto_orgaos', label: 'Integração direta com órgãos (a implantar)' },
        { value: 'manual', label: 'Manual / contingência' },
      ], true), provedor, ambiente, baseUrl, apiKey, token, webhook,
      campo('certificado_tipo', 'Certificado digital', 'select', [
        { value: 'a1', label: 'A1' }, { value: 'a3', label: 'A3' },
        { value: 'procuracao', label: 'Procuração eletrônica' }, { value: 'nao_definido', label: 'Não definido' },
      ]),
      campo('certificado_validade', 'Validade do certificado (AAAA-MM-DD)'),
      campo('documentos', 'Documentos habilitados (ex.: NF-e, CT-e, MDF-e)'),
      campo('adaptador', 'Adaptador', 'select', [
        { value: 'rest_generico', label: 'REST genérico do ERP/emissor' },
        { value: 'simulador_matopiba', label: 'Simulador Matopiba (homologação)' },
        { value: 'manual', label: 'Manual' },
      ]),
      campo('tipo_autenticacao', 'Autenticação da API', 'select', [
        { value: 'bearer', label: 'Bearer token' }, { value: 'api_key', label: 'Chave de API' },
        { value: 'basic', label: 'Basic' }, { value: 'oauth2', label: 'OAuth 2.0 (a implantar)' },
        { value: 'mtls', label: 'mTLS/certificado (a implantar)' },
      ]),
      campo('caminho_emissao', 'Caminho de emissão (ex.: /documentos-fiscais)'),
      campo('caminho_cancelamento', 'Caminho de cancelamento'),
      campo('caminho_consulta', 'Caminho de consulta/reconciliação'),
      campo('emissao_real_liberada', 'Emissão real liberada após homologação', 'select', [
        { value: 'nao', label: 'Não' }, { value: 'sim', label: 'Sim' },
      ]),
      responsavel,
    ], teste: 'configuracao',
  },
  {
    servico: 'nfse_nacional', nome: 'NFS-e Nacional — serviços', categoria: 'fiscal', escopo: 'empresa',
    descricao: 'Nota fiscal de serviços pelo Sistema Nacional NFS-e. Não substitui NF-e, CT-e ou MDF-e do transporte.',
    campos: [provedor, ambiente, baseUrl, token, webhook, campo('adaptador', 'Adaptador', 'select', [{ value: 'rest_generico', label: 'REST genérico' }, { value: 'simulador_matopiba', label: 'Simulador Matopiba (homologação)' }, { value: 'manual', label: 'Manual' }]), campo('caminho_emissao', 'Caminho de emissão'), campo('emissao_real_liberada', 'Emissão real liberada após homologação', 'select', [{ value: 'nao', label: 'Não' }, { value: 'sim', label: 'Sim' }]), campo('codigo_servico', 'Código nacional do serviço'), campo('inscricao_municipal', 'Inscrição municipal'), campo('certificado_validade', 'Validade do certificado A1 (AAAA-MM-DD)'), responsavel],
    teste: 'configuracao',
  },
  {
    servico: 'erp_empresa', nome: 'ERP da empresa', categoria: 'erp', escopo: 'empresa',
    descricao: 'ERP que já emite documentos, financeiro, estoque ou cadastros da empresa.',
    campos: [provedor, ambiente, baseUrl, apiKey, token, webhook, campo('tipo_autenticacao', 'Autenticação da API', 'select', [{ value: 'bearer', label: 'Bearer token' }, { value: 'api_key', label: 'Chave de API' }, { value: 'basic', label: 'Basic' }, { value: 'oauth2', label: 'OAuth 2.0 (a implantar)' }]), campo('caminho_emissao', 'Caminho fiscal no ERP'), campo('caminho_cancelamento', 'Caminho de cancelamento no ERP'), campo('caminho_consulta', 'Caminho de consulta no ERP'), responsavel], teste: 'configuracao',
  },
  {
    servico: 'asaas_empresa', nome: 'Asaas da empresa — boletos e Pix', categoria: 'pagamento', escopo: 'empresa',
    descricao: 'Cobranças dos clientes da transportadora na conta Asaas dela. Separado do Asaas da plataforma Matopiba.',
    campos: [ambiente, apiKey, webhook, responsavel], teste: 'asaas',
  },
  {
    servico: 'whatsapp_empresa', nome: 'WhatsApp da empresa', categoria: 'comunicacao', escopo: 'empresa',
    descricao: 'Número e provedor da empresa. QR não oficial e API oficial têm riscos e regras diferentes.',
    campos: [provedor, campo('numero', 'Número comercial'), baseUrl, token, webhook, responsavel], teste: 'configuracao',
  },
  {
    servico: 'mapas_rotas', nome: 'Mapas, rotas e pedágios', categoria: 'operacao', escopo: 'empresa_ou_plataforma',
    descricao: 'Geocodificação, distância, rota, tráfego e pedágios.',
    campos: [provedor, baseUrl, apiKey, responsavel], teste: 'configuracao',
  },
  {
    servico: 'email_empresa', nome: 'E-mail transacional da empresa', categoria: 'comunicacao', escopo: 'empresa_ou_plataforma',
    descricao: 'Envio de documentos, cobranças e avisos com remetente da empresa.',
    campos: [provedor, campo('remetente', 'E-mail remetente'), baseUrl, apiKey, webhook, responsavel], teste: 'configuracao',
  },
  {
    servico: 'assinatura_digital', nome: 'Assinatura digital', categoria: 'documentos', escopo: 'empresa_ou_plataforma',
    descricao: 'Central em Assinaturas: modelos, envelopes, ordem, testemunhas, lembretes, recusa, expiração, PDF e auditoria. DocuSeal self-hosted é adaptador opcional; sem contratar provedor e sem prometer nível jurídico além do método usado.',
    campos: [
      campo('modo', 'Modo de assinatura', 'select', [
        { value: 'interno_otp', label: 'Interno Matopiba — código por e-mail (atual)' },
        { value: 'docuseal_selfhost', label: 'DocuSeal self-hosted (homologação isolada)' },
        { value: 'opensign_selfhost', label: 'OpenSign self-hosted (a homologar)' },
        { value: 'govbr', label: 'Gov.br — assinatura avançada (fluxo assistido)' },
        { value: 'icp_brasil', label: 'Certificado ICP-Brasil — qualificada' },
        { value: 'manual', label: 'Manual / contingência' },
      ], true),
      campo('nivel_padrao', 'Nível padrão pretendido', 'select', [
        { value: 'simples', label: 'Simples' },
        { value: 'avancada', label: 'Avançada' },
        { value: 'qualificada', label: 'Qualificada (ICP-Brasil)' },
      ]),
      campo('verificacao_signatario', 'Verificação do signatário', 'select', [
        { value: 'email_otp', label: 'Código por e-mail' },
        { value: 'email_whatsapp_otp', label: 'Código por e-mail e WhatsApp' },
        { value: 'govbr_prata_ouro', label: 'Conta Gov.br prata/ouro' },
        { value: 'certificado_icp', label: 'Certificado ICP-Brasil' },
      ]),
      campo('retencao_anos', 'Retenção das evidências (anos)'),
      provedor, ambiente, baseUrl, token, webhook, responsavel,
    ], teste: 'configuracao',
  },
  {
    servico: 'rastreamento_telemetria', nome: 'Rastreamento e telemetria', categoria: 'operacao', escopo: 'empresa',
    descricao: 'Posição, eventos e dados dos veículos vindos do rastreador da empresa.',
    campos: [provedor, baseUrl, apiKey, token, webhook, responsavel], teste: 'configuracao',
  },
  {
    servico: 'push_app', nome: 'Push do aplicativo', categoria: 'plataforma', escopo: 'plataforma',
    descricao: 'Firebase/APNs do app Matopiba. Credencial da plataforma, nunca da empresa cliente.',
    campos: [provedor, campo('projeto', 'Projeto'), responsavel], teste: 'configuracao', somenteSuperAdmin: true,
  },
  {
    servico: 'ia_voz', nome: 'IA e voz', categoria: 'plataforma', escopo: 'plataforma',
    descricao: 'Modelo, transcrição, voz e telefonia sob gates, teto e piloto da plataforma.',
    campos: [provedor, ambiente, baseUrl, responsavel], teste: 'configuracao', somenteSuperAdmin: true,
  },
];

const porServico = new Map(CATALOGO_EMPRESA.map((i) => [i.servico, i]));
const sensivel = (c) => c.tipo === 'password';

function validarConfig(definicao, entrada, atual = {}) {
  const erros = [];
  const config = {};
  const permitidos = new Map(definicao.campos.map((c) => [c.chave, c]));
  for (const chave of Object.keys(entrada || {})) {
    if (!permitidos.has(chave)) erros.push(`Campo não permitido: ${chave}.`);
  }
  for (const c of definicao.campos) {
    let valor = entrada?.[c.chave];
    if (typeof valor === 'string') valor = valor.trim();
    if ((valor === undefined || valor === '') && atual[c.chave] !== undefined) valor = atual[c.chave];
    if (valor === undefined || valor === '') {
      if (c.obrigatorio) erros.push(`${c.label} é obrigatório.`);
      continue;
    }
    if (typeof valor !== 'string' || valor.length > 2000) { erros.push(`${c.label} é inválido.`); continue; }
    if (c.tipo === 'select' && !c.options.some((o) => o.value === valor)) erros.push(`${c.label} é inválido.`);
    if (c.chave === 'base_url') {
      try { if (new URL(valor).protocol !== 'https:') throw new Error(); }
      catch { erros.push('URL base precisa ser HTTPS válida.'); }
    }
    if (c.chave.endsWith('_validade') && !/^\d{4}-\d{2}-\d{2}$/.test(valor)) erros.push(`${c.label} deve usar AAAA-MM-DD.`);
    if (c.chave === 'remetente' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor)) erros.push('E-mail remetente inválido.');
    if (c.chave === 'retencao_anos' && !/^(?:[1-9]|[1-9]\d)$/.test(valor)) erros.push('Retenção das evidências deve ser de 1 a 99 anos.');
    config[c.chave] = sensivel(c) ? cryptoHelper.maybeEncryptIntegrationField(c.chave, valor, true) : valor;
  }
  return { config, erros };
}

function mascararConfig(definicao, config = {}) {
  const publica = {}; const mascarados = {};
  for (const c of definicao.campos) {
    const valor = config[c.chave];
    if (valor === undefined || valor === '') continue;
    if (sensivel(c)) mascarados[c.chave] = '****';
    else publica[c.chave] = valor;
  }
  return { publica, mascarados };
}

// Leitura tolerante transitória (reconciliação 123/128): o banco pode ter a
// linha no formato legado (colunas provedor/ambiente/rotulo/escopo/
// segredo_hash) em vez do contrato do repo (servico/config/status). Monta a
// visão do contrato sem inventar dado: provedor/ambiente viram config
// pública; segredo gravado só como hash é irreversível — nunca é exposto nem
// convertido, só marca requer_reentrada_segredo para a tela pedir a chave de
// novo. rotulo/escopo legados ficam nas colunas, fora da config do catálogo.
const SEGREDOS_PADRAO = ['api_key', 'token', 'webhook_secret'];
function chaveLinhaEmpresa(linha) {
  if (!linha) return null;
  if (linha.servico) return linha.servico;
  // Legado: só casa se o provedor for exatamente um serviço do catálogo.
  return porServico.has(linha.provedor) ? linha.provedor : null;
}
function normalizarLinhaEmpresa(definicao, linha) {
  if (!linha) return null;
  const config = { ...(linha.config && typeof linha.config === 'object' ? linha.config : {}) };
  const campos = definicao?.campos || null;
  for (const chave of ['provedor', 'ambiente']) {
    const permitida = !campos || campos.some((c) => c.chave === chave);
    if (permitida && (config[chave] === undefined || config[chave] === '') && linha[chave]) {
      config[chave] = linha[chave];
    }
  }
  const segredos = campos ? campos.filter(sensivel).map((c) => c.chave) : SEGREDOS_PADRAO;
  const requerReentrada = !!linha.segredo_hash && !segredos.some((k) => config[k]);
  const normalizada = {
    ...linha,
    servico: linha.servico || definicao?.servico || chaveLinhaEmpresa(linha),
    config,
    status: requerReentrada ? 'requer_reentrada_segredo' : (linha.status || 'configurado'),
    requer_reentrada_segredo: requerReentrada,
  };
  delete normalizada.segredo_hash;
  return normalizada;
}

module.exports = {
  CATALOGO_EMPRESA, porServico, validarConfig, mascararConfig,
  chaveLinhaEmpresa, normalizarLinhaEmpresa,
};
