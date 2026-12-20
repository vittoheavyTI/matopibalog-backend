import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Um toque de chamada disponível: [id] é o valor persistido no aparelho
/// (o nativo sintetiza o som a partir dele; sem arquivo de áudio).
class ToqueChamada {
  const ToqueChamada(this.id, this.nome, this.descricao);

  final String id;
  final String nome;
  final String descricao;
}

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

  /// Campainha atual (padrão de quem nunca escolheu outro toque).
  static const String toqueCampainha = 'campainha';

  /// Catálogo de toques sintetizados no nativo, na ordem da tela de
  /// Configurações. Id desconhecido (versão futura rebaixada, por
  /// exemplo) sempre cai na campainha — nunca fica sem toque.
  static const List<ToqueChamada> toques = [
    ToqueChamada(
      toqueCampainha,
      'Campainha',
      'Sinos alternados, o toque atual da chamada.',
    ),
    ToqueChamada(
      'sino_duplo',
      'Sino duplo',
      'Dois sinos agudos alternando, mais chamativo.',
    ),
    ToqueChamada(
      'melodia',
      'Melodia curta',
      'Quatro notas subindo, mais suave.',
    ),
    ToqueChamada(
      'alerta',
      'Alerta pulsante',
      'Pulsos curtos repetidos, difícil de ignorar.',
    ),
  ];

  static String toqueValido(String? id) =>
      toques.any((t) => t.id == id) ? id! : toqueCampainha;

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

  /// Toque escolhido pelo motorista, persistido no aparelho.
  /// Padrão: a campainha atual.
  static Future<String> getToque() async {
    if (!_android) return toqueCampainha;
    try {
      return toqueValido(await _channel.invokeMethod<String>('getToque'));
    } catch (_) {
      return toqueCampainha;
    }
  }

  static Future<bool> setToque(String toque) async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>(
            'setToque', {'toque': toqueValido(toque)}) ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Prévia curta no volume atual (respeita silencioso/vibrar).
  /// Sem [toque], toca o escolhido; com [toque], toca aquele sem
  /// precisar salvar antes (ouvir antes de decidir).
  static Future<bool> preview({String? toque}) async {
    if (!_android) return false;
    try {
      return await _channel.invokeMethod<bool>(
            'preview', {'toque': toque == null ? null : toqueValido(toque)}) ??
          false;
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
