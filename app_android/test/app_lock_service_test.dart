import 'package:chofer_log/services/app_lock_service.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('bloqueia após inatividade configurada', () {
    expect(
      AppLockService.deveBloquear(
        minutosConfigurados: 15,
        inatividade: const Duration(minutes: 15),
        viagemAtiva: false,
      ),
      isTrue,
    );
    expect(
      AppLockService.deveBloquear(
        minutosConfigurados: 15,
        inatividade: const Duration(minutes: 14),
        viagemAtiva: false,
      ),
      isFalse,
    );
  });

  test('nunca bloqueia com viagem ativa, mesmo offline', () {
    expect(
      AppLockService.deveBloquear(
        minutosConfigurados: 5,
        inatividade: const Duration(hours: 3),
        viagemAtiva: true,
      ),
      isFalse,
    );
  });

  test('nunca bloqueia quando configurado para nunca', () {
    expect(
      AppLockService.deveBloquear(
        minutosConfigurados: 0,
        inatividade: const Duration(days: 1),
        viagemAtiva: false,
      ),
      isFalse,
    );
  });
}
