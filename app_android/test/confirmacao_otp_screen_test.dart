import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/screens/confirmacao_otp_screen.dart';

void main() {
  testWidgets('OTP limpo: 6 caixas, e-mail e reenvio com contagem', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: ConfirmacaoOtpScreen(email: 'a@b.com')));
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.text('Confirme seu e-mail'), findsOneWidget);
    expect(find.textContaining('a@b.com'), findsOneWidget);
    expect(find.byType(TextField), findsNWidgets(6));
    expect(find.textContaining('Reenviar código em'), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, '123456');
    await tester.pump();
    expect(find.text('Confirmar código'), findsOneWidget);
  });
}
