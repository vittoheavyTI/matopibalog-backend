import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/api_service.dart';

/// Confirmação de e-mail por código (vinculado e autônomo). O tamanho do
/// OTP é configuração do Supabase (6-8 dígitos; produção hoje emite 8):
/// 8 caixas, botão libera a partir de 6 e o envio automático só acontece
/// ao completar 8 ou ao colar o código inteiro — nunca nos 6 primeiros
/// dígitos de um código maior.
/// Visual limpo e animado, implementação própria: caixas que crescem ao
/// focar, avanço automático, colar código, tremor no erro e reenvio com
/// contagem regressiva.
class ConfirmacaoOtpScreen extends StatefulWidget {
  const ConfirmacaoOtpScreen({
    super.key,
    required this.email,
    this.titulo = 'Confirme seu e-mail',
    this.onConfirmado,
  });

  final String email;
  final String titulo;
  final VoidCallback? onConfirmado;

  @override
  State<ConfirmacaoOtpScreen> createState() => _ConfirmacaoOtpScreenState();
}

class _ConfirmacaoOtpScreenState extends State<ConfirmacaoOtpScreen>
    with SingleTickerProviderStateMixin {
  static const _verde = Color(0xFF175C3A);
  static const _areia = Color(0xFFF6F1E3);

  static const _minDigitos = 6;
  static const _maxDigitos = 8;

  final _controllers = List.generate(_maxDigitos, (_) => TextEditingController());
  final _focos = List.generate(_maxDigitos, (_) => FocusNode());
  late final AnimationController _tremor = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 420),
  );
  Timer? _timer;
  int _reenvioEm = 60;
  bool _verificando = false;
  bool _reenviando = false;
  String _erro = '';

  String get _codigo => _controllers.map((c) => c.text).join();

  /// Válido para enviar: 6-8 dígitos preenchidos em sequência, sem buraco.
  bool get _codigoCompleto {
    final n = _codigo.length;
    if (n < _minDigitos || n > _maxDigitos) return false;
    for (var i = 0; i < _maxDigitos; i++) {
      if ((_controllers[i].text.isNotEmpty) != (i < n)) return false;
    }
    return true;
  }

  @override
  void initState() {
    super.initState();
    _iniciarContagem();
    WidgetsBinding.instance.addPostFrameCallback((_) => _focos.first.requestFocus());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _tremor.dispose();
    for (final c in _controllers) {
      c.dispose();
    }
    for (final f in _focos) {
      f.dispose();
    }
    super.dispose();
  }

  void _iniciarContagem() {
    _timer?.cancel();
    setState(() => _reenvioEm = 60);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      if (_reenvioEm <= 1) {
        t.cancel();
        setState(() => _reenvioEm = 0);
      } else {
        setState(() => _reenvioEm--);
      }
    });
  }

  void _aoDigitar(int i, String valor) {
    final digitos = valor.replaceAll(RegExp(r'\D'), '');
    setState(() => _erro = '');
    var coladoCompleto = false;
    if (digitos.length > 1) {
      // Colar o código inteiro distribui nas caixas (6-8 dígitos).
      final colado = digitos.length > _maxDigitos ? digitos.substring(0, _maxDigitos) : digitos;
      for (var j = 0; j < _maxDigitos; j++) {
        _controllers[j].text = j < colado.length ? colado[j] : '';
      }
      final ultimo = colado.length.clamp(0, _maxDigitos) - 1;
      _focos[ultimo < 0 ? 0 : ultimo].requestFocus();
      coladoCompleto = colado.length >= _minDigitos;
    } else {
      _controllers[i].text = digitos;
      if (digitos.isNotEmpty && i < _maxDigitos - 1) _focos[i + 1].requestFocus();
    }
    setState(() {});
    // Automático só no máximo (8) ou no código colado inteiro: parar nos
    // 6 primeiros dígitos enviaria um código truncado quando ele tem 8.
    if (_codigoCompleto && (_codigo.length == _maxDigitos || coladoCompleto)) {
      _confirmar();
    }
  }

  Future<void> _confirmar() async {
    if (_verificando || !_codigoCompleto) return;
    setState(() {
      _verificando = true;
      _erro = '';
    });
    final r = await ApiService.verificarCodigoConfirmacao(widget.email, _codigo);
    if (!mounted) return;
    setState(() => _verificando = false);
    if (r['ok'] == true) {
      HapticFeedback.mediumImpact();
      widget.onConfirmado?.call();
      Navigator.pop(context, true);
      return;
    }
    HapticFeedback.heavyImpact();
    _tremor.forward(from: 0);
    setState(() => _erro = r['message']?.toString() ?? 'Código inválido ou expirado.');
  }

  Future<void> _reenviar() async {
    if (_reenvioEm > 0 || _reenviando) return;
    setState(() => _reenviando = true);
    final ok = await ApiService.enviarCodigoConfirmacao(widget.email);
    if (!mounted) return;
    setState(() => _reenviando = false);
    if (ok) {
      _iniciarContagem();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Enviamos um novo código para seu e-mail.')),
      );
    } else {
      setState(() => _erro = 'Não foi possível reenviar agora. Tente novamente.');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: _areia,
      appBar: AppBar(backgroundColor: Colors.transparent, elevation: 0),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 430),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TweenAnimationBuilder<double>(
                    tween: Tween(begin: 0.7, end: 1),
                    duration: const Duration(milliseconds: 550),
                    curve: Curves.easeOutBack,
                    builder: (_, escala, filho) => Transform.scale(scale: escala, child: filho),
                    child: Container(
                      width: 76,
                      height: 76,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: _verde,
                        borderRadius: BorderRadius.circular(24),
                        boxShadow: const [
                          BoxShadow(color: Color(0x33175C3A), blurRadius: 24, offset: Offset(0, 10)),
                        ],
                      ),
                      child: const Icon(Icons.mark_email_read_outlined, color: Colors.white, size: 38),
                    ),
                  ),
                  const SizedBox(height: 26),
                  Text(
                    widget.titulo,
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 27, fontWeight: FontWeight.w800, color: Color(0xFF24352A)),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    'Digite o código enviado para\n${widget.email}',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 15.5, height: 1.45, color: Color(0xFF5B6B5E)),
                  ),
                  const SizedBox(height: 34),
                  AnimatedBuilder(
                    animation: _tremor,
                    builder: (_, filho) {
                      final t = _tremor.value;
                      final dx = t == 0 ? 0.0 : (1 - t) * 10 * (t * 24 % 2 < 1 ? 1 : -1);
                      return Transform.translate(offset: Offset(dx, 0), child: filho);
                    },
                    child: Row(
                      children: [
                        for (var i = 0; i < _maxDigitos; i++) ...[
                          if (i > 0) const SizedBox(width: 6),
                          Expanded(child: _caixa(i)),
                        ],
                      ],
                    ),
                  ),
                  AnimatedSize(
                    duration: const Duration(milliseconds: 220),
                    child: _erro.isEmpty
                        ? const SizedBox(height: 18)
                        : Padding(
                            padding: const EdgeInsets.only(top: 14),
                            child: Text(
                              _erro,
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Color(0xFFB3261E), fontWeight: FontWeight.w600),
                            ),
                          ),
                  ),
                  const SizedBox(height: 14),
                  SizedBox(
                    height: 54,
                    child: FilledButton(
                      onPressed: _codigoCompleto && !_verificando ? _confirmar : null,
                      style: FilledButton.styleFrom(
                        backgroundColor: _verde,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                        textStyle: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w700),
                      ),
                      child: _verificando
                          ? const SizedBox(
                              width: 22,
                              height: 22,
                              child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
                            )
                          : const Text('Confirmar código'),
                    ),
                  ),
                  const SizedBox(height: 18),
                  TextButton(
                    onPressed: _reenvioEm == 0 && !_reenviando ? _reenviar : null,
                    child: Text(
                      _reenviando
                          ? 'Reenviando…'
                          : _reenvioEm > 0
                              ? 'Reenviar código em ${_reenvioEm}s'
                              : 'Não recebi — reenviar código',
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
                    ),
                  ),
                  const Text(
                    'Confira também spam/lixo eletrônico. O código expira em poucos minutos.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12.5, color: Color(0xFF7A877C)),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _caixa(int i) {
    final preenchida = _controllers[i].text.isNotEmpty;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 180),
      curve: Curves.easeOut,
      height: 62,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(15),
        border: Border.all(
          color: _erro.isNotEmpty
              ? const Color(0xFFB3261E)
              : preenchida
                  ? _verde
                  : const Color(0xFFD8CFB8),
          width: preenchida ? 2 : 1.4,
        ),
        boxShadow: preenchida
            ? const [BoxShadow(color: Color(0x1F175C3A), blurRadius: 12, offset: Offset(0, 5))]
            : const [],
      ),
      child: TextField(
        controller: _controllers[i],
        focusNode: _focos[i],
        keyboardType: TextInputType.number,
        textAlign: TextAlign.center,
        maxLength: _maxDigitos,
        autofillHints: i == 0 ? const [AutofillHints.oneTimeCode] : null,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: Color(0xFF24352A)),
        decoration: const InputDecoration(counterText: '', border: InputBorder.none),
        onChanged: (v) => _aoDigitar(i, v),
        onTap: () => _controllers[i].selection = TextSelection(
          baseOffset: 0,
          extentOffset: _controllers[i].text.length,
        ),
      ),
    );
  }
}
