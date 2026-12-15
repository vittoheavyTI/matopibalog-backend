import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/models/plano_publico.dart';

void main() {
  const solo = PlanoPublico(
    id: 'solo',
    nome: 'Autônomo Solo',
    descricao: 'Para o caminhoneiro autônomo.',
    precoMensal: 99.90,
    limiteMotoristas: 1,
    diasTrial: 7,
    recursos: ['App do motorista'],
    comAdministrador: false,
  );
  const comAdmin = PlanoPublico(
    id: 'admin',
    nome: 'Autônomo + Admin',
    descricao: 'Autônomo com um administrador acompanhando a operação.',
    precoMensal: 149.90,
    limiteMotoristas: 1,
    diasTrial: 7,
    recursos: ['Administrador no painel web'],
    comAdministrador: true,
  );

  test('autônomo puro vê somente o plano sem administrador', () {
    final planos = filtrarPlanosParaTipoConta(
      [solo, comAdmin],
      comAdministrador: false,
    );
    expect(planos.map((plano) => plano.id), ['solo']);
  });

  test('autônomo com administrador vê somente o plano com administrador', () {
    final planos = filtrarPlanosParaTipoConta(
      [solo, comAdmin],
      comAdministrador: true,
    );
    expect(planos.map((plano) => plano.id), ['admin']);
  });

  test('cache antigo sem com_administrador deriva pelo nome e recursos', () {
    final soloLegado = PlanoPublico.fromJson({
      'id': 'solo',
      'nome': 'Autônomo Solo',
      'preco_mensal': 99.90,
      'recursos': ['App do motorista'],
    });
    final adminLegado = PlanoPublico.fromJson({
      'id': 'admin',
      'nome': 'Autônomo + Admin',
      'preco_mensal': 149.90,
      'recursos': ['Administrador no painel web'],
    });

    expect(soloLegado.ehComAdministrador, isFalse);
    expect(adminLegado.ehComAdministrador, isTrue);
  });
}
