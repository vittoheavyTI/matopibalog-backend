import 'dart:convert';
import 'dart:typed_data';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import '../screens/dispatch_ofertas_screen.dart';
import '../screens/notificacoes_screen.dart';
import 'api_service.dart';
import 'app_logger.dart';

/// Handler de mensagens recebidas com o app em segundo plano ou terminado.
/// Precisa ser top-level e anotado como entry-point (roda em isolate proprio).
/// Mensagens do tipo "notification" ja sao exibidas pelo sistema; mantido para
/// eventual tratamento de data-only messages no futuro.
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  // Chamada de frete chega data-only (sem notification): o sistema NAO exibe
  // nada sozinho — quem acorda a tela e toca em loop e este handler, rodando
  // em isolate proprio com app minimizado, terminado ou tela bloqueada.
  if (!PushService._ehChamadaFrete(message.data)) return;
  try {
    await Firebase.initializeApp();
  } catch (_) {
    return; // sem google-services.json: nada a fazer
  }
  await PushService._mostrarChamadaTocando(message.data);
}

/// Push (FCM) integrado as notificacoes internas.
///
/// Toda a classe e TOLERANTE a ausencia de Firebase: se o app nao tiver
/// google-services.json configurado, [init] apenas marca push como desabilitado
/// e o app segue funcionando com as notificacoes internas. Nenhum metodo lanca.
class PushService {
  PushService._();

  // Lazy e so apos Firebase.initializeApp() ter sucesso: acessar
  // FirebaseMessaging.instance sem app default (build sem
  // google-services.json) lanca [core/no-app] na inicializacao estatica
  // da classe, antes de qualquer try/catch do init().
  static FirebaseMessaging get _messaging => FirebaseMessaging.instance;
  static final FlutterLocalNotificationsPlugin _local =
      FlutterLocalNotificationsPlugin();

  static bool _configurado = false;
  static GlobalKey<NavigatorState>? _navigatorKey;

  /// Callback opcional para a UI (AppShell) recarregar o contador do sino ao
  /// receber um push em primeiro plano.
  static void Function()? onPushRecebido;

  /// Canal Android. O id deve casar com o meta-data do AndroidManifest e com o
  /// channelId enviado pelo backend (pushService.js).
  static const AndroidNotificationChannel _canal = AndroidNotificationChannel(
    'matopibalog_notificacoes',
    'Notificações',
    description: 'Avisos de fretes, lançamentos e aprovações.',
    importance: Importance.high,
  );

  /// Canal da chamada de frete estilo Uber: importância máxima, som de
  /// toque de chamada (ringtone do aparelho) e vibração. Canal separado
  /// porque som/importância de canal são imutáveis após a criação.
  static final AndroidNotificationChannel _canalChamada =
      AndroidNotificationChannel(
    'matopibalog_chamadas_frete',
    'Chamadas de frete',
    description: 'Chamada de frete tocando até aceitar ou recusar.',
    importance: Importance.max,
    playSound: true,
    sound: const UriAndroidNotificationSound(
        'content://settings/system/ringtone'),
    enableVibration: true,
    vibrationPattern: Int64List.fromList([0, 600, 400, 600, 400, 600]),
    audioAttributesUsage: AudioAttributesUsage.notificationRingtone,
  );

  static const int _idChamada = 777001;

  static bool _ehChamadaFrete(Map<String, dynamic> dados) =>
      (dados['type'] ?? dados['tipo'] ?? '').toString() ==
      'freight_call_offer';

