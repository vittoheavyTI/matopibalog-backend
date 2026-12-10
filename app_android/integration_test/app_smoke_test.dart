import 'package:chofer_log/main.dart' as app;
import 'package:chofer_log/screens/login_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

/// Smoke test online (emulador Android no CI).
///
/// Abre o app real pelo mesmo entrypoint de produção e verifica que ele
/// chega a uma tela estável sem crash. Sem credenciais: em instalação limpa
/// o destino esperado é a tela de login. Não usa secrets nem tenant real.
///
/// Expansão futura: quando houver conta/tenant de teste isolado, adicionar
/// aqui o fluxo de login controlado e a criação idempotente de frete.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('app abre e chega à tela de login sem crash', (tester) async {
    app.main();

    // Splash/auto-login e gate de versão são assíncronos e podem envolver
    // rede; pumpAndSettle pode não assentar com indicadores. Espera ativa
    // com timeout, procurando a tela de login.
    final loginFinder = find.byType(LoginScreen);
    final deadline = DateTime.now().add(const Duration(seconds: 90));
    while (loginFinder.evaluate().isEmpty &&
        DateTime.now().isBefore(deadline)) {
      await tester.pump(const Duration(milliseconds: 500));
    }

    expect(
      loginFinder,
      findsOneWidget,
      reason: 'App deveria chegar à tela de login em instalação limpa',
    );
    expect(find.text('ENTRAR'), findsOneWidget);
    expect(find.byType(TextFormField), findsWidgets);
    expect(tester.takeException(), isNull);
  });
}
