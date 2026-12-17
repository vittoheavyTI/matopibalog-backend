import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/screens/suporte_screen.dart';
import 'package:chofer_log/services/suporte_service.dart';
import 'package:chofer_log/theme/app_tokens.dart';

void main() {
  group('contrato de abertura (mesmo do painel)', () {
    test('técnico não leva gestor nem permissão', () {
      final payload = montarAberturaSuporte(
        tipo: 'problema',
        categoria: 'frete',
        urgencia: 'alta',
        assunto: ' Viagem travada ',
        descricao: 'Não consigo finalizar a viagem.',
      );
      expect(payload['parte_sistema'], 'App do Motorista');
      expect(payload['assunto'], 'Viagem travada');
      expect(payload.containsKey('gestor_id'), isFalse);
      expect(payload.containsKey('permissao_solicitada'), isFalse);
    });

    test('permissão leva gestor, permissão e justificativa', () {
      final payload = montarAberturaSuporte(
        tipo: 'acesso',
        categoria: 'outro',
        urgencia: 'normal',
        assunto: 'Acesso ao financeiro',
        descricao: 'Preciso acompanhar meus acertos.',
        permissaoSolicitada: 'ver financeiro',
        gestorId: 'gestor-1',
        justificativa: 'Conferir acertos da semana.',
      );
      expect(payload['categoria'], 'acesso');
      expect(payload['gestor_id'], 'gestor-1');
      expect(payload['permissao_solicitada'], 'ver financeiro');
    });

    test('SLA em números fechados conforme a magnitude', () {
      expect(SuporteRotulos.prazoDias(2880), 'vence em 2 dias');
      expect(SuporteRotulos.prazoDias(720), 'vence em 12 h');
      expect(SuporteRotulos.prazoDias(42), 'vence em 42 min');
      expect(SuporteRotulos.prazoDias(4147), 'vence em 2 dias e 21 h');
      expect(SuporteRotulos.prazoDias(-1440), 'vencido há 1 dia');
      expect(SuporteRotulos.prazoDias(null), '');
    });
  });

  testWidgets('Suporte Técnico lista chamados e Solicitar Suporte',
      (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(Brightness.light),
        home: SuporteScreen(
          carregarChamados: () async => [
            {
              'id': '1',
              'codigo': 'ML-1001',
              'assunto': 'Erro ao finalizar',
              'status': 'aguardando_cliente',
              'responsavel_nome': 'Analista',
              'sla': {'restante_min': 2880, 'pausado': false},
            },
          ],
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Suporte Técnico'), findsOneWidget);
    expect(find.text('Meus chamados'), findsOneWidget);
    expect(find.textContaining('ML-1001'), findsOneWidget);
    expect(find.textContaining('Aguardando você'), findsOneWidget);
    expect(find.textContaining('vence em 2 dias'), findsOneWidget);
    expect(find.text('Solicitar Suporte'), findsOneWidget);
    // Sem botão redundante fora da abertura (§44).
    expect(find.text('Solicitar permissão'), findsNothing);
  });

  testWidgets('vazio orienta a solicitar suporte', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(Brightness.light),
        home: SuporteScreen(carregarChamados: () async => []),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Nenhum chamado ainda'), findsOneWidget);
    expect(find.text('Solicitar Suporte'), findsOneWidget);
  });
}
