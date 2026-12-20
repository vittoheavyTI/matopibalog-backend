import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:freight_call_ring/freight_call_ring.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('br.com.matopibalog/freight_call_ring');
  final chamadas = <MethodCall>[];

  setUp(() {
    chamadas.clear();
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      chamadas.add(call);
      return true;
    });
  });

  tearDown(() {
    debugDefaultTargetPlatformOverride = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  test('start repassa título, mensagem e oferta ao serviço nativo', () async {
    final ok = await FreightCallRing.start(
      titulo: 'Nova chamada de frete',
      mensagem: 'Toque para ver e aceitar a chamada.',
      ofertaId: 'offer-1',
    );

    expect(ok, isTrue);
    expect(chamadas, hasLength(1));
    expect(chamadas.single.method, 'start');
    expect(chamadas.single.arguments, {
      'titulo': 'Nova chamada de frete',
      'mensagem': 'Toque para ver e aceitar a chamada.',
      'ofertaId': 'offer-1',
      'timeoutSeconds': null,
    });
  });

  test('stop chama o nativo (idempotente no serviço)', () async {
    expect(await FreightCallRing.stop(), isTrue);
    expect(chamadas.single.method, 'stop');
  });

  test('volume e prévia chamam o nativo', () async {
    expect(await FreightCallRing.setVolume(0.5), isTrue);
    expect(chamadas.last.method, 'setVolume');
    expect(chamadas.last.arguments, {'volume': 0.5});
    expect(await FreightCallRing.preview(), isTrue);
    expect(chamadas.last.method, 'preview');
    expect(chamadas.last.arguments, {'toque': null});
  });

  test('toque escolhido persiste e prévia toca o pedido', () async {
    expect(await FreightCallRing.setToque('melodia'), isTrue);
    expect(chamadas.last.method, 'setToque');
    expect(chamadas.last.arguments, {'toque': 'melodia'});
    expect(await FreightCallRing.preview(toque: 'alerta'), isTrue);
    expect(chamadas.last.method, 'preview');
    expect(chamadas.last.arguments, {'toque': 'alerta'});
  });

  test('toque desconhecido cai na campainha atual', () async {
    expect(FreightCallRing.toqueValido('inexistente'),
        FreightCallRing.toqueCampainha);
    expect(FreightCallRing.toqueValido(null), FreightCallRing.toqueCampainha);
    expect(await FreightCallRing.setToque('inexistente'), isTrue);
    expect(chamadas.last.arguments, {'toque': 'campainha'});
    // Catálogo: campainha atual primeiro, alternativas depois.
    expect(FreightCallRing.toques.first.id, 'campainha');
    expect(FreightCallRing.toques.length, greaterThan(1));
  });

  test('bateria: consulta e pedido de isenção chamam o nativo', () async {
    expect(await FreightCallRing.isIgnoringBatteryOptimizations(), isTrue);
    expect(chamadas.last.method, 'isIgnoringBatteryOptimizations');
    expect(await FreightCallRing.requestIgnoreBatteryOptimizations(), isTrue);
    expect(chamadas.last.method, 'requestIgnoreBatteryOptimizations');
  });

  test('fora do Android não chama o canal e retorna false', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;

    expect(await FreightCallRing.start(ofertaId: 'offer-1'), isFalse);
    expect(await FreightCallRing.stop(), isFalse);
    expect(chamadas, isEmpty);
  });

  test('falha do canal vira false (fallback da notificação com som)',
      () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      throw PlatformException(code: 'fgs_recusado');
    });

    expect(await FreightCallRing.start(ofertaId: 'offer-1'), isFalse);
    expect(await FreightCallRing.stop(), isFalse);
  });
}
