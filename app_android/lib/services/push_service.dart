import 'dart:convert';
import 'dart:typed_data';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:freight_call_ring/freight_call_ring.dart';
import '../screens/chamada_frete_tela_cheia_screen.dart';
import '../screens/notificacoes_screen.dart';
import 'api_service.dart';
import 'disponibilidade_service.dart';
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
    if (Firebase.apps.isEmpty) await Firebase.initializeApp();
  } catch (_) {
    if (Firebase.apps.isEmpty) return;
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

  /// Oferta que está tocando neste isolate e geração do toque. A geração
  /// muda a cada oferta NOVA (re-chamada = oferta nova) e a cada parada:
  /// quem capturou a geração antes de uma busca assíncrona não pode parar
  /// o toque de uma chamada que chegou durante a busca (resultado velho
  /// "sem pendência" apagando a re-chamada recém-chegada).
  static String? _tocandoOfertaId;
  static int _geracaoToque = 0;
  static int get geracaoToque => _geracaoToque;

  /// Destino de push recebido antes de o Navigator existir (abertura a
  /// frio pelo fullScreenIntent/toque na notificação): guardado e aberto
  /// assim que o Navigator estiver pronto, em vez de descartado.
  static Map<String, dynamic>? _destinoPendente;

  /// Pura, para teste: oferta pendente deve ser apresentada se é nova em
  /// relação à já apresentada nesta sessão (re-chamada tem id novo).
  static bool deveApresentarOferta({
    required String? apresentadaId,
    required String? pendenteId,
  }) =>
      pendenteId != null &&
      pendenteId.isNotEmpty &&
      pendenteId != apresentadaId;

  /// Pura, para teste: quanto esperar para repetir a verificação de
  /// oferta pendente respeitando o throttle de 10s — null se já pode
  /// verificar agora. O chamador AGENDA a repetição; nunca descarta.
  static Duration? atrasoRetryVerificacao({
    required DateTime? ultima,
    required DateTime agora,
  }) {
    if (ultima == null) return null;
    final decorrido = agora.difference(ultima);
    const throttle = Duration(seconds: 10);
    return decorrido >= throttle ? null : throttle - decorrido;
  }

  /// Pura, para teste: parada só vale se a geração capturada antes da
  /// busca ainda é a atual (nenhuma chamada nova tocou no meio).
  static bool pararPermitido({
    required int? geracaoEsperada,
    required int geracaoAtual,
  }) =>
      geracaoEsperada == null || geracaoEsperada == geracaoAtual;

  /// Registra o início/continuação do toque de [ofertaId]. Oferta nova
  /// (re-chamada) ganha relógio de 2 min próprio e nova geração; repetir
  /// a mesma oferta não estende o teto.
  static void _registrarToque(String? ofertaId) {
    if (ofertaId != null &&
        ofertaId.isNotEmpty &&
        ofertaId != _tocandoOfertaId) {
      _tocandoOfertaId = ofertaId;
      _tocandoDesde = DateTime.now();
      _geracaoToque++;
    } else {
      _tocandoDesde ??= DateTime.now();
    }
  }

  /// Registro de token pedido antes do [init] terminar (corrida da abertura:
  /// o auto-login pode concluir antes do Firebase inicializar). Sem esta
  /// fila, o pedido era descartado em silêncio e o aparelho ficava sem token
  /// no backend — chamada com app fechado nunca chegava. O [init] cumpre o
  /// pedido pendente ao concluir.
  static bool _registroTokenPendente = false;
  static bool _ouvindoRenovacaoToken = false;

  /// Registra o handler de background o quanto antes (chamado no main(),
  /// antes do runApp): é esse registro que grava o callback que o FCM usa
  /// para acordar o app terminado. Registrado só no [init] tardio, fechar o
  /// app logo após instalar/atualizar podia deixar o handler sem registro.
  /// Não exige Firebase inicializado; best-effort.
  static void registrarHandlerBackground() {
    try {
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    } catch (_) {
      /* sem Firebase neste build: segue sem push */
    }
  }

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

  /// Canal da chamada quando quem toca é o foreground service nativo
  /// (FreightCallRing): importância máxima para acordar a tela
  /// (fullScreenIntent), mas SEM som/vibração próprios — o loop é do
  /// serviço, e som de canal é imutável, por isso um canal novo em vez de
  /// reaproveitar o [_canalChamada] (que segue como fallback com som
  /// quando o sistema recusa o foreground service).
  static const AndroidNotificationChannel _canalChamadaSilencioso =
      AndroidNotificationChannel(
    'matopibalog_chamadas_frete_tela',
    'Chamadas de frete (tela)',
    description: 'Chamada de frete em tela cheia; o toque é contínuo.',
    importance: Importance.max,
    playSound: false,
    enableVibration: false,
  );

  static const int _idChamada = 777001;

  static bool _ehChamadaFrete(Map<String, dynamic> dados) =>
      (dados['type'] ?? dados['tipo'] ?? '').toString() ==
      'freight_call_offer';

  /// Exibe a chamada em tela cheia sobre a tela bloqueada
  /// (fullScreenIntent + categoria call) e inicia o toque contínuo nativo
  /// (foreground service com ringtone em loop + vibração), até o motorista
  /// aceitar/recusar, a oferta expirar/encerrar ou o timeout de segurança
  /// de 2 minutos. Abrir a tela de ofertas NÃO para o toque: o motorista
  /// precisa continuar ouvindo a chamada enquanto decide. Id fixo: nova
  /// chamada substitui a anterior em vez de empilhar toques.
  ///
  /// O FLAG_INSISTENT sozinho não bastava: em aparelho real a notificação
  /// chegava e persistia, mas o som tocava uma vez só (OEMs ignoram o flag
  /// e repostar a mesma notificação não re-alerta). Se o sistema recusar o
  /// foreground service, cai no canal com som + FLAG_INSISTENT de antes.
  static Future<void> _mostrarChamadaTocando(
      Map<String, dynamic> dados) async {
    // Descansando/Férias/fora do horário: não toca, nem com app fechado.
    if (!await DisponibilidadeService.podeTocarAgora()) return;
    final ofertaId = (dados['oferta_id'] ??
            dados['entidade_id'] ??
            dados['referencia_id'] ??
            dados['id'])
        ?.toString();
    _registrarToque(ofertaId);
    final titulo = (dados['titulo'] ?? 'Nova chamada de frete').toString();
    final mensagem =
        (dados['mensagem'] ?? 'Toque para ver e aceitar a chamada.')
            .toString();
    bool tocandoNativo = false;
    try {
      tocandoNativo = await FreightCallRing.start(
        titulo: titulo,
        mensagem: mensagem,
        ofertaId: ofertaId,
        timeoutSeconds: _segundosAteExpirar(dados['expires_at']),
      ).timeout(const Duration(seconds: 5), onTimeout: () => false);
    } catch (_) {
      tocandoNativo = false; // fallback: notificação com som abaixo
    }
    const initAndroid = AndroidInitializationSettings('@mipmap/ic_launcher');
    await _local.initialize(
      const InitializationSettings(android: initAndroid),
      onDidReceiveNotificationResponse: (response) =>
          _abrirDestino(_dadosDoPayload(response.payload)),
    );
    final android = _local.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(_canalChamada);
    await android?.createNotificationChannel(_canalChamadaSilencioso);
    final canal = tocandoNativo ? _canalChamadaSilencioso : _canalChamada;
    // Cancela a notificação anterior (mesmo id fixo) antes de postar a
    // nova: repostar sobre uma notificação existente é só atualização e
    // o Android pode não relançar o fullScreenIntent — na re-chamada a
    // tela cheia não abria e só o toque manual na notificação abria.
    try {
      await _local.cancel(_idChamada);
    } catch (_) {
      /* best-effort: postar mesmo assim */
    }
    await _local.show(
      _idChamada,
      titulo,
      mensagem,
      NotificationDetails(
        android: AndroidNotificationDetails(
          canal.id,
          canal.name,
          channelDescription: canal.description,
          importance: Importance.max,
          priority: Priority.max,
          category: AndroidNotificationCategory.call,
          fullScreenIntent: true,
          ongoing: true,
          autoCancel: false,
          // Com o serviço nativo tocando em loop, a notificação é muda
          // (senão o som dobra na chegada); sem ele, som + FLAG_INSISTENT
          // é o fallback anterior.
          playSound: !tocandoNativo,
          sound: tocandoNativo
              ? null
              : const UriAndroidNotificationSound(
                  'content://settings/system/ringtone'),
          enableVibration: !tocandoNativo,
          vibrationPattern: tocandoNativo
              ? null
              : Int64List.fromList([0, 600, 400, 600, 400, 600]),
          audioAttributesUsage: AudioAttributesUsage.notificationRingtone,
          // FLAG_INSISTENT (4): só no fallback sem serviço nativo.
          additionalFlags:
              tocandoNativo ? null : Int32List.fromList([4]),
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

  /// Garante o toque contínuo enquanto houver oferta pendente (chamado
  /// pelo polling da tela de ofertas ao confirmar pendência real). O start
  /// do serviço nativo é idempotente: não empilha, não reinicia o som e
  /// não estende o teto da mesma oferta — só revive o toque se o serviço
  /// tiver morrido. Sem serviço nativo (sistema recusou), reposta a
  /// notificação com som como antes. Respeita o teto de 2 minutos;
  /// passado ele, para em vez de tocar para sempre.
  static Future<void> retocarChamada(
      {String? ofertaId, Object? expiraEm}) async {
    if (!await DisponibilidadeService.podeTocarAgora()) { await pararChamada(); return; }
    // Oferta nova (re-chamada) reinicia o teto de 2 min; a mesma, não.
    _registrarToque(ofertaId);
    final agora = DateTime.now();
    if (agora.difference(_tocandoDesde!) >= const Duration(minutes: 2)) {
      await pararChamada();
      return;
    }
    bool tocandoNativo = false;
    try {
      tocandoNativo = await FreightCallRing.start(
        ofertaId: ofertaId,
        timeoutSeconds: _segundosAteExpirar(expiraEm),
      ).timeout(const Duration(seconds: 5), onTimeout: () => false);
    } catch (_) {
      tocandoNativo = false;
    }
    if (!tocandoNativo) {
      await _mostrarChamadaTocando(const {});
    }
  }

  /// Segundos até a oferta expirar (para o serviço parar no prazo dela,
  /// sem passar do teto de 2 minutos). Null se desconhecido/já vencido
  /// por margem mínima — quem decide parar por expiração é a tela ao
  /// confirmar a pendência real; aqui é só o teto do toque.
  static int? _segundosAteExpirar(Object? expiresAt) {
    if (expiresAt == null) return null;
    final expira = DateTime.tryParse(expiresAt.toString());
    if (expira == null) return null;
    final segundos = expira.difference(DateTime.now()).inSeconds;
    if (segundos < 5) return null;
    return segundos > 120 ? 120 : segundos;
  }

  /// Para o toque da chamada. Só deve ser chamado quando a oferta foi
  /// aceita, recusada, expirou/encerrou ou no teto de segurança — nunca
  /// só porque o motorista abriu a tela de ofertas. Idempotente.
  static Future<void> pararChamada({
    int? geracaoEsperada,
    String? ofertaId,
  }) async {
    // Resultado velho de busca assíncrona não para chamada nova que
    // chegou durante a busca (geração/oferta diferentes da capturada).
    if (!pararPermitido(
        geracaoEsperada: geracaoEsperada, geracaoAtual: _geracaoToque)) {
      return;
    }
    if (ofertaId != null &&
        _tocandoOfertaId != null &&
        ofertaId != _tocandoOfertaId) {
      return;
    }
    _tocandoDesde = null;
    _tocandoOfertaId = null;
    _geracaoToque++;
    await FreightCallRing.stop();
    try {
      await _local.cancel(_idChamada);
    } catch (_) {
      /* best-effort */
    }
  }

  /// Oferta de chamada pendente e ainda vigente (a que vence primeiro), ou
  /// null. Pura, para teste: status PENDING e expires_at no futuro (sem
  /// expires_at conta como vigente — quem expira é o backend).
  static Map<String, dynamic>? ofertaPendenteVigente(
    List<Map<String, dynamic>> ofertas, {
    DateTime? agora,
  }) {
    final referencia = agora ?? DateTime.now();
    final pendentes = ofertas.where((o) {
      if (o['status'] != 'PENDING') return false;
      final expira = DateTime.tryParse(o['expires_at']?.toString() ?? '');
      return expira == null || expira.isAfter(referencia);
    }).toList()
      ..sort((a, b) {
        final ea = DateTime.tryParse(a['expires_at']?.toString() ?? '');
        final eb = DateTime.tryParse(b['expires_at']?.toString() ?? '');
        if (ea == null || eb == null) return 0;
        return ea.compareTo(eb);
      });
    return pendentes.isEmpty ? null : pendentes.first;
  }

  /// Confere no backend se há chamada pendente e sincroniza o toque com a
  /// pendência real (toca se houver, para se não houver). Chamado ao abrir
  /// o app / voltar do segundo plano / trocar de aba — não só na tela de
  /// ofertas: se o push não chegou com o app fechado, abrir qualquer tela
  /// ainda apresenta a chamada tocando. Retorna a oferta pendente (para a
  /// UI abrir as ofertas) ou null. Falha de rede não mexe no toque.
  static Future<Map<String, dynamic>?> verificarOfertaPendente() =>
      _verificarOfertaPendente(repeticao: false);

  // Helper privado: parâmetro nomeado não pode começar com '_' em Dart
  // (private_named_non_field_parameter) — a repetição interna fica aqui,
  // sem vazar na API pública.
  static Future<Map<String, dynamic>?> _verificarOfertaPendente({
    required bool repeticao,
  }) async {
    final geracaoCapturada = _geracaoToque;
    try {
      final ofertas = await ApiService.getFreightCallOffers();
      final pendente = ofertaPendenteVigente(ofertas);
      if (pendente != null) {
        await retocarChamada(
          ofertaId: pendente['id']?.toString(),
          expiraEm: pendente['expires_at'],
        );
        return pendente;
      }
      // "Sem pendência" de uma busca que começou antes de a re-chamada
      // tocar é resultado velho: não para o toque novo e confere de novo
      // (a oferta nova já deve estar visível na busca seguinte).
      if (!repeticao && _geracaoToque != geracaoCapturada) {
        return await _verificarOfertaPendente(repeticao: true);
      }
      await pararChamada(geracaoEsperada: geracaoCapturada);
      return null;
    } catch (_) {
      return null;
    }
  }

  /// Prontidão em segundo plano (WorkManager periódico, sobrevive a boot):
  /// re-registra o token FCM na sessão salva e sincroniza o toque com a
  /// pendência real, sem abrir tela nem pedir permissão. É a rede de
  /// segurança para token girado/push perdido com o app encerrado — quem
  /// acorda na hora continua sendo o push data-only de alta prioridade.
  /// Best-effort, nunca lança.
  static Future<void> prontidaoBackground() async {
    try {
      await Firebase.initializeApp();
    } catch (_) {
      return; // sem google-services.json: nada a fazer
    }
    try {
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        await ApiService.registrarPushToken(token);
      }
    } catch (_) {
      /* sem sessão/rede: próxima janela tenta de novo */
    }
    await verificarOfertaPendente();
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
      registrarHandlerBackground();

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
      await androidPlugin?.createNotificationChannel(_canalChamadaSilencioso);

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
      // App aberto pelo fullScreenIntent/toque na notificação LOCAL da
      // chamada (push data-only não gera getInitialMessage): sem isto, a
      // abertura a frio dependia só da verificação do AppShell, que pode
      // estar em throttle/erro — a tela cheia só aparecia tocando de novo
      // na notificação.
      try {
        final lancamento = await _local.getNotificationAppLaunchDetails();
        if (lancamento?.didNotificationLaunchApp == true) {
          final dados =
              _dadosDoPayload(lancamento?.notificationResponse?.payload);
          if (dados.isNotEmpty) {
            WidgetsBinding.instance
                .addPostFrameCallback((_) => _abrirDestino(dados));
          }
        }
      } catch (_) {
        /* best-effort: verificação do AppShell cobre */
      }
      WidgetsBinding.instance
          .addPostFrameCallback((_) => tentarAbrirDestinoPendente());
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao configurar messaging', e);
    }
    // Cumpre o registro de token pedido durante a corrida da abertura.
    if (_registroTokenPendente) {
      _registroTokenPendente = false;
      await registrarTokenAposLogin();
    }
    return true;
  }

  /// Pede permissão (Android 13+/iOS), obtém o token FCM e registra no backend.
  /// Chamado após o login. Best-effort: falha nunca quebra o login.
  static Future<void> registrarTokenAposLogin() async {
    if (!_configurado) {
      // Init ainda não terminou: enfileira em vez de descartar (o init
      // cumpre ao concluir). Sem isto o aparelho ficava sem token.
      _registroTokenPendente = true;
      return;
    }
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
      // Renovação do token: re-registra automaticamente (uma escuta só,
      // mesmo com registrarTokenAposLogin chamado a cada abertura/resume).
      if (!_ouvindoRenovacaoToken) {
        _ouvindoRenovacaoToken = true;
        _messaging.onTokenRefresh.listen((novo) {
          if (novo.isNotEmpty) ApiService.registrarPushToken(novo);
        });
      }
    } catch (e) {
      AppLogger.error('PushService', 'Falha ao registrar token', e);
    }
  }

  /// Desativa o token atual no backend (logout). Best-effort.
  static Future<void> removerTokenNoLogout() async {
    _registroTokenPendente = false;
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
    // App aberto: chamada de frete toca igual Uber e sobrepõe a tela atual.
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

  /// Deep-link mínimo pelo tipo do push: chamada de frete abre a tela cheia
  /// sobreposta de aceitar/recusar, sem entrar em Ofertas; o resto segue
  /// para as notificações, como antes.
  /// Abre o destino guardado quando o Navigator ainda não existia.
  static void tentarAbrirDestinoPendente() {
    final dados = _destinoPendente;
    if (dados == null) return;
    if (_navigatorKey?.currentState == null) return;
    _destinoPendente = null;
    _abrirDestino(dados);
  }

  static void _abrirDestino(Map<String, dynamic> dados) {
    // NÃO parar o toque aqui: apresentar a chamada (inclusive pelo
    // fullScreenIntent com a tela bloqueada) é justamente quando o
    // motorista precisa continuar ouvindo até aceitar/recusar/expirar.
    final nav = _navigatorKey?.currentState;
    if (nav == null) {
      // Abertura a frio: guarda em vez de descartar; o init/AppShell
      // chamam tentarAbrirDestinoPendente quando a árvore estiver pronta.
      _destinoPendente = dados;
      WidgetsBinding.instance
          .addPostFrameCallback((_) => tentarAbrirDestinoPendente());
      return;
    }
    final tipo = (dados['type'] ?? dados['tipo'] ?? '').toString();
    if (tipo == 'freight_call_offer') {
      ChamadaFreteTelaCheiaScreen.mostrar(
        nav,
        ofertaId: (dados['oferta_id'] ??
                dados['entidade_id'] ??
                dados['offer_id'])
            ?.toString(),
      );
      return;
    }
    nav.push(MaterialPageRoute(builder: (_) => const NotificacoesScreen()));
  }
}
