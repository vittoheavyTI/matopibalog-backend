'use strict';
// Pacote único de documentos fiscais do frete ao motorista.
function normalizarCanais(entrada = {}) {
  return { app: entrada.app !== false, whatsapp: entrada.whatsapp === true, email: entrada.email === true };
}
function documentosDoPacote(documentos = []) {
  // Só documento autorizado (inclui simulado em homologação) entra no pacote.
  return documentos.filter((d) => d.status === 'autorizado');
}
function resumoDocumento(d) {
  return { id: d.id, tipo: d.tipo, numero: d.numero || null, serie: d.serie || null,
    chave_acesso: d.chave_acesso || null, protocolo: d.protocolo || null,
    xml_url: d.xml_url || null, pdf_url: d.pdf_url || null, ambiente: d.ambiente };
}
function statusInicial(canais, extras = {}) {
  return {
    app: canais.app ? 'enviado' : 'nao_solicitado',
    whatsapp: !canais.whatsapp ? 'nao_solicitado' : (extras.whatsapp || 'pendente_conector'),
    email: !canais.email ? 'nao_solicitado' : (extras.email || 'pendente_envio'),
  };
}
module.exports = { normalizarCanais, documentosDoPacote, resumoDocumento, statusInicial };
