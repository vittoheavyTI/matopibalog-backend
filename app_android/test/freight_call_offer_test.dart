import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/services/freight_call_offer.dart';

void main() {
  group('normalizarOfertasChamadaFrete', () {
    test('chamada aninhada em call (contrato)', () {
      final ofertas = normalizarOfertasChamadaFrete({
        'itens': [
          {
            'id': 'offer-1',
            'status': 'pending',
            'capacidade_kg': 30000,
            'call': {
              'origem': 'Fazenda Boa Vista',
              'destino': 'Terminal Sul',
              'carga_descricao': 'Soja a granel',
              'peso_total_kg': 90000,
              'valor_por_caminhao': 4500,
              'caminhoes_necessarios': 3,
              'confirmados': 1,
              'expires_at': '2026-12-19T12:30:00.000Z',
              'status': 'aberta',
            },
          },
        ],
      });

      expect(ofertas, hasLength(1));
      final oferta = ofertas.single;
      expect(oferta['id'], 'offer-1');
      expect(oferta['status'], 'PENDING');
      expect(oferta['capacidade_kg'], 30000);
      expect(oferta['origem'], 'Fazenda Boa Vista');
      expect(oferta['destino'], 'Terminal Sul');
      expect(oferta['carga_descricao'], 'Soja a granel');
      expect(oferta['peso_total_kg'], 90000);
      expect(oferta['valor_por_caminhao'], 4500);
      expect(oferta['caminhoes_necessarios'], 3);
      expect(oferta['confirmados'], 1);
      expect(oferta['expires_at'], '2026-12-19T12:30:00.000Z');
      expect(oferta['call_status'], 'aberta');
    });

    test('campos da chamada achatados na oferta, números como string', () {
      final ofertas = normalizarOfertasChamadaFrete({
        'itens': [
          {
            'id': 'offer-2',
            'status': 'aceita',
            'capacidade_kg': '25.000,5',
            'origem': 'Origem A',
            'destino': 'Destino B',
            'peso_total_kg': '50000',
            'valor_por_caminhao': '3.200,00',
            'caminhoes_necessarios': '2',
            'confirmados': '2',
            'expires_at': '2026-12-19T13:00:00.000Z',
          },
        ],
      });

      final oferta = ofertas.single;
      expect(oferta['status'], 'ACCEPTED');
      expect(oferta['capacidade_kg'], 25000.5);
      expect(oferta['origem'], 'Origem A');
      expect(oferta['peso_total_kg'], 50000);
      expect(oferta['valor_por_caminhao'], 3200);
      expect(oferta['caminhoes_necessarios'], 2);
      expect(oferta['confirmados'], 2);
    });

    test('lista crua, itens inválidos e status variados', () {
      final ofertas = normalizarOfertasChamadaFrete([
        {'id': 'a', 'status': 'recusada'},
        {'status': 'pending'}, // sem id: descartada
        'lixo',
        {'id': 'b', 'status': 'expirada'},
        {'id': 'c', 'status': 'cancelada'},
      ]);

      expect(ofertas.map((o) => o['id']), ['a', 'b', 'c']);
      expect(
        ofertas.map((o) => o['status']),
        ['DECLINED', 'EXPIRED', 'CANCELLED'],
      );
    });

    test('corpo inesperado vira lista vazia', () {
      expect(normalizarOfertasChamadaFrete(null), isEmpty);
      expect(normalizarOfertasChamadaFrete({'itens': 'nada'}), isEmpty);
      expect(normalizarOfertasChamadaFrete(42), isEmpty);
    });

    test('multi-coleta: pontos em sequência, equipamento exigido e frações do aceite', () {
      final ofertas = normalizarOfertasChamadaFrete({
        'itens': [
          {
            'id': 'offer-3',
            'status': 'aceita',
            'capacidade_kg': 30000,
            // Frações DESTE motorista, fora de ordem e com peso como string.
            'fracoes': [
              {
                'ponto_nome': 'Fazenda Santa Rita',
                'peso_kg': '10.000,0',
                'sequencia': 2,
              },
              {
                'ponto_nome': 'Fazenda Boa Vista',
                'endereco': 'Estrada do Rio, km 12',
                'peso_kg': 20000,
                'sequencia': 1,
              },
              {'peso_kg': 5000, 'sequencia': 3}, // sem nome: descartada
            ],
            'call': {
              'origem': 'Fazenda Boa Vista',
              'destino': 'Terminal Sul',
              'peso_total_kg': 75000,
              'equipamento': 'graneleiro',
              'exigir_equipamento': true,
              'pontos_coleta': [
                {
                  'nome': 'Fazenda Santa Rita',
                  'peso_kg': 30000,
                  'sequencia': 2,
                },
                {
                  'nome': 'Fazenda Boa Vista',
                  'endereco': 'Estrada do Rio, km 12',
                  'peso_kg': '45.000,0',
                  'sequencia': 1,
                },
              ],
              'status': 'aberta',
            },
          },
        ],
      });

      final oferta = ofertas.single;
      expect(oferta['status'], 'ACCEPTED');
      expect(oferta['equipamento'], 'graneleiro');
      expect(oferta['exigir_equipamento'], isTrue);

      final pontos = oferta['pontos_coleta'] as List;
      expect(pontos, hasLength(2));
      expect(pontos[0]['nome'], 'Fazenda Boa Vista');
      expect(pontos[0]['endereco'], 'Estrada do Rio, km 12');
      expect(pontos[0]['peso_kg'], 45000);
      expect(pontos[0]['sequencia'], 1);
      expect(pontos[1]['nome'], 'Fazenda Santa Rita');
      expect(pontos[1]['endereco'], isNull);
      expect(pontos[1]['peso_kg'], 30000);
      expect(pontos[1]['sequencia'], 2);

      final fracoes = oferta['fracoes'] as List;
      expect(fracoes, hasLength(2));
      expect(fracoes[0]['ponto_nome'], 'Fazenda Boa Vista');
      expect(fracoes[0]['peso_kg'], 20000);
      expect(fracoes[0]['sequencia'], 1);
      expect(fracoes[1]['ponto_nome'], 'Fazenda Santa Rita');
      expect(fracoes[1]['peso_kg'], 10000);
      expect(fracoes[1]['sequencia'], 2);
    });

    test('sem multi-coleta: listas vazias e equipamento nulo', () {
      final oferta = normalizarOfertasChamadaFrete([
        {'id': 'x', 'status': 'pending', 'origem': 'A', 'destino': 'B'},
      ]).single;

      expect(oferta['pontos_coleta'], isEmpty);
      expect(oferta['fracoes'], isEmpty);
      expect(oferta['equipamento'], isNull);
      expect(oferta['exigir_equipamento'], isFalse);
    });

    test('pontos achatados sem sequência usam a posição na lista', () {
      final oferta = normalizarOfertasChamadaFrete([
        {
          'id': 'y',
          'status': 'pending',
          'equipamento': 'basculante',
          'pontos_coleta': [
            {'nome': 'Fazenda Um', 'peso_kg': 10000},
            {'fazenda': 'Fazenda Dois', 'peso_kg': 15000},
          ],
        },
      ]).single;

      final pontos = oferta['pontos_coleta'] as List;
      expect(pontos.map((p) => p['nome']), ['Fazenda Um', 'Fazenda Dois']);
      expect(pontos.map((p) => p['sequencia']), [1, 2]);
      expect(oferta['equipamento'], 'basculante');
      expect(oferta['exigir_equipamento'], isFalse);
    });
  });
}
