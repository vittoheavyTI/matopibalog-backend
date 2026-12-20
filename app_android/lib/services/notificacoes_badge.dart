import 'package:flutter/foundation.dart';

/// Contador compartilhado de notificações não lidas (badge da barra
/// superior e do menu). Qualquer tela que marque itens como lidos
/// atualiza aqui e o badge zera/atualiza na hora, sem pull-to-refresh.
class NotificacoesBadge {
  NotificacoesBadge._();
  static final ValueNotifier<int> naoLidas = ValueNotifier<int>(0);
  static void definir(int valor) => naoLidas.value = valor < 0 ? 0 : valor;
  static void decrementar() => definir(naoLidas.value - 1);
  static void zerar() => definir(0);
}
