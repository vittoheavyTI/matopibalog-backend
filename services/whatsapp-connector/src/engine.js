'use strict';
// Contrato do conector. Implementacao Baileys entra atras desta interface,
// em servico isolado, somente apos gate de infra e QR lido pelo dono.
class WhatsAppEngine {
  async conectar(_canalId) { throw new Error('conector_nao_configurado'); }
  async desconectar(_canalId) { throw new Error('conector_nao_configurado'); }
  async enviarTexto(_canalId, _telefoneE164, _texto, _idempotencyKey) { throw new Error('conector_nao_configurado'); }
  async status(_canalId) { return { status: 'desconectado', configurado: false }; }
}
module.exports = { WhatsAppEngine };
