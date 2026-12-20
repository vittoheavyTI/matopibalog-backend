import 'package:chofer_log/services/freight_call_offer.dart';
import 'package:flutter_test/flutter_test.dart';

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
}
