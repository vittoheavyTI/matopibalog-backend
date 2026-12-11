import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:workmanager/workmanager.dart';
import 'providers/auth_provider.dart';
import 'providers/finance_provider.dart';
import 'providers/theme_provider.dart';
import 'screens/login_screen.dart';
import 'screens/app_shell.dart';
import 'screens/trocar_senha_screen.dart';
import 'screens/termos_pendentes_screen.dart';
import 'services/offline_sync.dart';
import 'services/push_service.dart';
import 'services/location_tracking_service.dart';
import 'theme/app_tokens.dart';
import 'widgets/app_update_gate.dart';
import 'config.dart';

/// Navigator global — permite ao PushService abrir a tela de Notificações ao
/// tocar num push, mesmo fora da árvore de widgets.
final GlobalKey<NavigatorState> rootNavigatorKey = GlobalKey<NavigatorState>();

@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    await OfflineSync.syncPendingTasks();
    return Future.value(true);
  });
}

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Série 1: app apenas em retrato. Paisagem causava overflows (seletor de
  // frete, drawer, bottom sheets). Suporte a paisagem/tablet fica no backlog.
  await SystemChrome.setPreferredOrientations([
    DeviceOrientation.portraitUp,
  ]);

  try {
    await Workmanager().initialize(callbackDispatcher);
  } catch (_) {}

  final themeProvider = ThemeProvider();
  await themeProvider.init();
  await LocationTrackingService.restoreSnapshot();

  // Inicializa push (FCM). Tolerante: sem google-services.json apenas desabilita
  // o push e o app segue com as notificações internas.
  await PushService.init(rootNavigatorKey);

  runApp(
    MultiProvider(
      providers: [
        ChangeNotifierProvider<ThemeProvider>.value(value: themeProvider),
        ChangeNotifierProvider(create: (_) => AuthProvider()),
        ChangeNotifierProvider(create: (_) => FinanceProvider()),
      ],
      child: const MatopibaLogApp(),
    ),
  );
}

class MatopibaLogApp extends StatelessWidget {
  const MatopibaLogApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: Config.showNonProductionMarker
          ? 'Matopiba Log ${Config.environmentLabel}'
          : 'Matopiba Log',
      navigatorKey: rootNavigatorKey,
      debugShowCheckedModeBanner: false,
      // Tokens herdados da plataforma (lib/theme/app_tokens.dart):
      // fundo claro quente, verde-petróleo, acento verde da marca.
      theme: buildAppTheme(Brightness.light),
      darkTheme: buildAppTheme(Brightness.dark),
      themeMode: context.watch<ThemeProvider>().themeMode,
      builder: (context, child) {
        if (child == null) return const SizedBox.shrink();
        if (!Config.showNonProductionMarker) return child;
        return Banner(
          message: Config.environmentLabel,
          location: BannerLocation.topEnd,
          color: const Color(0xFFC62828),
          child: child,
        );
      },
      // Gate de versão (MOBILE-M1-008): envolve o home para que uma atualização
      // OBRIGATÓRIA bloqueie o app mesmo antes do login. Recommended/optional
      // apenas avisam. Fallback seguro: falha de rede não bloqueia.
      home: const AppUpdateGate(child: SplashScreen()),
    );
  }
}

class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      context.read<AuthProvider>().tryAutoLogin();
    });
  }

  @override
  Widget build(BuildContext context) {
    return Consumer<AuthProvider>(
      builder: (context, auth, _) {
        switch (auth.status) {
          case AuthStatus.authenticated:
            // Ordem do gate: senha temporária SEMPRE tem prioridade sobre termos.
            if (auth.senhaTemporaria) return const TrocarSenhaScreen();
            if (auth.termosPendentes) return const TermosPendentesScreen();
            return const AppShell();
          case AuthStatus.unauthenticated:
            return const LoginScreen();
          case AuthStatus.loading:
          case AuthStatus.initial:
            return const _SplashBody();
          case AuthStatus.error:
            return const LoginScreen();
        }
      },
    );
  }
}

class _SplashBody extends StatelessWidget {
  const _SplashBody();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Image.asset('assets/LOGOMARCA.png',
                height: 120, fit: BoxFit.contain),
            const SizedBox(height: 32),
            const CircularProgressIndicator(),
          ],
        ),
      ),
    );
  }
}
