import 'dart:async';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import '../config.dart';
import 'package:provider/provider.dart';
import '../providers/auth_provider.dart';
import '../providers/finance_provider.dart';
import '../services/api_service.dart';
import '../services/notificacoes_badge.dart';
import '../services/app_logger.dart';
import '../services/location_tracking_service.dart';
import '../services/offline_sync.dart';
import '../services/push_service.dart';
import '../theme/app_tokens.dart';
import '../widgets/menu_inferior_flutuante.dart';
import '../widgets/seletor_frete.dart';
import 'home_screen.dart';
import 'historico_screen.dart';
import 'add_frete_screen.dart';
import 'add_despesa_screen.dart';
import 'add_abastecimento_screen.dart';
import 'add_vale_screen.dart';
import 'configuracoes_screen.dart';
import 'perfil_screen.dart';
import 'situacao_comercial_screen.dart';
import 'notificacoes_screen.dart';
import 'minhas_faturas_screen.dart';
import 'chamada_frete_tela_cheia_screen.dart';
import 'dispatch_ofertas_screen.dart';
import 'minha_viagem_screen.dart';
import 'suporte_screen.dart';
import 'assistente_ia_screen.dart';
import '../services/suporte_service.dart';

/// Casca do app do motorista: barra Início · Histórico · Novo (+) ·
/// Minha viagem · Mais (prévia aprovada 2026-12-15). O "Mais" é uma
/// página própria dentro da barra (sem barra lateral nem botão de menu
/// no topo): todo o conteúdo dele abre dentro do próprio Mais.
/// Suporte vive no Mais como "Ajuda e suporte"; Avisos no sino e no
/// Mais. Barras no verde-sálvia da sidebar da plataforma
/// (AppTokens.superficieEscura).
class AppShell extends StatefulWidget {
  const AppShell({super.key});

  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> with WidgetsBindingObserver {
  int get _naoLidas => NotificacoesBadge.naoLidas.value;
  int _suporteAguardando = 0;
  bool _verificouOnboardingLocalizacao = false;

  /// Chamada pendente já apresentada nesta sessão (não reabre a tela de
  /// ofertas a cada resume/aba para a mesma oferta; oferta nova reabre).
  String? _ofertaChamadaApresentadaId;
  bool _verificandoChamada = false;
  Timer? _retryVerificacaoChamada;
  DateTime? _ultimaVerificacaoChamada;
  StreamSubscription<List<ConnectivityResult>>? _conectividadeSub;

  /// Aba ativa: 0 Início, 1 Histórico, 2 Minha viagem, 3 Avisos,
  /// 4 Suporte, 5 Mais.
  int _aba = 0;

  /// Abas já abertas: Histórico/Avisos/Mais só nascem no primeiro toque
  /// (sem chamadas de rede nem registro de tela antes da hora) e depois
  /// mantêm o estado ao trocar de aba.
  final Set<int> _abasVisitadas = {0};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    NotificacoesBadge.naoLidas.addListener(_aoMudarBadge);
    _carregarContador();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _onboardLocationPermissionIfNeeded();
    });
    // Ao receber um push em primeiro plano, atualiza o badge E os dados
    // da tela (Últimos Fretes/Lançamentos) sem o usuário precisar recarregar.
    PushService.onPushRecebido = _onEventoNotificacao;
    // Offline: ao voltar o sinal, envia a fila local automaticamente.
    _conectividadeSub =
        Connectivity().onConnectivityChanged.listen((resultados) {
      if (!resultados.contains(ConnectivityResult.none)) {
        OfflineSync.syncPendingTasks();
      }
    });
    OfflineSync.syncPendingTasks();
    // Oferta pendente ao abrir qualquer tela (não só Ofertas): se o push
    // não chegou com o app fechado, a chamada aparece tocando já na
    // abertura. Token re-registrado junto (pode ter girado com app fechado).
    PushService.registrarTokenAposLogin();
    _verificarChamadaPendente();
  }

  /// Sincroniza o toque com a pendência real e apresenta a chamada em tela
  /// cheia sobreposta uma vez por oferta nova, sem abrir Ofertas antes da
  /// decisão. Throttle curto para troca de aba não virar polling.
  Future<void> _verificarChamadaPendente() async {
    // Push que abriu o app antes de o Navigator existir fica na fila do
    // PushService; qualquer verificação também tenta abri-lo.
    PushService.tentarAbrirDestinoPendente();
    if (_verificandoChamada) {
      // Já há verificação em curso (pode ter começado antes de a
      // re-chamada existir): agenda outra em vez de descartar o pedido.
      _agendarRetryVerificacao(const Duration(seconds: 2));
      return;
    }
    final atraso = PushService.atrasoRetryVerificacao(
      ultima: _ultimaVerificacaoChamada,
      agora: DateTime.now(),
    );
    if (atraso != null) {
      // Throttle agenda a repetição — descartar aqui era o defeito da
      // re-chamada rápida após a recusa: o resume caía no throttle, a
      // tela cheia nunca abria e só o toque na notificação apresentava.
      _agendarRetryVerificacao(atraso);
      return;
    }
    _ultimaVerificacaoChamada = DateTime.now();
    _verificandoChamada = true;
    try {
      final pendente = await PushService.verificarOfertaPendente();
      if (!mounted) return;
      if (pendente == null) {
        _ofertaChamadaApresentadaId = null;
        return;
      }
      final id = pendente['id']?.toString();
      if (PushService.deveApresentarOferta(
        apresentadaId: _ofertaChamadaApresentadaId,
        pendenteId: id,
      )) {
        _ofertaChamadaApresentadaId = id;
        await ChamadaFreteTelaCheiaScreen.mostrar(
          Navigator.of(context),
          oferta: pendente,
        );
        // Tela fechou (aceitou/recusou/expirou): limpa a apresentada e
        // confere de novo — outra oferta pendente (ou a re-chamada que
        // chegou enquanto decidia) apresenta sem esperar novo resume.
        if (!mounted) return;
        _ofertaChamadaApresentadaId = null;
        _ultimaVerificacaoChamada = null;
        _verificandoChamada = false;
        await _verificarChamadaPendente();
      }
    } finally {
      _verificandoChamada = false;
    }
  }

  void _agendarRetryVerificacao(Duration atraso) {
    _retryVerificacaoChamada?.cancel();
    _retryVerificacaoChamada = Timer(atraso, () {
      if (mounted) _verificarChamadaPendente();
    });
  }

  @override
  void dispose() {
    _retryVerificacaoChamada?.cancel();
    NotificacoesBadge.naoLidas.removeListener(_aoMudarBadge);
    _conectividadeSub?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    // Evita segurar referência a este State após ser descartado.
    if (PushService.onPushRecebido == _onEventoNotificacao) {
      PushService.onPushRecebido = null;
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Ao voltar do segundo plano, o push pode ter chegado enquanto o app estava
    // oculto (contador e dados mexidos no servidor). Recarrega badge + dados sem
    // exigir que o usuário abra os avisos ou puxe a lista.
    if (state == AppLifecycleState.resumed) {
      _onEventoNotificacao();
      // Voltou do segundo plano: tenta enviar a fila offline.
      OfflineSync.syncPendingTasks();
      // Chamada pendente ao voltar (push pode ter falhado com app fechado)
      // + token re-registrado (pode ter girado enquanto estava fechado).
      PushService.registrarTokenAposLogin();
      _verificarChamadaPendente();
    }
  }

  /// Reação a um evento de notificação (push em foreground ou volta do 2º plano):
  /// atualiza o badge e recarrega os dados financeiros. `loadData` mantém
  /// o conteúdo atual visível (o spinner central só aparece na 1ª carga), então
  /// o refresh é silencioso. Não gera loop: loadData não dispara notificação.
  void _aoMudarBadge() {
    if (mounted) setState(() {});
  }

  void _onEventoNotificacao() {
    _carregarContador();
    if (mounted) context.read<FinanceProvider>().loadData();
  }

  /// Busca o contador remoto de não lidas para o badge de Avisos.
  /// Só atualiza o estado se ainda montado; falhas retornam 0 (sem badge falso).
  Future<void> _carregarContador() async {
    final count = await ApiService.contarNotificacoesNaoLidas();
    final suporte = await SuporteService.aguardandoVoce();
    if (mounted) {
      NotificacoesBadge.definir(count);
      setState(() {
        _suporteAguardando = suporte;
      });
    }
  }

  void _selecionarAba(int aba) {
    if (aba == _aba) return;
    setState(() {
      _aba = aba;
      _abasVisitadas.add(aba);
    });
    // Ao sair de Avisos o motorista pode ter marcado itens como lidos;
    // ao entrar, o badge precisa refletir o servidor.
    _carregarContador();
    // Abrir qualquer aba também confere chamada pendente (com throttle).
    _verificarChamadaPendente();
  }

  void _onDestino(DestinoApp destino) {
    AppLogger.action('menu_nav', params: {'destino': destino.name});
    switch (destino) {
      case DestinoApp.inicio:
        _selecionarAba(0);
      case DestinoApp.historico:
        _selecionarAba(1);
      case DestinoApp.minhaViagem:
        _selecionarAba(2);
      case DestinoApp.avisos:
        _selecionarAba(3);
      case DestinoApp.suporte:
        _selecionarAba(4);
      case DestinoApp.mais:
        _selecionarAba(5);
    }
  }

  Future<void> _onboardLocationPermissionIfNeeded() async {
    if (_verificouOnboardingLocalizacao || !mounted) return;
    _verificouOnboardingLocalizacao = true;
    final deveMostrar =
        await LocationTrackingService.shouldShowPermissionOnboarding();
    if (!mounted || !deveMostrar) return;
    final continuar = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => AlertDialog(
        title: const Text('Permitir localização da viagem'),
        content: const Text(
          'O Matopiba Log usa localização precisa somente durante viagens em andamento. '
          'Depois de conceder, não será necessário autorizar de novo para cada frete.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Agora não'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Continuar'),
          ),
        ],
      ),
    );
    if (continuar != true || !mounted) {
      await LocationTrackingService.markPermissionOnboardingShown();
      return;
    }
    final result =
        await LocationTrackingService.requestPermissionFromOnboarding();
    if (!mounted) return;
    if (result == LocationTrackingStartResult.deniedForever ||
        result == LocationTrackingStartResult.approximateOnly) {
      final msg = result == LocationTrackingStartResult.approximateOnly
          ? 'A operação exige localização precisa. Ajuste a permissão nas configurações.'
          : 'Permissão bloqueada. Abra as configurações para permitir a localização.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    }
  }

  /// Abre uma tela empilhada (voltar previsível) e recarrega os dados se
  /// ela sinalizou alteração (pop(context, true)).
  Future<void> _abrirTela(Widget tela) async {
    final alterou = await Navigator.of(context)
        .push(MaterialPageRoute(builder: (_) => tela));
    if (alterou == true && context.mounted) {
      context.read<FinanceProvider>().loadData();
    }
  }

  /// Navegação a partir da página "Mais": abre a tela empilhada por cima
  /// (voltar retorna ao Mais, que continua selecionado na barra).
  Future<void> _navegarPara(Widget tela) => _abrirTela(tela);

  /// Abre uma tela de lançamento (Despesa/Abastecimento/Vale) garantindo que o
  /// frete ativo já esteja resolvido. Usa o helper compartilhado SeletorFrete
  /// para lidar com 0/1/2+ fretes ativos, igual à Home.
  Future<void> _novoLancamentoComFrete(
    Widget Function(String? freteId) builder,
  ) async {
    final finance = context.read<FinanceProvider>();
    // Recarrega dados se o frete ativo ainda não foi carregado
    if (finance.fretesAtivos.isEmpty) {
      await finance.loadData();
    }
    if (!mounted) return;
    final freteId = await SeletorFrete.resolver(
      context,
      finance.fretesAtivos,
      onIniciarFrete: !context.read<AuthProvider>().isAutonomo
          ? null
          : () async {
        final criou = await Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const AddFreteScreen()),
        );
        if (criou == true && context.mounted) finance.loadData();
      },
    );
    if (freteId == null || !mounted) return;
    await _abrirTela(builder(freteId));
  }

  /// Ação central "Novo": folha inferior com os lançamentos, respeitando
  /// permissão, plano bloqueado e perfil (vale só para vinculado e
  /// autônomo com administrador).
  Future<void> _abrirNovo() async {
    final auth = context.read<AuthProvider>();
    final finance = context.read<FinanceProvider>();
    // Vinculado não lança viagem: Novo Frete é só do autônomo.
    final podeFrete = auth.isAutonomo &&
        Config.canCreateFreight &&
        !finance.planoBloqueado &&
        auth.can('freight.create');
    final podeLancamento = !finance.planoBloqueado;

    final escolha = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 4, 20, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  'Novo lançamento',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                ),
              ),
            ),
            if (auth.isAutonomo)
              ListTile(
                leading: const Icon(Icons.local_shipping_outlined),
                title: const Text('Novo Frete'),
                enabled: podeFrete,
                onTap: podeFrete
                    ? () => Navigator.pop(context, 'add_frete')
                    : null,
              ),
            ListTile(
              leading: const Icon(Icons.receipt_outlined),
              title: const Text('Nova Despesa'),
              enabled: podeLancamento,
              onTap: podeLancamento
                  ? () => Navigator.pop(context, 'add_despesa')
                  : null,
            ),
            ListTile(
              leading: const Icon(Icons.local_gas_station_outlined),
              title: const Text('Novo Abastecimento'),
              enabled: podeLancamento,
              onTap: podeLancamento
                  ? () => Navigator.pop(context, 'add_abastecimento')
                  : null,
            ),
            // Vale: oculto para o autônomo puro (ele não pega vale); aparece
            // para o vinculado e para o autônomo com administrador.
            if (auth.podeVale)
              ListTile(
                leading: const Icon(Icons.payments_outlined),
                title: const Text('Novo Vale'),
                enabled: podeLancamento,
                onTap: podeLancamento
                    ? () => Navigator.pop(context, 'add_vale')
                    : null,
              ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );

    if (escolha == null || !mounted) return;
    AppLogger.action('menu_nav', params: {'destino': escolha});
    switch (escolha) {
      case 'add_frete':
        await _abrirTela(const AddFreteScreen());
      case 'add_despesa':
        await _novoLancamentoComFrete(
            (freteId) => AddDespesaScreen(freteId: freteId));
      case 'add_abastecimento':
        await _novoLancamentoComFrete(
            (freteId) => AddAbastecimentoScreen(freteId: freteId));
      case 'add_vale':
        await _novoLancamentoComFrete(
            (freteId) => AddValeScreen(freteId: freteId));
    }
  }

  /// Página "Mais" (aba 5 da barra inferior): reúne TODOS os destinos
  /// que antes viviam na barra lateral — nenhum destino some. Histórico,
  /// Notificações e Ajuda e suporte trocam de aba; os demais abrem telas
  /// empilhadas por cima do Mais.
  Widget _paginaMais(
    AuthProvider auth, {
    required String inicial,
  }) {
    // Lista rolável: com todos os destinos preservados, uma coluna
    // fixa estouraria em tela pequena e esconderia o Sair no fim.
    return ListView(
      padding: EdgeInsets.zero,
      children: [
        // Cabeçalho da página Mais: foto (ou inicial) e nome do
        // motorista, no verde-sálvia das barras do app.
        Container(
          color: AppTokens.superficieEscura,
          padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
          child: Row(
            children: [
              CircleAvatar(
                radius: 28,
                backgroundColor: AppTokens.primario,
                backgroundImage: auth.fotoUrl.isNotEmpty
                    ? NetworkImage(auth.fotoUrl)
                    : null,
                child: auth.fotoUrl.isEmpty
                    ? Text(inicial,
                        style: const TextStyle(
                            color: Colors.white, fontSize: 22))
                    : null,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      auth.nome,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 17,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const SizedBox(height: 2),
                    const Text(
                      'Matopiba Log',
                      style: TextStyle(color: Colors.white70),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        const _TituloSecaoMais('Minha conta'),
        ListTile(
          leading: const Icon(Icons.history),
          title: Text('Histórico de ${auth.isAutonomo ? 'Fretes' : 'Viagens'}'),
          onTap: () => _onDestino(DestinoApp.historico),
        ),
        // Dispatch V1: ofertas de viagem recebidas (aceitar/recusar). Aparece para
        // qualquer motorista — se a empresa não tiver habilitado campanhas de
        // escoamento (entitlement operation_campaign), a tela só mostra vazio.
        ListTile(
          leading: const Icon(Icons.local_shipping_outlined),
          title: const Text('Ofertas de viagem'),
          onTap: () {
            AppLogger.action('menu_nav',
                params: {'destino': 'dispatch_ofertas'});
            _navegarPara(const DispatchOfertasScreen());
          },
        ),
        // Faturas só para AUTÔNOMO (dono do próprio negócio). Motorista
        // vinculado não vê a cobrança da transportadora (o backend também
        // barra com 403). A tela é somente leitura.
        if (auth.isAutonomo)
          ListTile(
            leading: const Icon(Icons.receipt_long_outlined),
            title: const Text('Minhas Faturas'),
            onTap: () {
              AppLogger.action('menu_nav',
                  params: {'destino': 'minhas_faturas'});
              _navegarPara(const MinhasFaturasScreen());
            },
          ),
        ListTile(
          leading: const Icon(Icons.notifications_outlined),
          title: const Text('Notificações'),
          trailing: _naoLidas > 0
              ? Badge(
                  label: Text(_naoLidas > 99 ? '99+' : '$_naoLidas'))
              : null,
          onTap: () => _onDestino(DestinoApp.avisos),
        ),
        ListTile(
          leading: const Icon(Icons.support_agent_outlined),
          title: const Text('Ajuda e suporte'),
          trailing: _suporteAguardando > 0
              ? Badge(
                  label: Text(
                    _suporteAguardando > 99
                        ? '99+'
                        : '$_suporteAguardando',
                  ),
                )
              : null,
          onTap: () => _onDestino(DestinoApp.suporte),
        ),
        // Assistente por voz (estrutura IA 2026-12-15): entrada no
        // Mais junto à Ajuda e suporte, sem tirar nenhum destino nem
        // mexer na barra Início/Histórico/Novo/Minha viagem/Mais.
        // Com o gate fechado a tela mostra "em preparação" e não
        // pede microfone nem grava áudio.
        ListTile(
          leading: const Icon(Icons.mic_none_outlined),
          title: const Text('Assistente por voz'),
          subtitle: const Text('Falar com o assistente'),
          onTap: () {
            AppLogger.action('menu_nav',
                params: {'destino': 'assistente_ia'});
            _navegarPara(const AssistenteIaScreen());
          },
        ),
        const _TituloSecaoMais('Perfil e configurações'),
        ListTile(
          leading: const Icon(Icons.person_outline),
          title: const Text('Perfil'),
          onTap: () {
            AppLogger.action('menu_nav', params: {'destino': 'perfil'});
            _navegarPara(const PerfilScreen());
          },
        ),
        // Situação comercial (plano, trial, contrato) — 3A-1. Sempre acessível,
        // inclusive quando a operação está bloqueada, para orientar a assinatura.
        ListTile(
          leading: const Icon(Icons.workspace_premium_outlined),
          title: const Text('Minha conta'),
          onTap: () {
            AppLogger.action('menu_nav',
                params: {'destino': 'situacao_comercial'});
            _navegarPara(const SituacaoComercialScreen());
          },
        ),
        // Configurações: toque/volume da chamada, aparência
        // Claro/Escuro (saiu daqui para a página própria),
        // localização, bateria e diagnóstico, num lugar só.
        ListTile(
          leading: const Icon(Icons.settings_outlined),
          title: const Text('Configurações'),
          subtitle: const Text('Toque da chamada, aparência e mais'),
          onTap: () {
            AppLogger.action('menu_nav', params: {'destino': 'configuracoes'});
            _navegarPara(const ConfiguracoesScreen());
          },
        ),
        const Divider(),
        ListTile(
          leading: const Icon(Icons.logout, color: Colors.red),
          title: const Text('Sair', style: TextStyle(color: Colors.red)),
          onTap: () async {
            final confirmar = await showDialog<bool>(
              context: context,
              builder: (context) => AlertDialog(
                title: const Text('Sair do app?'),
                content: const Text(
                  'Você precisará entrar novamente com seu e-mail e senha.',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(context, false),
                    child: const Text('Continuar no app'),
                  ),
                  ElevatedButton(
                    onPressed: () => Navigator.pop(context, true),
                    child: const Text('Sair'),
                  ),
                ],
              ),
            );
            if (confirmar == true) {
              AppLogger.action('logout_menu');
              auth.logout();
            }
          },
        ),
        const SizedBox(height: 16),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    context.watch<FinanceProvider>(); // rebuild ao mudar plano/saldo
    final inicial = auth.nome.isNotEmpty ? auth.nome[0].toUpperCase() : 'M';

    // Voltar do sistema fora do Início retorna ao Início (padrão familiar),
    // sem fechar o app nem perder o estado das abas.
    return PopScope(
      canPop: _aba == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _selecionarAba(0);
      },
      child: Scaffold(
        // Histórico, Minha viagem, Avisos e Suporte têm barra própria;
        // no Início e no Mais, a barra do shell — sem botão de menu
        // (automaticallyImplyLeading: false): não há barra lateral.
        appBar: _aba == 0
            ? AppBar(
                automaticallyImplyLeading: false,
                title: Row(
                  children: [
                    CircleAvatar(
                      radius: 18,
                      backgroundColor: AppTokens.primario,
                      backgroundImage: auth.fotoUrl.isNotEmpty
                          ? NetworkImage(auth.fotoUrl)
                          : null,
                      child: auth.fotoUrl.isEmpty
                          ? Text(inicial,
                              style: const TextStyle(
                                  color: Colors.white, fontSize: 16))
                          : null,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(auth.nome, overflow: TextOverflow.ellipsis),
                    ),
                  ],
                ),
                actions: [
                  IconButton(
                    tooltip: 'Notificações',
                    onPressed: () => _onDestino(DestinoApp.avisos),
                    iconSize: 30,
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    icon: Badge(
                      isLabelVisible: _naoLidas > 0,
                      backgroundColor: AppTokens.erro,
                      textColor: Colors.white,
                      label: Text(
                        _naoLidas > 99 ? '99+' : '$_naoLidas',
                        style: const TextStyle(
                            fontSize: 12, fontWeight: FontWeight.bold),
                      ),
                      child: const Icon(Icons.notifications),
                    ),
                  ),
                  const SizedBox(width: 8),
                ],
              )
            : _aba == 5
                ? AppBar(
                    automaticallyImplyLeading: false,
                    title: const Text('Mais'),
                  )
                : null,
        body: IndexedStack(
          index: _aba,
          children: [
            const HomeScreen(),
            if (_abasVisitadas.contains(1))
              const HistoricoScreen()
            else
              const SizedBox.shrink(),
            if (_abasVisitadas.contains(2))
              const MinhaViagemScreen()
            else
              const SizedBox.shrink(),
            if (_abasVisitadas.contains(3))
              const NotificacoesScreen()
            else
              const SizedBox.shrink(),
            if (_abasVisitadas.contains(4))
              const SuporteScreen()
            else
              const SizedBox.shrink(),
            if (_abasVisitadas.contains(5))
              _paginaMais(auth, inicial: inicial)
            else
              const SizedBox.shrink(),
          ],
        ),
        bottomNavigationBar: MenuInferiorFlutuante(
          // Avisos (3) e Suporte (4) não têm item próprio na barra:
          // nenhum destino fica selecionado enquanto eles estão abertos.
          destinoAtual: switch (_aba) {
            0 => DestinoApp.inicio,
            1 => DestinoApp.historico,
            2 => DestinoApp.minhaViagem,
            5 => DestinoApp.mais,
            _ => null,
          },
          pendencias: _suporteAguardando,
          avisosNaoLidos: _naoLidas,
          onDestino: _onDestino,
          onAcaoCentral: _abrirNovo,
        ),
      ),
    );
  }
}

/// Título de seção da página "Mais": agrupa sem esconder nenhum destino.
class _TituloSecaoMais extends StatelessWidget {
  const _TituloSecaoMais(this.texto);

  final String texto;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
      child: Text(
        texto.toUpperCase(),
        style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: Theme.of(context).colorScheme.primary,
              fontWeight: FontWeight.bold,
              letterSpacing: 0.8,
            ),
      ),
    );
  }
}
