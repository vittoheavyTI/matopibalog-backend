import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Toque contínuo nativo da chamada de frete (Android): campainha própria
/// sintetizada (sem arquivo/copyright), volume configurável pelo motorista.
///
/// Plugin local (não pacote pub) de propósito: plugins declarados no
/// pubspec são registrados também no isolate de background do FCM, então
/// o handler de push consegue iniciar o foreground service que toca o
/// ringtone em loop mesmo com o app minimizado, terminado ou a tela
/// bloqueada. Um MethodChannel registrado só na MainActivity não existe
/// nesse isolate.
///
/// Ambos os métodos são best-effort e idempotentes: [start] repetido não
/// empilha toques nem reinicia o ringtone; [stop] sem serviço rodando é
/// no-op. Retornam false fora do Android ou se o sistema recusar o
/// foreground service (ex.: restrição de início em background), para o
/// chamador cair no comportamento anterior (notificação com som).
class FreightCallRing {
  FreightCallRing._();

  static const MethodChannel _channel =
      MethodChannel('br.com.matopibalog/freight_call_ring');

  static bool get _android =>
      defaultTargetPlatform == TargetPlatform.android;

  /// Inicia (ou mantém) o toque em loop por até 2 minutos. [ofertaId]
  /// identifica a oferta: repetir o start da mesma oferta não estende o
  /// teto; uma oferta nova enquanto outra toca renova o teto sem
  /// reiniciar o som.
  static Future<bool> start({
    String? titulo,
    String? mensagem,
    String? ofertaId,
    int? timeoutSeconds,
  }) async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>('start', {
            'titulo': titulo,
            'mensagem': mensagem,
            'ofertaId': ofertaId,
            'timeoutSeconds': timeoutSeconds,
          }) ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Volume do toque (0.0–1.0), persistido no aparelho. Padrão 0.8.
  static Future<double> getVolume() async {
    if (!_android) return 0.8;
    try {
      return await _channel.invokeMethod<double>('getVolume') ?? 0.8;
    } catch (_) { return 0.8; }
  }

  static Future<bool> setVolume(double volume) async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>(
            'setVolume', {'volume': volume.clamp(0.0, 1.0)}) ?? false;
    } catch (_) { return false; }
  }

  /// Prévia curta da campainha no volume atual (respeita silencioso/vibrar).
  static Future<bool> preview() async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>('preview') ?? false;
    } catch (_) { return false; }
  }

  /// O app está isento da otimização de bateria? Sem isenção, vários
  /// aparelhos atrasam/matem o push com o app fechado e a chamada não
  /// toca. Fora do Android conta como isento.
  static Future<bool> isIgnoringBatteryOptimizations() async {
    if (!_android) return true;
    try {
      return await _channel
              .invokeMethod<bool>('isIgnoringBatteryOptimizations') ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Abre a tela do sistema para conceder a isenção de bateria.
  static Future<bool> requestIgnoreBatteryOptimizations() async {
    if (!_android) return true;
    try {
      return await _channel
              .invokeMethod<bool>('requestIgnoreBatteryOptimizations') ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Para o toque e encerra o serviço. Idempotente.
  static Future<bool> stop() async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>('stop') ?? false;
    } catch (_) {
      return false;
    }
  }
}
