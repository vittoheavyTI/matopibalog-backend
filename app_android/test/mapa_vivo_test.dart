import 'dart:io';

import 'package:chofer_log/services/mapa_vivo.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('mapa vivo das estradas agro', () {
    test('tipos de relato são os 10 do contrato com o backend', () {
      expect(
        tiposRelatoEstrada.map((t) => t.codigo).toList(),
        [
          'asfalto_bom',
          'asfalto_ruim',
          'terra_boa',
          'terra_ruim',
          'buraco',
          'ponte',
          'atoleiro',
          'fiscalizacao',
          'parada',
          'dormida',
        ],
      );
      expect(tiposRelatoEstrada.every((t) => t.rotulo.isNotEmpty), isTrue);
    });

    test('body do relato não carrega empresa, cliente nem valor', () {
      final body = montarRelatoEstradaBody(
        tipo: 'atoleiro',
        latitude: -12.1,
        longitude: -45.8,
        freteId: 'frete-1',
      );
      expect(body, {
        'tipo': 'atoleiro',
        'latitude': -12.1,
        'longitude': -45.8,
        'frete_id': 'frete-1',
      });
      expect(body.keys.any((k) => k.contains('empresa')), isFalse);
      expect(body.keys.any((k) => k.contains('cliente')), isFalse);
      expect(body.keys.any((k) => k.contains('valor')), isFalse);
    });

    test('detalhe da viagem tem botão Relatar estrada na viagem ativa', () {
      final src =
          File('lib/screens/detalhe_viagem_screen.dart').readAsStringSync();
      expect(src, contains('RELATAR ESTRADA'));
      expect(src, contains('_abrirRelatoEstrada'));
      expect(src, contains('ApiService.relatarEstrada'));
      // Botão só durante a viagem ativa (mesma regra do rastreamento).
      expect(src, contains('if (_podeRastrearViagem)'));
    });

    test('ApiService posta no endpoint do mapa vivo', () {
      final src = File('lib/services/api_service.dart').readAsStringSync();
      expect(src, contains('/mapa-vivo/relatos'));
      expect(src, contains('montarRelatoEstradaBody'));
    });
  });
}
