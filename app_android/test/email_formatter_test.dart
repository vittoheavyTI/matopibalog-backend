import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/utils/email_formatter.dart';

void main() {
  TextEditingValue aplicar(String texto) => emailMinusculasFormatter.formatEditUpdate(
        const TextEditingValue(),
        TextEditingValue(
          text: texto,
          selection: TextSelection.collapsed(offset: texto.length),
        ),
      );

  test('e-mail digitado em maiúsculas vira minúsculas', () {
    expect(aplicar('MOTORISTA@EMPRESA.COM.BR').text,
        'motorista@empresa.com.br');
  });

  test('e-mail misto vira minúsculas e mantém cursor no fim', () {
    final r = aplicar('Joao.Silva@Gmail.com');
    expect(r.text, 'joao.silva@gmail.com');
    expect(r.selection.baseOffset, r.text.length);
  });

  test('e-mail já minúsculo não muda', () {
    expect(aplicar('a@b.com').text, 'a@b.com');
  });
}
