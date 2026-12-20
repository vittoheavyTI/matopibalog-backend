import 'dart:async';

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
import 'widgets/app_lock_gate.dart';
import 'config.dart';

/// Navigator global — permite ao PushService abrir a tela de Notificações ao
/// tocar num push, mesmo fora da árvore de widgets.
final GlobalKey<NavigatorState> rootNavigatorKey = GlobalKey<NavigatorState>();

/// Tarefa periódica de prontidão para chamadas (sobrevive a boot pelo
/// WorkManager): re-registra token e confere oferta pendente em segundo
/// plano, sem foreground permanente.
const String tarefaProntidaoChamadas = 'prontidao_chamadas';

@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    if (task == tarefaProntidaoChamadas) {
      await PushService.prontidaoBackground();
    }
    await OfflineSync.syncPendingTasks();
    return Future.value(true);
  });
}

void main() {
  WidgetsFlutterBinding.ensureInitialized();

  // Handler de push em background/terminado registrado já, antes do
  // runApp: é esse registro que permite ao FCM acordar o app encerrado
  // para a chamada tocar. Só no init tardio, fechar o app logo após
  // instalar/atualizar podia deixar a chamada sem quem a exibisse.
  PushService.registrarHandlerBackground();

  // Abertura nunca pode depender de plugin/servico externo: runApp primeiro,
  // inicializacoes depois, cada uma com timeout e guarda. Build sem
  // google-services.json (CI) ou dado local de versao anterior nao pode
  // travar/fechar o app na abertura.
  final themeProvider = ThemeProvider();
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
  unawaited(_inicializarServicos(themeProvider));
}

Future<void> _inicializarServicos(ThemeProvider themeProvider) async {
  Future<void> protegido(Future<void> Function() acao) async {
    try {
      await acao().timeout(const Duration(seconds: 5));
    } catch (_) {
      // Servico opcional na abertura: segue sem ele.
    }
  }

  // Push primeiro: token/handler não podem esperar os demais serviços
  // (cada um pode consumir o timeout de 5s e o auto-login concluía antes,
  // descartando o registro do token).
  await protegido(() async {
    await PushService.init(rootNavigatorKey);
  });
  await protegido(() => SystemChrome.setPreferredOrientations([
        DeviceOrientation.portraitUp,
      ]));
  await protegido(() async {
    await Workmanager().initialize(callbackDispatcher);
    // Prontidão periódica (mínimo do Android: 15 min), mantida entre
    // aberturas e após boot. Sem serviço permanente: só janelas curtas.
    await Workmanager().registerPeriodicTask(
      tarefaProntidaoChamadas,
      tarefaProntidaoChamadas,
      frequency: const Duration(minutes: 15),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
      constraints: Constraints(networkType: NetworkType.connected),
    );
  });
  await protegido(themeProvider.init);
  await protegido(LocationTrackingService.restoreSnapshot);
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
    // Transição suave splash -> login/Início (sem espera inventada;
    // respeita redução de movimento do sistema).
    final semMovimento = MediaQuery.of(context).disableAnimations;
    return AnimatedSwitcher(
      duration:
          semMovimento ? Duration.zero : const Duration(milliseconds: 280),
      child: Consumer<AuthProvider>(
        builder: (context, auth, _) {
          switch (auth.status) {
          case AuthStatus.authenticated:
            // Ordem do gate: senha temporária SEMPRE tem prioridade sobre termos.
            if (auth.senhaTemporaria) return const TrocarSenhaScreen();
            if (auth.termosPendentes) return const TermosPendentesScreen();
            return const AppLockGate(child: AppShell());
          case AuthStatus.unauthenticated:
            return const LoginScreen();
          case AuthStatus.loading:
          case AuthStatus.initial:
            return const _SplashBody();
            case AuthStatus.error:
              return const LoginScreen();
          }
        },
      ),
    );
  }
}

/// Abertura aprovada na prévia: logomarca no fundo areia só enquanto a
/// sessão é conferida; já logado vai direto ao Início.
class _SplashBody extends StatelessWidget {
  const _SplashBody();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTokens.fundo,
      body: SafeArea(
        child: Column(
          children: [
            const Spacer(),
            Image.asset('assets/LOGOMARCA.png',
                height: 120, fit: BoxFit.contain),
            const SizedBox(height: 16),
            const Text(
              'MATOPIBA LOG',
              style: TextStyle(
                fontSize: 21,
                fontWeight: FontWeight.w800,
                letterSpacing: 2.5,
                color: AppTokens.texto,
              ),
            ),
            const SizedBox(height: 8),
            const Text(
              'Motoristas vinculados e autônomos',
              style: TextStyle(color: AppTokens.textoSecundario),
            ),
            const SizedBox(height: 34),
            const SizedBox(
              width: 150,
              child: LinearProgressIndicator(
                color: AppTokens.primario,
                backgroundColor: AppTokens.borda,
              ),
            ),
            const Spacer(),
            const Padding(
              padding: EdgeInsets.only(bottom: 26),
              child: Text(
                'Tecnologia em Gerenciamento Inteligente de Fretes',
                style: TextStyle(
                    fontSize: 12.5, color: AppTokens.textoSecundario),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
