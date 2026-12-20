/// Normalização das ofertas de chamada de frete (estilo Uber) recebidas pelo
/// motorista. Funções puras, sem dependência de Flutter/rede, para poderem ser
/// testadas isoladamente.
///
/// O contrato de `GET /freight-calls/my-offers` traz a chamada aninhada em
/// `call`, mas aceitamos defensivamente variações: campos da chamada achatados
/// na própria oferta, chamada em `chamada`/`freight_call`, números como string
/// e status em pt-BR ou em inglês. A saída é sempre o mesmo mapa:
///
/// `{id, status, capacidade_kg, origem, destino, carga_descricao,
///   peso_total_kg, valor_por_caminhao, caminhoes_necessarios, confirmados,
///   expires_at, call_status, pontos_coleta, equipamento,
///   exigir_equipamento, fracoes}`
/// com `status` normalizado para PENDING/ACCEPTED/DECLINED/EXPIRED/CANCELLED.
/// `pontos_coleta` (multi-coleta) e `fracoes` (a parte deste motorista após o
/// aceite) são listas ordenadas por `sequencia`:
/// `[{nome|ponto_nome, endereco, peso_kg, sequencia}]`.
library;

num? _numero(Object? valor) {
  if (valor is num) return valor;
  if (valor is String) {
    final limpo = valor.trim().replaceAll(' ', '');
    if (limpo.isEmpty) return null;
    // Aceita "30000", "30000.5" e pt-BR "30.000,5".
    final normalizado = limpo.contains(',')
        ? limpo.replaceAll('.', '').replaceAll(',', '.')
        : limpo;
    return num.tryParse(normalizado);
  }
  return null;
}

String? _texto(Object? valor) {
  if (valor == null) return null;
  final texto = valor.toString().trim();
  return texto.isEmpty ? null : texto;
}

int? _inteiro(Object? valor) => _numero(valor)?.round();

bool _booleano(Object? valor) {
  if (valor is bool) return valor;
  if (valor is num) return valor != 0;
  final texto = (valor ?? '').toString().trim().toLowerCase();
  return texto == 'true' || texto == 'sim' || texto == '1';
}

/// Normaliza uma lista de pontos/frações para mapas ordenados por sequência.
/// [chaveNome] é `nome` nos pontos de coleta e `ponto_nome` nas frações;
/// aceitamos os dois (e `fazenda`/`local`) em qualquer uma das listas.
/// Itens sem nome são descartados; `sequencia` ausente vira a posição na lista.
List<Map<String, dynamic>> _normalizarPontos(
  Object? bruto, {
  required String chaveNome,
}) {
  if (bruto is! List) return const [];
  final pontos = <Map<String, dynamic>>[];
  for (var i = 0; i < bruto.length; i++) {
    final item = bruto[i];
    if (item is! Map) continue;
    final nome = _texto(
      item[chaveNome] ?? item['nome'] ?? item['ponto_nome'] ??
          item['fazenda'] ?? item['local'],
    );
    if (nome == null) continue;
    pontos.add(<String, dynamic>{
      chaveNome: nome,
      'endereco': _texto(item['endereco']),
      'peso_kg': _numero(item['peso_kg'] ?? item['peso']),
      'sequencia': _inteiro(item['sequencia'] ?? item['ordem']) ?? (i + 1),
    });
  }
  pontos.sort(
    (a, b) => (a['sequencia'] as int).compareTo(b['sequencia'] as int),
  );
  return pontos;
}

/// Normaliza o status da oferta/chamada para o vocabulário já usado nas
/// ofertas de campanha (Dispatch V1).
String normalizarStatusChamadaFrete(Object? status) {
  final s = (status ?? '').toString().trim().toLowerCase();
  switch (s) {
    case 'pending':
    case 'pendente':
    case 'aguardando':
    case 'aberta':
    case 'open':
    case 'ativa':
    case 'active':
      return 'PENDING';
    case 'accepted':
    case 'aceita':
    case 'aceito':
    case 'confirmada':
    case 'confirmado':
    case 'confirmed':
      return 'ACCEPTED';
    case 'declined':
    case 'recusada':
    case 'recusado':
    case 'rejected':
      return 'DECLINED';
    case 'expired':
    case 'expirada':
    case 'expirado':
      return 'EXPIRED';
    case 'cancelled':
    case 'canceled':
    case 'cancelada':
    case 'cancelado':
      return 'CANCELLED';
    case 'lost':
    case 'preenchida':
    case 'filled':
    case 'encerrada':
    case 'closed':
      return 'LOST';
    default:
      return s.isEmpty ? 'PENDING' : s.toUpperCase();
  }
}

