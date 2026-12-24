import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/screens/confirmacao_otp_screen.dart';

void main() {
  testWidgets('OTP limpo: 8 caixas (código 6-8), e-mail e reenvio com contagem', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: ConfirmacaoOtpScreen(email: 'a@b.com')));
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.text('Confirme seu e-mail'), findsOneWidget);
    expect(find.textContaining('a@b.com'), findsOneWidget);
    expect(find.byType(TextField), findsNWidgets(8));
    expect(find.textContaining('6 números'), findsNothing);
    expect(find.textContaining('Reenviar código em'), findsOneWidget);
    // Colar código de 8 dígitos distribui nas 8 caixas.
    await tester.enterText(find.byType(TextField).first, '12345678');
    await tester.pump();
    expect(find.text('Confirmar código'), findsOneWidget);
    final campos = tester.widgetList<TextField>(find.byType(TextField)).toList();
    expect(campos.map((c) => c.controller!.text).join(), '12345678');
  });
}
