import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/services/offline_sync.dart';

void main() {
  test('hash muda se conteúdo ou cadeia mudam', () {
    final a = OfflineSync.hashRegistro(
      id: '1', taskType: 'FINALIZAR_FRETE',
      fields: {'frete_id': 'f1', 'km_final': '300'},
      criadoEm: '2026-12-20T10:00:00Z', sequencia: 1, hashAnterior: '',
    );
    final b = OfflineSync.hashRegistro(
      id: '1', taskType: 'FINALIZAR_FRETE',
      fields: {'frete_id': 'f1', 'km_final': '900'},
      criadoEm: '2026-12-20T10:00:00Z', sequencia: 1, hashAnterior: '',
    );
    final c = OfflineSync.hashRegistro(
      id: '2', taskType: 'FINALIZAR_FRETE',
      fields: {'frete_id': 'f1', 'km_final': '300'},
      criadoEm: '2026-12-20T10:00:00Z', sequencia: 2, hashAnterior: a,
    );
    expect(a, isNot(b));
    expect(c, isNot(a));
  });

  test('assinatura HMAC é determinística e depende da chave', () {
    final chave = base64Encode(List<int>.filled(32, 7));
    final outra = base64Encode(List<int>.filled(32, 9));
    expect(OfflineSync.assinar(chave, 'hash'),
        OfflineSync.assinar(chave, 'hash'));
    expect(OfflineSync.assinar(chave, 'hash'),
        isNot(OfflineSync.assinar(outra, 'hash')));
  });
}