/// Normaliza uma oferta bruta da API para o mapa canônico descrito acima.
Map<String, dynamic> normalizarOfertaChamadaFrete(Map<dynamic, dynamic> oferta) {
  final chamadaBruta = oferta['call'] ?? oferta['chamada'] ?? oferta['freight_call'];
  final chamada = chamadaBruta is Map ? chamadaBruta : const <dynamic, dynamic>{};

  // Campo da chamada: primeiro aninhado, depois achatado na oferta.
  Object? campo(String chave, [List<String> aliases = const []]) {
    for (final k in [chave, ...aliases]) {
      if (chamada[k] != null) return chamada[k];
    }
    for (final k in [chave, ...aliases]) {
      if (oferta[k] != null) return oferta[k];
    }
    return null;
  }

  return <String, dynamic>{
    'id': _texto(oferta['id'] ?? oferta['offer_id']) ?? '',
    'status': normalizarStatusChamadaFrete(oferta['status']),
    'capacidade_kg': _numero(
      oferta['capacidade_kg'] ?? oferta['capacidade_carga_kg'],
    ),
    'origem': _texto(campo('origem')),
    'destino': _texto(campo('destino')),
    'carga_descricao': _texto(campo('carga_descricao', ['carga', 'descricao_carga'])),
    'peso_total_kg': _numero(campo('peso_total_kg')),
    'valor_por_caminhao': _numero(campo('valor_por_caminhao', ['valor'])),
    // Valor permitido para ESTE motorista (regra do backend): vinculado sem
    // comissão não recebe mostrar_valor; a tela cheia só exibe se true.
    'mostrar_valor': _booleano(campo('mostrar_valor')),
    'valor_motorista_estimado': _numero(campo('valor_motorista_estimado')),
    'comissao_percentual': _numero(campo('comissao_percentual')),
    'vinculo_tipo': _texto(campo('vinculo_tipo')),
    'modalidade_valor': _texto(campo('modalidade_valor')),
    'valor_unitario': _numero(campo('valor_unitario')),
    'caminhoes_necessarios': _inteiro(campo('caminhoes_necessarios')),
    'confirmados': _inteiro(campo('confirmados')),
    'expires_at': _texto(campo('expires_at', ['expira_em', 'validade_ate'])),
    'call_status': _texto(chamada['status'] ?? oferta['call_status']),
    // Multi-coleta + equipamento: vêm na chamada (aninhada ou achatada).
    'pontos_coleta': _normalizarPontos(
      campo('pontos_coleta', ['pontos_de_coleta', 'coletas']),
      chaveNome: 'nome',
    ),
    'equipamento': _texto(
      campo('equipamento', ['equipamento_exigido', 'tipo_carreta_exigido']),
    ),
    'exigir_equipamento': _booleano(campo('exigir_equipamento')),
    // Frações são DESTE motorista (oferta aceita): preferimos as da oferta;
    // as da chamada só entram como reserva defensiva.
    'fracoes': _normalizarPontos(
      oferta['fracoes'] ?? chamada['fracoes'],
      chaveNome: 'ponto_nome',
    ),
  };
}

/// Extrai e normaliza a lista de ofertas do corpo de
/// `GET /freight-calls/my-offers` (`{itens: [...]}` ou lista crua).
List<Map<String, dynamic>> normalizarOfertasChamadaFrete(Object? corpo) {
  final itens = corpo is Map ? corpo['itens'] : corpo;
  if (itens is! List) return const [];
  return itens
      .whereType<Map>()
      .map(normalizarOfertaChamadaFrete)
      .where((oferta) => (oferta['id'] as String).isNotEmpty)
      .toList();
}
