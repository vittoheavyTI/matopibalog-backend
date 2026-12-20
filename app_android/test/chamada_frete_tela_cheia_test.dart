import 'package:chofer_log/services/freight_call_offer.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/screens/chamada_frete_tela_cheia_screen.dart';

void main() {
  test('normaliza valor permitido para a chamada em tela cheia', () {
    final oferta = normalizarOfertaChamadaFrete({
      'id': 'oferta-1',
      'status': 'pending',
      'call': {
        'origem': 'Luís Eduardo Magalhães',
        'destino': 'Barreiras',
        'peso_total_kg': 30000,
        'mostrar_valor': true,
        'valor_motorista_estimado': 1250,
        'vinculo_tipo': 'externo_autonomo',
        'modalidade_valor': 'valor_por_tonelada',
        'valor_unitario': 250,
      },
    });

    expect(oferta['mostrar_valor'], isTrue);
    expect(oferta['valor_motorista_estimado'], 1250);
    expect(oferta['valor_unitario'], 250);
  });

  test('sem mostrar_valor, valor não é liberado para exibição', () {
    final oferta = normalizarOfertaChamadaFrete({
      'id': 'oferta-2',
      'status': 'pending',
      'call': {'origem': 'A', 'destino': 'B'},
    });

    expect(oferta['mostrar_valor'], isFalse);
    expect(oferta['valor_motorista_estimado'], isNull);
  });

  for (final largura in [320.0, 360.0, 390.0, 430.0, 600.0, 800.0]) {
    testWidgets('botoes proporcionais em ${largura}px', (tester) async {
      tester.view.physicalSize = Size(largura, largura * 2.1);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(home: ChamadaFreteTelaCheiaScreen(ofertaInicial: {
        'id': 'oferta-largura',
        'origem': 'Luís Eduardo Magalhães, Bahia',
        'destino': 'Aratu, Salvador, Bahia',
        'peso_total_kg': 40000,
        'equipamento': 'graneleiro',
        'mostrar_valor': true,
        'valor_motorista_estimado': 540,
        'expires_at': DateTime.now().add(const Duration(minutes: 30)).toIso8601String(),
      })));
      await tester.pump();
      expect(tester.takeException(), isNull);
      final recusar = tester.getSize(find.widgetWithText(OutlinedButton, 'Recusar'));
      final aceitar = tester.getSize(find.widgetWithText(ElevatedButton, 'Aceitar frete'));
      expect(recusar.width, closeTo(aceitar.width, 0.1));
      expect(recusar.height, aceitar.height);
      expect(find.text('Recusar'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }
}
