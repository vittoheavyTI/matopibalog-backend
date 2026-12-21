import 'package:flutter/services.dart';

/// Força e-mail sempre em minúsculas enquanto digita.
///
/// `textCapitalization: TextCapitalization.none` sozinho não bastou no
/// aparelho: ao sair do campo do código da empresa (que usa
/// TextCapitalization.characters = tudo maiúsculo), o teclado do Android
/// mantinha o caps ligado e o e-mail saía todo em maiúsculas. Este
/// formatador converte cada letra digitada/colada para minúscula,
/// independente do estado do teclado.
final TextInputFormatter emailMinusculasFormatter =
    TextInputFormatter.withFunction((oldValue, newValue) {
  final texto = newValue.text.toLowerCase();
  if (texto == newValue.text) return newValue;
  return newValue.copyWith(
    text: texto,
    selection: TextSelection.collapsed(
      offset: newValue.selection.baseOffset.clamp(0, texto.length),
    ),
    composing: TextRange.empty,
  );
});
