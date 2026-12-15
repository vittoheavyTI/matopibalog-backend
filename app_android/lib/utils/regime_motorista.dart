/// Regime financeiro do motorista no app (decisão de produto 2026-12-15).
///
/// - autônomo: vê tudo (valor do frete, despesas, resultado) e lança frete;
/// - vinculado salário+comissão (`paga_comissao != false`): vê a própria
///   comissão e o saldo, nunca o valor do frete; não lança viagem;
/// - vinculado salário fechado (`paga_comissao == false`): sem comissão e
///   sem qualquer valor de acerto no app; não lança viagem.
/// Despesa/abastecimento seguem lançáveis para todos; vale só para
/// vinculado e autônomo com administrador (autônomo puro não pega vale).
enum RegimeMotorista { autonomo, salarioComissao, salarioFechado }

RegimeMotorista regimeDoMotorista({
  required bool isAutonomo,
  required bool? pagaComissao,
}) {
  if (isAutonomo) return RegimeMotorista.autonomo;
  return pagaComissao == false
      ? RegimeMotorista.salarioFechado
      : RegimeMotorista.salarioComissao;
}

extension RegimeMotoristaX on RegimeMotorista {
  bool get isAutonomo => this == RegimeMotorista.autonomo;
  bool get salarioFechado => this == RegimeMotorista.salarioFechado;

  /// Só o autônomo lança frete/viagem nova pelo app.
  bool get podeLancarFrete => isAutonomo;

  /// Valor do frete só aparece para o autônomo.
  bool get veValorFrete => isAutonomo;

  /// Comissão/saldo só para salário+comissão (e resultado p/ autônomo).
  bool get veComissao => this == RegimeMotorista.salarioComissao;

  String get palavra => isAutonomo ? 'Frete' : 'Viagem';
  String get palavraPlural => isAutonomo ? 'Fretes' : 'Viagens';
}

/// Modalidade de cobrança do frete lançado pelo autônomo.
enum ModalidadeFrete { fixo, porKm, porTonelada }

extension ModalidadeFreteX on ModalidadeFrete {
  String get rotulo => switch (this) {
        ModalidadeFrete.fixo => 'Valor fixo',
        ModalidadeFrete.porKm => 'Por km',
        ModalidadeFrete.porTonelada => 'Por tonelada',
      };
  String get codigo => switch (this) {
        ModalidadeFrete.fixo => 'fixo',
        ModalidadeFrete.porKm => 'por_km',
        ModalidadeFrete.porTonelada => 'por_tonelada',
      };
}

/// Cálculo imediato do valor do frete a partir da modalidade.
/// Retorna null quando falta dado (unitário/quantidade) ou é inválido.
double? calcularValorFrete({
  required ModalidadeFrete modalidade,
  required double? valorUnitario,
  double? km,
  double? toneladas,
}) {
  if (valorUnitario == null || valorUnitario <= 0) return null;
  final qtd = switch (modalidade) {
    ModalidadeFrete.fixo => 1.0,
    ModalidadeFrete.porKm => km,
    ModalidadeFrete.porTonelada => toneladas,
  };
  if (qtd == null || qtd <= 0) return null;
  return valorUnitario * qtd;
}

/// Carimba um lançamento offline com o horário do registro e, quando
/// disponível, a localização. Campos extras são ignorados pelo backend
/// atual (whitelist) e ficam registrados na fila local para auditoria.
Map<String, String> comRegistroOffline(
  Map<String, String> fields, {
  required DateTime registradoEm,
  double? latitude,
  double? longitude,
}) {
  return {
    ...fields,
    'registrado_em': registradoEm.toUtc().toIso8601String(),
    if (latitude != null) 'latitude': latitude.toString(),
    if (longitude != null) 'longitude': longitude.toString(),
  };
}

/// Tipo de conta do motorista (decisão 2026-12-15), espelhando o backend
/// (`tipo_conta` no login e no /auth/me):
/// - vinculado: motorista de empresa, entra por código da empresa;
/// - autonomo: autônomo puro (só cria conta pelo app; não pega vale);
/// - autonomoComAdministrador: todas as opções do autônomo puro, com um
///   administrador atuando no painel web — e pode pegar vale.
enum TipoConta { vinculado, autonomo, autonomoComAdministrador }

TipoConta tipoContaDoMotorista({
  required bool isAutonomo,
  required bool temAdministrador,
}) {
  if (!isAutonomo) return TipoConta.vinculado;
  return temAdministrador
      ? TipoConta.autonomoComAdministrador
      : TipoConta.autonomo;
}

/// Vale (adiantamento): oculto para o autônomo puro; possível para o
/// vinculado e para o autônomo com administrador.
bool podePegarVale({
  required bool isAutonomo,
  required bool temAdministrador,
}) =>
    tipoContaDoMotorista(
          isAutonomo: isAutonomo,
          temAdministrador: temAdministrador,
        ) !=
        TipoConta.autonomo;
