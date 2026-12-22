import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/theme/app_tokens.dart';

double contraste(Color a, Color b) {
  final la = a.computeLuminance(), lb = b.computeLuminance();
  final maior = la > lb ? la : lb, menor = la > lb ? lb : la;
  return (maior + 0.05) / (menor + 0.05);
}

void main() {
  test('dark: texto, secundário e primário legíveis no fundo escuro', () {
    final t = buildAppTheme(Brightness.dark);
    final fundo = t.scaffoldBackgroundColor;
    expect(contraste(t.colorScheme.onSurface, fundo), greaterThan(7));
    expect(contraste(t.colorScheme.onSurfaceVariant, fundo), greaterThan(4.5));
    expect(contraste(t.colorScheme.primary, fundo), greaterThan(4.5));
    expect(contraste(t.colorScheme.onSurface, t.colorScheme.surfaceContainerHighest), greaterThan(4.5));
  });
  test('claro preservado', () {
    final t = buildAppTheme(Brightness.light);
    expect(contraste(t.colorScheme.onSurfaceVariant, t.scaffoldBackgroundColor), greaterThan(4.5));
  });
}