  /// Exibe a chamada tocando em loop (FLAG_INSISTENT), em tela cheia sobre
  /// a tela bloqueada (fullScreenIntent + categoria call), até o motorista
  /// aceitar/recusar, a oferta expirar/encerrar ou o timeout de segurança
  /// de 2 minutos. Abrir a tela de ofertas NÃO para o toque: o motorista
  /// precisa continuar ouvindo a chamada enquanto decide. Id fixo: nova
  /// chamada substitui a anterior em vez de empilhar toques.
  static Future<void> _mostrarChamadaTocando(
      Map<String, dynamic> dados) async {
    _tocandoDesde ??= DateTime.now();
    const initAndroid = AndroidInitializationSettings('@mipmap/ic_launcher');
    await _local.initialize(
      const InitializationSettings(android: initAndroid),
      onDidReceiveNotificationResponse: (response) =>
          _abrirDestino(_dadosDoPayload(response.payload)),
    );
    final android = _local.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(_canalChamada);
    await _local.show(
      _idChamada,
      (dados['titulo'] ?? 'Nova chamada de frete').toString(),
      (dados['mensagem'] ?? 'Toque para ver e aceitar a chamada.').toString(),
      NotificationDetails(
        android: AndroidNotificationDetails(
          _canalChamada.id,
          _canalChamada.name,
          channelDescription: _canalChamada.description,
          importance: Importance.max,
          priority: Priority.max,
          category: AndroidNotificationCategory.call,
          fullScreenIntent: true,
          ongoing: true,
          autoCancel: false,
          playSound: true,
          sound: const UriAndroidNotificationSound(
              'content://settings/system/ringtone'),
          enableVibration: true,
          vibrationPattern:
              Int64List.fromList([0, 600, 400, 600, 400, 600]),
          audioAttributesUsage: AudioAttributesUsage.notificationRingtone,
          // FLAG_INSISTENT (4): repete o toque até interagir, igual Uber.
          additionalFlags: Int32List.fromList([4]),
          timeoutAfter: 2 * 60 * 1000,
          visibility: NotificationVisibility.public,
        ),
      ),
      payload: jsonEncode(dados),
    );
  }

  /// Início do toque neste isolate, para o teto de segurança de 2 minutos
  /// valer também nos re-disparos de [retocarChamada]. O isolate de
  /// background que exibiu a chamada não compartilha este valor com o
  /// principal; nesse caso o primeiro re-disparo marca o início — o teto
  /// continua existindo, só conta a partir da abertura das ofertas.
  static DateTime? _tocandoDesde;

  /// Re-dispara a notificação da chamada (mesmo id, sem empilhar) enquanto
  /// houver oferta pendente. Rede de segurança para aparelhos que ignoram
  /// o FLAG_INSISTENT: mesmo que o som toque uma vez só por postagem, o
  /// polling da tela de ofertas renova o toque. Respeita o teto de
  /// 2 minutos; passado ele, para em vez de tocar para sempre.
  static Future<void> retocarChamada() async {
    final agora = DateTime.now();
    _tocandoDesde ??= agora;
    if (agora.difference(_tocandoDesde!) >= const Duration(minutes: 2)) {
      await pararChamada();
      return;
    }
    await _mostrarChamadaTocando(const {});
  }

  /// Para o toque da chamada. Só deve ser chamado quando a oferta foi
  /// aceita, recusada, expirou/encerrou ou no teto de segurança — nunca
  /// só porque o motorista abriu a tela de ofertas. Idempotente.
  static Future<void> pararChamada() async {
    _tocandoDesde = null;
    try {
      await _local.cancel(_idChamada);
    } catch (_) {
      /* best-effort */
    }
  }

  static bool get configurado => _configurado;

  /// Inicializa o Firebase e o pipeline de mensagens. Retorna false (sem lançar)
  /// quando o Firebase não está configurado neste build.
  static Future<bool> init(GlobalKey<NavigatorState> navigatorKey) async {
    _navigatorKey = navigatorKey;
    try {
      await Firebase.initializeApp();
    } catch (e) {
      // Sem google-services.json → segue sem push (só notificações internas).
      AppLogger.warning('PushService', 'Firebase não configurado; push desabilitado ($e)');
      _configurado = false;
      return false;
    }

    _configurado = true;
    try {
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

      const initAndroid = AndroidInitializationSettings('@mipmap/ic_launcher');
      await _local.initialize(
        const InitializationSettings(android: initAndroid),
        onDidReceiveNotificationResponse: (response) =>
            _abrirDestino(_dadosDoPayload(response.payload)),
      );
      final androidPlugin = _local
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>();
      await androidPlugin?.createNotificationChannel(_canal);
      await androidPlugin?.createNotificationChannel(_canalChamada);

      // Foreground: o FCM não exibe automaticamente — mostramos via plugin local.
      FirebaseMessaging.onMessage.listen(_onForegroundMessage);
      // App em background aberto ao tocar na notificação.
      FirebaseMessaging.onMessageOpenedApp
          .listen((message) => _abrirDestino(message.data));
      // App terminado aberto pela notificação.
      final inicial = await _messaging.getInitialMessage();
      if (inicial != null) {
        WidgetsBinding.instance
            .addPostFrameCallback((_) => _abrirDestino(inicial.data));
      }
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao configurar messaging', e);
    }
    return true;
  }

