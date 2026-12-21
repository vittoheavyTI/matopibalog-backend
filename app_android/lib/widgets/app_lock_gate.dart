import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../providers/finance_provider.dart';
import '../services/app_lock_service.dart';
import '../services/location_tracking_service.dart';
import '../theme/app_tokens.dart';

/// Trava o app após inatividade configurada. Nunca trava com viagem ativa
/// (online ou offline): operação e segurança da viagem vêm primeiro.
/// Rotas abertas pelo push (chamada de frete) nascem no Navigator acima
/// desta camada, então a chamada continua aparecendo e tocando.
class AppLockGate extends StatefulWidget {
  const AppLockGate({super.key, required this.child});

  final Widget child;

  @override
  State<AppLockGate> createState() => _AppLockGateState();
}

class _AppLockGateState extends State<AppLockGate>
    with WidgetsBindingObserver {
  Timer? _timer;
  DateTime _ultimaAtividade = DateTime.now();
  DateTime? _foiParaSegundoPlano;
  int _minutos = AppLockService.padraoMinutos;
  bool _bloqueado = false;
  bool _biometriaDisponivel = false;
  bool _temPin = false;
  bool _tentandoBiometria = false;
  bool _biometriaAutomaticaTentada = false;
  DateTime? _ultimaTentativaBiometria;
  String _erro = '';
  final _pinCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _carregar();
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => _avaliar());
  }

  Future<void> _carregar() async {
    final minutos = await AppLockService.minutos();
    final biometria = await AppLockService.biometriaDisponivel();
    final temPin = await AppLockService.temPin();
    final ultima = await AppLockService.ultimaAtividade();
    if (!mounted) return;
    setState(() {
      _minutos = minutos;
      _biometriaDisponivel = biometria;
      _temPin = temPin;
      // Abertura pelo ícone após o período (inclusive com o processo
      // encerrado): já nasce bloqueado e pede a biometria direto.
      if (!_bloqueado &&
          (biometria || temPin) &&
          ultima != null &&
          AppLockService.deveBloquear(
            minutosConfigurados: minutos,
            inatividade: DateTime.now().difference(ultima),
            viagemAtiva: _viagemAtiva,
          )) {
        _bloqueado = true;
        _biometriaAutomaticaTentada = false;
      }
    });
    if (ultima == null) {
      AppLockService.registrarUltimaAtividade(DateTime.now());
    }
    _talvezBiometriaAutomatica();
  }

  /// Ao abrir/voltar ao app já bloqueado, pede a biometria direto, sem
  /// exigir toque em botão. Uma vez por episódio de bloqueio/retorno:
  /// se cancelar ou falhar, o botão continua como alternativa manual
  /// (sem loop de prompts).
  void _talvezBiometriaAutomatica() {
    if (!_bloqueado || !_biometriaDisponivel) return;
    if (_biometriaAutomaticaTentada || _tentandoBiometria) return;
    _biometriaAutomaticaTentada = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _bloqueado) _usarBiometria();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _pinCtrl.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  bool get _viagemAtiva {
    if (LocationTrackingService.snapshot.value.activeTrips > 0) return true;
    try {
      return context.read<FinanceProvider>().freteAtivo != null;
    } catch (_) {
      return false;
    }
  }

  void _registrarAtividade() {
    if (_bloqueado) return;
    _ultimaAtividade = DateTime.now();
  }

  void _avaliar() {
    if (_bloqueado || !mounted) return;
    // Sem biometria nem senha do app, não trava: não existe como sair.
    if (!_biometriaDisponivel && !_temPin) return;
    final inatividade = DateTime.now().difference(_ultimaAtividade);
    if (AppLockService.deveBloquear(
      minutosConfigurados: _minutos,
      inatividade: inatividade,
      viagemAtiva: _viagemAtiva,
    )) {
      setState(() {
        _bloqueado = true;
        _erro = '';
        _biometriaAutomaticaTentada = false;
      });
      _carregar();
      _talvezBiometriaAutomatica();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _foiParaSegundoPlano = DateTime.now();
      if (!_bloqueado) {
        AppLockService.registrarUltimaAtividade(_foiParaSegundoPlano!);
      }
    }
    if (state == AppLifecycleState.resumed) {
      final saiu = _foiParaSegundoPlano;
      _foiParaSegundoPlano = null;
      // Retorno do prompt de biometria (cancelado/falho) também gera
      // resumed: não reabrir o prompt em loop logo após uma tentativa.
      final ultima = _ultimaTentativaBiometria;
      final retornoDoPrompt = _tentandoBiometria ||
          (ultima != null &&
              DateTime.now().difference(ultima) < const Duration(seconds: 3));
      if (!retornoDoPrompt) _biometriaAutomaticaTentada = false;
      _carregar();
      if (_bloqueado) _talvezBiometriaAutomatica();
      if (saiu != null && !_bloqueado) {
        // Tempo em segundo plano conta como inatividade.
        _ultimaAtividade = saiu;
        _avaliar();
      }
    }
  }

  void _desbloquear() {
    if (!mounted) return;
    setState(() {
      _bloqueado = false;
      _biometriaAutomaticaTentada = false;
      _erro = '';
      _pinCtrl.clear();
      _ultimaAtividade = DateTime.now();
    });
    AppLockService.registrarUltimaAtividade(DateTime.now());
  }

  Future<void> _usarBiometria() async {
    if (_tentandoBiometria) return;
    setState(() => _tentandoBiometria = true);
    final ok = await AppLockService.desbloquearComBiometria();
    _ultimaTentativaBiometria = DateTime.now();
    if (!mounted) return;
    setState(() => _tentandoBiometria = false);
    if (ok) {
      _desbloquear();
    } else {
      setState(() => _erro = 'Biometria não reconhecida. Tente de novo ou use a senha do app.');
    }
  }

  Future<void> _usarPin() async {
    final ok = await AppLockService.conferirPin(_pinCtrl.text);
    if (!mounted) return;
    if (ok) {
      _desbloquear();
    } else {
      setState(() => _erro = 'Senha do app incorreta.');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (_) => _registrarAtividade(),
      onPointerMove: (_) => _registrarAtividade(),
      child: Stack(
        children: [
          widget.child,
          if (_bloqueado)
            Positioned.fill(
              child: Material(
                color: AppTokens.fundo,
                child: SafeArea(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const SizedBox(height: 48),
                        const Icon(Icons.lock_outline, size: 56),
                        const SizedBox(height: 16),
                        const Text(
                          'App bloqueado por inatividade',
                          textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                        ),
                        const SizedBox(height: 8),
                        const Text(
                          'Desbloqueie com biometria ou com a senha do app. '
                          'Com viagem ativa, o app não bloqueia.',
                          textAlign: TextAlign.center,
                        ),
                        const SizedBox(height: 24),
                        if (_erro.isNotEmpty) ...[
                          Text(_erro, textAlign: TextAlign.center,
                              style: const TextStyle(color: Colors.red)),
                          const SizedBox(height: 12),
                        ],
                        if (_biometriaDisponivel)
                          ElevatedButton.icon(
                            onPressed: _tentandoBiometria ? null : _usarBiometria,
                            icon: const Icon(Icons.fingerprint),
                            label: Text(_tentandoBiometria
                                ? 'Aguardando biometria...'
                                : 'Desbloquear com biometria'),
                          ),
                        if (_temPin) ...[
                          const SizedBox(height: 16),
                          TextField(
                            controller: _pinCtrl,
                            obscureText: true,
                            keyboardType: TextInputType.number,
                            maxLength: 6,
                            decoration: const InputDecoration(
                              labelText: 'Senha do app',
                              hintText: '4 a 6 números',
                              border: OutlineInputBorder(),
                              counterText: '',
                            ),
                            onSubmitted: (_) => _usarPin(),
                          ),
                          const SizedBox(height: 12),
                          OutlinedButton(
                            onPressed: _usarPin,
                            child: const Text('Desbloquear com senha do app'),
                          ),
                        ],
                        if (!_biometriaDisponivel && !_temPin)
                          const Text(
                            'Nenhuma biometria ou senha do app configurada neste aparelho. '
                            'Feche e abra o app para entrar novamente e configure em Configurações.',
                            textAlign: TextAlign.center,
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
