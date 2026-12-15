class PlanoPublico {
  final String id;
  final String nome;
  final String descricao;
  final double precoMensal;
  final int? limiteMotoristas;
  final int? diasTrial;
  final List<String> recursos;

  /// `true` = plano de autônomo com administrador; `false` = autônomo puro.
  /// Pode vir nulo de cache/backend antigo; nesse caso [ehComAdministrador]
  /// deriva pelo nome/recursos do catálogo atual.
  final bool? comAdministrador;

  const PlanoPublico({
    required this.id,
    required this.nome,
    required this.descricao,
    required this.precoMensal,
    required this.limiteMotoristas,
    required this.diasTrial,
    required this.recursos,
    this.comAdministrador,
  });

  bool get ehComAdministrador {
    if (comAdministrador != null) return comAdministrador!;
    final texto = _normalizar('$nome ${recursos.join(' ')}');
    return RegExp(r'(^|[^a-z])admin(istrador)?([^a-z]|$)').hasMatch(texto);
  }

  static String _normalizar(String valor) {
    const comAcento = 'áàâãäéèêëíìîïóòôõöúùûüç';
    const semAcento = 'aaaaaeeeeiiiiooooouuuuc';
    var texto = valor.toLowerCase();
    for (var i = 0; i < comAcento.length; i++) {
      texto = texto.replaceAll(comAcento[i], semAcento[i]);
    }
    return texto;
  }

  factory PlanoPublico.fromJson(Map<String, dynamic> json) {
    final precoRaw = json['preco_mensal'];
    final limiteRaw = json['limite_motoristas'];
    final trialRaw = json['dias_trial'];
    final recursosRaw = json['recursos'];
    final comAdministradorRaw = json['com_administrador'];

    return PlanoPublico(
      id: json['id']?.toString() ?? '',
      nome: json['nome']?.toString() ?? 'Plano',
      descricao: json['descricao']?.toString() ?? '',
      precoMensal: precoRaw is num
          ? precoRaw.toDouble()
          : double.tryParse(precoRaw?.toString() ?? '') ?? 0,
      limiteMotoristas: limiteRaw is num
          ? limiteRaw.toInt()
          : int.tryParse(limiteRaw?.toString() ?? ''),
      diasTrial: trialRaw is num
          ? trialRaw.toInt()
          : int.tryParse(trialRaw?.toString() ?? ''),
      recursos: recursosRaw is List
          ? recursosRaw
              .map((recurso) => recurso.toString().trim())
              .where((recurso) => recurso.isNotEmpty)
              .toList()
          : const [],
      comAdministrador:
          comAdministradorRaw is bool ? comAdministradorRaw : null,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'nome': nome,
        'descricao': descricao,
        'preco_mensal': precoMensal,
        'limite_motoristas': limiteMotoristas,
        'dias_trial': diasTrial,
        'recursos': recursos,
        'com_administrador': comAdministrador,
      };
}

/// Cada tipo de conta vê somente o plano correspondente: autônomo puro não
/// vê o plano com administrador e vice-versa.
List<PlanoPublico> filtrarPlanosParaTipoConta(
  Iterable<PlanoPublico> planos, {
  required bool comAdministrador,
}) {
  return planos
      .where((plano) => plano.ehComAdministrador == comAdministrador)
      .toList();
}
