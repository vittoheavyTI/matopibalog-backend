import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/services/disponibilidade_service.dart';

void main() {
  test('descansando e ferias nao tocam; horario e viagem pausam', () {
    final agora = DateTime(2026, 12, 20, 23);
    expect(DisponibilidadeService.podeTocar({'status': 'descansando'}, agora),
        isFalse);
    expect(
        DisponibilidadeService.podeTocar(
            {'status': 'ferias', 'ate': '2027-01-05T00:00:00'}, agora),
        isFalse);
    expect(
        DisponibilidadeService.podeTocar({
          'status': 'disponivel',
          'horario_inicio_min': 360,
          'horario_fim_min': 1320
        }, agora),
        isFalse);
    expect(
        DisponibilidadeService.podeTocar(
            {'status': 'disponivel'}, DateTime(2026, 12, 20, 10),
            emViagem: true),
        isFalse);
    expect(
        DisponibilidadeService.podeTocar(
            {'status': 'disponivel'}, DateTime(2026, 12, 20, 10)),
        isTrue);
  });

  group('reconciliação local × servidor', () {
    final localPendente = {
      'status': 'descansando',
      'ate': null,
      'horario_inicio_min': null,
      'horario_fim_min': null,
      'pausa_automatica_descanso': true,
      'pendente_sincronizacao': true,
    };
    final remotoPadrao = {
      'status': 'disponivel',
      'ate': null,
      'horario_inicio_min': null,
      'horario_fim_min': null,
      'pausa_automatica_descanso': true,
      'schema_139_pendente': false,
    };

    test('preferência local pendente é reenviada (não é apagada pelo servidor)',
        () {
      expect(
        DisponibilidadeService.decidirReconciliacao(
            local: localPendente, remoto: remotoPadrao),
        'reenviar_local',
      );
    });

    test('servidor sem a 139 mantém o local pendente', () {
      expect(
        DisponibilidadeService.decidirReconciliacao(
          local: localPendente,
          remoto: {...remotoPadrao, 'schema_139_pendente': true},
        ),
        'manter_local_pendente',
      );
    });

    test('GET falhou mantém o local', () {
      expect(
        DisponibilidadeService.decidirReconciliacao(
            local: localPendente, remoto: null),
        'manter_local_pendente',
      );
    });

    test('local sincronizado e servidor diferente adota o servidor', () {
      expect(
        DisponibilidadeService.decidirReconciliacao(
          local: {...localPendente, 'pendente_sincronizacao': false},
          remoto: remotoPadrao,
        ),
        'adotar_remoto',
      );
    });

    test('iguais e sincronizado não muda nada', () {
      expect(
        DisponibilidadeService.decidirReconciliacao(
          local: {...remotoPadrao, 'pendente_sincronizacao': false},
          remoto: remotoPadrao,
        ),
        'sem_mudanca',
      );
    });

    test('doServidor normaliza e iguais compara instante de ate', () {
      final remoto = DisponibilidadeService.doServidor({
        'status': 'ferias',
        'ate': '2027-02-01T03:00:00.000Z',
        'horario_inicio_min': 360,
        'horario_fim_min': 1320,
        'pausa_automatica_descanso': false,
        'schema_139_pendente': false,
      });
      expect(remoto, isNotNull);
      expect(
        DisponibilidadeService.iguais(
          {
            'status': 'ferias',
            'ate': '2027-02-01T00:00:00-03:00',
            'horario_inicio_min': 360,
            'horario_fim_min': 1320,
            'pausa_automatica_descanso': false,
          },
          remoto!,
        ),
        isTrue,
      );
      expect(DisponibilidadeService.doServidor('lixo'), isNull);
    });
  });
}
