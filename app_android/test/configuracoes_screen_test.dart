import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:chofer_log/providers/theme_provider.dart';
import 'package:chofer_log/screens/configuracoes_screen.dart';
import 'package:chofer_log/theme/app_tokens.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('br.com.matopibalog/freight_call_ring');
  final chamadas = <MethodCall>[];

  setUp(() {
    chamadas.clear();
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    SharedPreferences.setMockInitialValues({});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      chamadas.add(call);
      return switch (call.method) {
        'getVolume' => 0.8,
        'getToque' => 'campainha',
        _ => true,
      };
    });
  });

  tearDown(() {
    debugDefaultTargetPlatformOverride = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  testWidgets(
      'Configurações reúne toque, volume, aparência e diagnóstico',
      (tester) async {
    tester.view.physicalSize = const Size(800, 2600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      ChangeNotifierProvider(
        create: (_) => ThemeProvider(),
        child: MaterialApp(
          theme: buildAppTheme(Brightness.light),
          home: const ConfiguracoesScreen(),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Configurações'), findsOneWidget);
    // Campainha atual + alternativas, volume e testar.
    expect(find.text('Campainha'), findsOneWidget);
    expect(find.text('Sino duplo'), findsOneWidget);
    expect(find.text('Melodia curta'), findsOneWidget);
    expect(find.text('Alerta pulsante'), findsOneWidget);
    expect(find.text('Volume da chamada'), findsOneWidget);
    expect(find.byType(Slider), findsOneWidget);
    expect(find.text('Testar toque'), findsOneWidget);
    // Seletor de temas mora aqui agora.
    expect(find.text('Aparência'), findsOneWidget);
    expect(find.text('Claro'), findsOneWidget);
    expect(find.text('Escuro'), findsOneWidget);
    // Configurações existentes reunidas.
    expect(find.text('Localização da viagem'), findsOneWidget);
    expect(find.text('Sobre / Diagnóstico'), findsOneWidget);

    // Tocar num toque escolhe, salva e toca a prévia dele.
    await tester.tap(find.text('Melodia curta'));
    await tester.pump();
    await tester.pump();
    expect(
      chamadas.where((c) => c.method == 'setToque').single.arguments,
      {'toque': 'melodia'},
    );
    expect(
      chamadas.where((c) => c.method == 'preview').last.arguments,
      {'toque': 'melodia'},
    );

    // Testar toque repete a prévia do escolhido.
    await tester.tap(find.text('Testar toque'));
    await tester.pump();
    await tester.pump();
    expect(
      chamadas.where((c) => c.method == 'preview').length,
      greaterThanOrEqualTo(2),
    );
  });
}
