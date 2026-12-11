import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/theme/app_tokens.dart';
import 'package:chofer_log/widgets/menu_inferior_flutuante.dart';

void main() {
  group('tokens herdados da plataforma', () {
    test('cores batem com docs/DESIGN_TOKENS_PLATAFORMA.md', () {
      expect(AppTokens.fundo, const Color(0xFFF6F4EF));
      expect(AppTokens.borda, const Color(0xFFDDD6C6));
      expect(AppTokens.texto, const Color(0xFF1C1A14));
      expect(AppTokens.primario, const Color(0xFF185428));
      expect(AppTokens.superficieEscura, const Color(0xFF103B34));
      expect(AppTokens.link, const Color(0xFF2A554E));
    });

    test('geometria: raio da plataforma e alvo mínimo de 48dp', () {
      expect(AppTokens.raio, 10);
      expect(AppTokens.alvoMinimo, greaterThanOrEqualTo(48));
      expect(AppTokens.alturaMenu, greaterThanOrEqualTo(56));
    });

    test('tema claro e escuro usam os tokens sem quebrar', () {
      final claro = buildAppTheme(Brightness.light);
      expect(claro.scaffoldBackgroundColor, AppTokens.fundo);
      expect(claro.colorScheme.primary, AppTokens.primario);
      expect(claro.appBarTheme.backgroundColor, AppTokens.superficieEscura);

      final escuro = buildAppTheme(Brightness.dark);
      expect(escuro.scaffoldBackgroundColor, AppTokens.fundoEscuro);
      expect(escuro.colorScheme.brightness, Brightness.dark);
    });
  });

  group('menu inferior flutuante', () {
    Future<void> pumpMenu(
      WidgetTester tester, {
      DestinoApp? atual = DestinoApp.inicio,
      int pendencias = 0,
      ValueChanged<DestinoApp>? onDestino,
      VoidCallback? onAcaoCentral,
    }) {
      return tester.pumpWidget(
        MaterialApp(
          theme: buildAppTheme(Brightness.light),
          home: Scaffold(
            body: const SizedBox.expand(),
            bottomNavigationBar: MenuInferiorFlutuante(
              destinoAtual: atual,
              pendencias: pendencias,
              onDestino: onDestino ?? (_) {},
              onAcaoCentral: onAcaoCentral ?? () {},
            ),
          ),
        ),
      );
    }

    testWidgets('mostra 4 destinos com rótulo e a ação central Novo',
        (tester) async {
      await pumpMenu(tester);
      for (final rotulo in ['Início', 'Histórico', 'Novo', 'Avisos', 'Mais']) {
        expect(find.text(rotulo), findsOneWidget, reason: rotulo);
      }
    });

    testWidgets('badge só aparece quando há pendência que exige ação',
        (tester) async {
      await pumpMenu(tester, pendencias: 0);
      expect(find.text('3'), findsNothing);

      await pumpMenu(tester, pendencias: 3);
      expect(find.text('3'), findsOneWidget);

      await pumpMenu(tester, pendencias: 150);
      expect(find.text('99+'), findsOneWidget);
    });

    testWidgets('toques chamam destino e ação central', (tester) async {
      DestinoApp? destino;
      var acaoCentral = 0;
      await pumpMenu(
        tester,
        onDestino: (d) => destino = d,
        onAcaoCentral: () => acaoCentral++,
      );

      await tester.tap(find.text('Histórico'));
      expect(destino, DestinoApp.historico);

      await tester.tap(find.text('Avisos'));
      expect(destino, DestinoApp.avisos);

      await tester.tap(find.text('Mais'));
      expect(destino, DestinoApp.mais);

      await tester.tap(find.text('Novo'));
      expect(acaoCentral, 1);
    });

    testWidgets('alvos de toque têm pelo menos 48dp de altura',
        (tester) async {
      await pumpMenu(tester);
      for (final rotulo in ['Início', 'Histórico', 'Novo', 'Avisos', 'Mais']) {
        final tamanho = tester.getSize(
          find.ancestor(
            of: find.text(rotulo),
            matching: find.byType(InkWell),
          ),
        );
        expect(tamanho.height, greaterThanOrEqualTo(48), reason: rotulo);
        expect(tamanho.width, greaterThanOrEqualTo(48), reason: rotulo);
      }
    });
  });
}
