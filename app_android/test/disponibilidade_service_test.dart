import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/services/disponibilidade_service.dart';
void main() {
  test('descansando e ferias nao tocam; horario e viagem pausam', () {
    final agora = DateTime(2026, 12, 20, 23);
    expect(DisponibilidadeService.podeTocar({'status': 'descansando'}, agora), isFalse);
    expect(DisponibilidadeService.podeTocar({'status': 'ferias', 'ate': '2027-01-05T00:00:00'}, agora), isFalse);
    expect(DisponibilidadeService.podeTocar({'status': 'disponivel', 'horario_inicio_min': 360, 'horario_fim_min': 1320}, agora), isFalse);
    expect(DisponibilidadeService.podeTocar({'status': 'disponivel'}, DateTime(2026,12,20,10), emViagem: true), isFalse);
    expect(DisponibilidadeService.podeTocar({'status': 'disponivel'}, DateTime(2026,12,20,10)), isTrue);
  });
}
