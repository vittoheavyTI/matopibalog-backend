import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/services/push_service.dart';

void main() {
  final agora = DateTime.utc(2026, 12, 20, 12);

  Map<String, dynamic> oferta(String id, String status, String? expira) => {
        'id': id,
        'status': status,
        'expires_at': expira,
      };

  test('oferta pendente vigente é a que vence primeiro', () {
    final pendente = PushService.ofertaPendenteVigente([
      oferta('b', 'PENDING', '2026-12-20T12:10:00.000Z'),
      oferta('a', 'PENDING', '2026-12-20T12:05:00.000Z'),
      oferta('c', 'ACCEPTED', '2026-12-20T12:01:00.000Z'),
    ], agora: agora);
    expect(pendente?['id'], 'a');
  });

  test('pendente vencida não toca; sem expires_at conta como vigente', () {
    expect(
      PushService.ofertaPendenteVigente([
        oferta('vencida', 'PENDING', '2026-12-20T11:59:00.000Z'),
      ], agora: agora),
      isNull,
    );
    expect(
      PushService.ofertaPendenteVigente([
        oferta('sem-prazo', 'PENDING', null),
      ], agora: agora)?['id'],
      'sem-prazo',
    );
  });

  test('sem pendências retorna null (toque para)', () {
    expect(PushService.ofertaPendenteVigente(const [], agora: agora), isNull);
    expect(
      PushService.ofertaPendenteVigente([
        oferta('x', 'DECLINED', '2026-12-20T12:30:00.000Z'),
      ], agora: agora),
      isNull,
    );
  });
}
