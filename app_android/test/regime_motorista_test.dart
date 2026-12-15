import 'package:flutter_test/flutter_test.dart';
import 'package:chofer_log/utils/regime_motorista.dart';

void main() {
  group('regime do motorista', () {
    test('autônomo vê tudo e lança frete', () {
      final r = regimeDoMotorista(isAutonomo: true, pagaComissao: false);
      expect(r, RegimeMotorista.autonomo);
      expect(r.podeLancarFrete, isTrue);
      expect(r.veValorFrete, isTrue);
      expect(r.palavra, 'Frete');
    });

    test('salário+comissão vê comissão, não o valor, e não lança viagem', () {
      final r = regimeDoMotorista(isAutonomo: false, pagaComissao: true);
      expect(r, RegimeMotorista.salarioComissao);
      expect(r.podeLancarFrete, isFalse);
      expect(r.veValorFrete, isFalse);
      expect(r.veComissao, isTrue);
      expect(r.palavra, 'Viagem');
    });

    test('salário fechado não vê comissão nem valor de acerto', () {
      final r = regimeDoMotorista(isAutonomo: false, pagaComissao: false);
      expect(r, RegimeMotorista.salarioFechado);
      expect(r.veComissao, isFalse);
      expect(r.veValorFrete, isFalse);
      expect(r.podeLancarFrete, isFalse);
    });

    test('paga_comissao ausente não vira salário fechado', () {
      expect(regimeDoMotorista(isAutonomo: false, pagaComissao: null),
          RegimeMotorista.salarioComissao);
    });
  });

  group('cálculo do frete', () {
    test('fixo, por km e por tonelada', () {
      expect(
          calcularValorFrete(
              modalidade: ModalidadeFrete.fixo, valorUnitario: 1500),
          1500);
      expect(
          calcularValorFrete(
              modalidade: ModalidadeFrete.porKm, valorUnitario: 6.5, km: 400),
          2600);
      expect(
          calcularValorFrete(
              modalidade: ModalidadeFrete.porTonelada,
              valorUnitario: 120,
              toneladas: 32),
          3840);
    });

    test('sem quantidade ou unitário inválido retorna null', () {
      expect(
          calcularValorFrete(
              modalidade: ModalidadeFrete.porKm, valorUnitario: 6.5),
          isNull);
      expect(
          calcularValorFrete(
              modalidade: ModalidadeFrete.fixo, valorUnitario: 0),
          isNull);
    });
  });

  test('registro offline carimba horário e localização quando há', () {
    final f = comRegistroOffline(
      {'valor': '10'},
      registradoEm: DateTime.utc(2026, 12, 15, 6),
      latitude: -12.1,
      longitude: -45.8,
    );
    expect(f['registrado_em'], '2026-12-15T06:00:00.000Z');
    expect(f['latitude'], '-12.1');
    final semLocal = comRegistroOffline({'valor': '10'},
        registradoEm: DateTime.utc(2026, 12, 15, 6));
    expect(semLocal.containsKey('latitude'), isFalse);
  });

  group('tipo de conta e vale', () {
    test('vinculado pode pegar vale', () {
      expect(
          tipoContaDoMotorista(isAutonomo: false, temAdministrador: false),
          TipoConta.vinculado);
      expect(podePegarVale(isAutonomo: false, temAdministrador: false),
          isTrue);
    });

    test('autônomo puro não pega vale (opção oculta)', () {
      expect(
          tipoContaDoMotorista(isAutonomo: true, temAdministrador: false),
          TipoConta.autonomo);
      expect(
          podePegarVale(isAutonomo: true, temAdministrador: false), isFalse);
    });

    test('autônomo com administrador pode pegar vale', () {
      expect(
          tipoContaDoMotorista(isAutonomo: true, temAdministrador: true),
          TipoConta.autonomoComAdministrador);
      expect(
          podePegarVale(isAutonomo: true, temAdministrador: true), isTrue);
    });
  });
}