  /// Pede permissão (Android 13+/iOS), obtém o token FCM e registra no backend.
  /// Chamado após o login. Best-effort: falha nunca quebra o login.
  static Future<void> registrarTokenAposLogin() async {
    if (!_configurado) return;
    try {
      await _messaging.requestPermission(alert: true, badge: true, sound: true);
      // Android 14+: fullScreenIntent de chamada precisa de liberação do
      // usuário nas configurações; pede uma vez (best-effort).
      try {
        await _local
            .resolvePlatformSpecificImplementation<
                AndroidFlutterLocalNotificationsPlugin>()
            ?.requestFullScreenIntentPermission();
      } catch (_) {
        /* versões antigas concedem automaticamente */
      }
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        await ApiService.registrarPushToken(token);
      }
      // Renovação do token: re-registra automaticamente.
      _messaging.onTokenRefresh.listen((novo) {
        if (novo.isNotEmpty) ApiService.registrarPushToken(novo);
      });
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao registrar token', e);
    }
  }

  /// Desativa o token atual no backend (logout). Best-effort.
  static Future<void> removerTokenNoLogout() async {
    if (!_configurado) return;
    try {
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        await ApiService.removerPushToken(token);
      }
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao remover token', e);
    }
  }

  /// Limpa as notificações da bandeja do sistema (e, na maioria dos launchers,
  /// o badge numérico associado ao ícone). Chamado ao marcar todas como lidas —
  /// não faz sentido o ícone continuar com número se não há nada não lido.
  /// Best-effort: nunca lança. Obs.: não existe API universal para o badge do
  /// launcher sem dependência extra; cancelAll cobre a bandeja e o caso comum.
  static Future<void> limparNotificacoesBandeja() async {
    try {
      await _local.cancelAll();
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao limpar notificacoes da bandeja', e);
    }
  }

  static void _onForegroundMessage(RemoteMessage message) {
    // App aberto: chamada de frete toca igual Uber e abre as ofertas.
    if (_ehChamadaFrete(message.data)) {
      _mostrarChamadaTocando(message.data);
      _abrirDestino(message.data);
      onPushRecebido?.call();
      return;
    }
    final n = message.notification;
    if (n != null) {
      _local.show(
        n.hashCode,
        n.title,
        n.body,
        NotificationDetails(
          android: AndroidNotificationDetails(
            _canal.id,
            _canal.name,
            channelDescription: _canal.description,
            importance: Importance.high,
            priority: Priority.high,
          ),
        ),
        // Leva o `data` do push para o toque saber para onde navegar.
        payload: jsonEncode(message.data),
      );
    }
    // Atualiza o badge do sino imediatamente.
    onPushRecebido?.call();
  }

  /// Extrai o mapa `data` gravado no payload da notificação local.
  static Map<String, dynamic> _dadosDoPayload(String? payload) {
    if (payload == null || payload.isEmpty) return const {};
    try {
      final decoded = jsonDecode(payload);
      if (decoded is Map) return Map<String, dynamic>.from(decoded);
    } catch (_) {
      /* payload antigo/sem JSON: cai para a tela de notificações */
    }
    return const {};
  }

  /// Deep-link mínimo pelo tipo do push: chamada de frete abre direto a tela
  /// de ofertas (vaga disputada, validade curta); o resto segue para as
  /// notificações, como antes.
  static void _abrirDestino(Map<String, dynamic> dados) {
    // NÃO parar o toque aqui: abrir as ofertas (inclusive pelo
    // fullScreenIntent com a tela bloqueada) é justamente quando o
    // motorista precisa continuar ouvindo a chamada até aceitar/recusar.
    // Quem para é a tela de ofertas ao ver que não há mais pendência,
    // ou o timeout de segurança da própria notificação.
    final nav = _navigatorKey?.currentState;
    if (nav == null) return;
    final tipo = (dados['type'] ?? dados['tipo'] ?? '').toString();
    if (tipo == 'freight_call_offer') {
      nav.push(
        MaterialPageRoute(builder: (_) => const DispatchOfertasScreen()),
      );
      return;
    }
    nav.push(MaterialPageRoute(builder: (_) => const NotificacoesScreen()));
  }
}
