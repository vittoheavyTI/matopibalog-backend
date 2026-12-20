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
  // Canais que a tela consulta ao abrir (permissão de localização e
  // device ID do diagnóstico): mockados para o teste não depender de
  // plugin nativo nem de erro assíncrono de canal ausente.
  const geolocatorChannel = MethodChannel('flutter.baseflow.com/geolocator');
  const secureStorageChannel =
      MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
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
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    // LocationPermission.whileInUse = 2 no canal do geolocator.
    messenger.setMockMethodCallHandler(geolocatorChannel, (call) async => 2);
    messenger.setMockMethodCallHandler(
      secureStorageChannel,
      (call) async => call.method == 'read' ? 'device-test-123' : null,
    );
  });

  tearDown(() {
    debugDefaultTargetPlatformOverride = null;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, null);
    messenger.setMockMethodCallHandler(geolocatorChannel, null);
    messenger.setMockMethodCallHandler(secureStorageChannel, null);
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
    await tester.pumpAndSettle();

    expect(find.text('Configurações'), findsOneWidget);
    expect(find.text('Campainha'), findsOneWidget);
  });
}
