import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Bloqueio do app por inatividade (configurável em Configurações).
/// Desbloqueio por biometria do aparelho (digital/facial, conforme o
/// hardware) ou senha do app (PIN local, funciona offline). A senha da
/// conta não é salva nem usada aqui.
class AppLockService {
  AppLockService._();

  static const opcoesMinutos = <int>[0, 5, 15, 30, 60];
  static const padraoMinutos = 15;
  static const _minutosKey = 'app_lock_minutos';
  static const _pinHashKey = 'app_lock_pin_hash';
  static const _pinSaltKey = 'app_lock_pin_salt';
  static const _ultimaAtividadeKey = 'app_lock_ultima_atividade_ms';
  static const _secure = FlutterSecureStorage();
  static final LocalAuthentication _localAuth = LocalAuthentication();

  static Future<int> minutos() async {
    final prefs = await SharedPreferences.getInstance();
    final valor = prefs.getInt(_minutosKey) ?? padraoMinutos;
    return opcoesMinutos.contains(valor) ? valor : padraoMinutos;
  }

  static Future<void> definirMinutos(int minutos) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(
      _minutosKey,
      opcoesMinutos.contains(minutos) ? minutos : padraoMinutos,
    );
  }

  /// Última atividade persistida: a trava vale mesmo se o sistema
  /// encerrar o processo em segundo plano (abrir pelo ícone após o
  /// período pede biometria direto).
  static Future<void> registrarUltimaAtividade(DateTime quando) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(
        _ultimaAtividadeKey, quando.millisecondsSinceEpoch);
  }

  static Future<DateTime?> ultimaAtividade() async {
    final prefs = await SharedPreferences.getInstance();
    final ms = prefs.getInt(_ultimaAtividadeKey);
    return ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms);
  }

  static bool deveBloquear({
    required int minutosConfigurados,
    required Duration inatividade,
    required bool viagemAtiva,
  }) {
    if (viagemAtiva) return false;
    if (minutosConfigurados <= 0) return false;
    return inatividade >= Duration(minutes: minutosConfigurados);
  }

  static Future<bool> biometriaDisponivel() async {
    try {
      if (!await _localAuth.isDeviceSupported()) return false;
      if (!await _localAuth.canCheckBiometrics) return false;
      final tipos = await _localAuth.getAvailableBiometrics();
      return tipos.isNotEmpty;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> desbloquearComBiometria() async {
    try {
      return await _localAuth.authenticate(
        localizedReason: 'Desbloqueie o Matopiba Log para continuar',
        options: const AuthenticationOptions(
          biometricOnly: true,
          stickyAuth: true,
          useErrorDialogs: true,
        ),
      );
    } catch (_) {
      return false;
    }
  }

  static String _hash(String pin, String salt) =>
      sha256.convert(utf8.encode('$salt:$pin')).toString();

  static Future<bool> temPin() async =>
      (await _secure.read(key: _pinHashKey))?.isNotEmpty == true;

  static Future<void> definirPin(String pin) async {
    final limpo = pin.replaceAll(RegExp(r'\D'), '');
    if (limpo.length < 4 || limpo.length > 6) {
      throw ArgumentError('A senha do app deve ter de 4 a 6 números.');
    }
    final aleatorio = Random.secure();
    final salt = base64UrlEncode(
      List<int>.generate(16, (_) => aleatorio.nextInt(256)),
    );
    await _secure.write(key: _pinSaltKey, value: salt);
    await _secure.write(key: _pinHashKey, value: _hash(limpo, salt));
  }

  static Future<bool> conferirPin(String pin) async {
    final salt = await _secure.read(key: _pinSaltKey);
    final esperado = await _secure.read(key: _pinHashKey);
    if (salt == null || esperado == null) return false;
    return _hash(pin.replaceAll(RegExp(r'\D'), ''), salt) == esperado;
  }
}
