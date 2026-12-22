import 'package:chofer_log/services/push_service.dart';
import 'package:flutter_test/flutter_test.dart';

/// Regressão da sequência recusa → re-chamada: a tentativa nova (oferta
/// com id novo) precisa ser apresentada tocando em tela cheia sem o
/// motorista tocar na notificação, mesmo chegando segundos depois.
void main() {
  test('sequência recusa -> re-chamada apresenta a oferta nova', () {
    // Tentativa 1 apresentada e recusada (tela fechou, apresentada limpa).
    expect(
      PushService.deveApresentarOferta(
          apresentadaId: null, pendenteId: 'oferta-1'),
      isTrue,
    );
    // Mesma oferta ainda aberta: não empilha outra tela.
    expect(
      PushService.deveApresentarOferta(
          apresentadaId: 'oferta-1', pendenteId: 'oferta-1'),
      isFalse,
    );
    // Re-chamada: oferta nova apresenta mesmo com a anterior registrada.
    expect(
      PushService.deveApresentarOferta(
          apresentadaId: 'oferta-1', pendenteId: 'oferta-2'),
      isTrue,
    );
    // Sem pendência: nada a apresentar.
    expect(
      PushService.deveApresentarOferta(
          apresentadaId: null, pendenteId: null),
      isFalse,
    );
  });

  test('throttle agenda repetição em vez de descartar a verificação', () {
    final ultima = DateTime(2026, 12, 22, 5, 0, 0);
    // Re-chamada 3s após a última verificação (resume da recusa):
    // espera os 7s restantes e verifica — não descarta.
    expect(
      PushService.atrasoRetryVerificacao(
        ultima: ultima,
        agora: ultima.add(const Duration(seconds: 3)),
      ),
      const Duration(seconds: 7),
    );
    // Passado o throttle, verifica já.
    expect(
      PushService.atrasoRetryVerificacao(
        ultima: ultima,
        agora: ultima.add(const Duration(seconds: 10)),
      ),
      isNull,
    );
    expect(
      PushService.atrasoRetryVerificacao(ultima: null, agora: ultima),
      isNull,
    );
  });

  test('busca velha sem pendência não para a chamada nova', () {
    // Geração capturada antes do fetch; re-chamada tocou durante a busca
    // (geração mudou): parar é proibido. Sem mudança, parar é permitido.
    expect(
      PushService.pararPermitido(geracaoEsperada: 4, geracaoAtual: 5),
      isFalse,
    );
    expect(
      PushService.pararPermitido(geracaoEsperada: 5, geracaoAtual: 5),
      isTrue,
    );
    expect(
      PushService.pararPermitido(geracaoEsperada: null, geracaoAtual: 5),
      isTrue,
    );
  });

  test('oferta pendente vigente é a da re-chamada, não a recusada', () {
    final agora = DateTime(2026, 12, 22, 5, 0, 0);
    final pendente = PushService.ofertaPendenteVigente([
      {
        'id': 'oferta-1',
        'status': 'DECLINED',
        'expires_at': agora.add(const Duration(minutes: 5)).toIso8601String(),
      },
      {
        'id': 'oferta-2',
        'status': 'PENDING',
        'expires_at': agora.add(const Duration(minutes: 5)).toIso8601String(),
      },
    ], agora: agora);
    expect(pendente?['id'], 'oferta-2');
  });
}
