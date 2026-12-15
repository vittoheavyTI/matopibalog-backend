import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/theme/app_tokens.dart';
import 'package:chofer_log/widgets/menu_inferior_flutuante.dart';

void main() {
  testWidgets('barra preserva destinos e badge de avisos no Mais',
      (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(Brightness.light),
        home: Scaffold(
          bottomNavigationBar: MenuInferiorFlutuante(
            destinoAtual: DestinoApp.inicio,
            pendencias: 2,
            avisosNaoLidos: 3,
            onDestino: (_) {},
            onAcaoCentral: () {},
          ),
        ),
      ),
    );

    for (final rotulo in ['Início', 'Histórico', 'Novo', 'Minha viagem', 'Mais']) {
      expect(find.text(rotulo), findsOneWidget, reason: rotulo);
    }
    // Suporte vive no Mais: badge soma avisos + chamados aguardando.
    expect(find.text('5'), findsOneWidget);
  });

  test('tema escuro difere do claro e mantém a família sálvia', () {
    final claro = buildAppTheme(Brightness.light);
    final escuro = buildAppTheme(Brightness.dark);
    expect(escuro.scaffoldBackgroundColor,
        isNot(claro.scaffoldBackgroundColor));
    expect(escuro.colorScheme.brightness, Brightness.dark);
  });
}
