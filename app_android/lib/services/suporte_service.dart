import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

import 'api_service.dart';

/// Suporte Técnico do app — mesmo fluxo do painel (docs/agents/AGENTS.md
/// §43/§44): usuário abre chamado técnico sem gestor ou solicita permissão
/// com autorização do gestor por e-mail, acompanha e responde na mesma
/// linha do tempo. O e-mail do usuário é reconhecido pelo cadastro no
/// servidor; nenhum token de autorização chega ao solicitante.
class SuporteException implements Exception {
  SuporteException(this.message);
  final String message;
  @override
  String toString() => message;
}

abstract final class SuporteRotulos {
  static const status = <String, String>{
    'novo': 'Novo',
    'em_atendimento': 'Em atendimento',
    'aguardando_cliente': 'Aguardando você',
    'aguardando_gestor': 'Aguardando gestor',
    'escalado': 'Escalado',
    'resolvido': 'Resolvido',
    'fechado': 'Fechado',
    'reaberto': 'Reaberto',
  };

  static const categorias = <String, String>{
    'frete': 'Frete / viagem',
    'acesso': 'Acesso / permissão',
    'documento': 'Documento',
    'pagamento': 'Pagamento',
    'duvida': 'Dúvida',
    'outro': 'Outro',
  };

  static String statusDe(Object? valor) =>
      status[valor] ?? '${valor ?? 'Novo'}';

  /// SLA em números fechados conforme a magnitude (42 min, 12 h,
  /// 2 dias e 21 h), nunca fração de dia. O prazo real segue exato
  /// em restante_min no servidor.
  static String prazoDias(Object? restanteMin) {
    final bruto = restanteMin is num ? restanteMin.round() : null;
    if (bruto == null) return '';
    final total = bruto.abs();
    final dias = total ~/ 1440;
    final horas = (total % 1440) ~/ 60;
    final min = total % 60;
    final partes = <String>[
      if (dias > 0) '$dias ${dias == 1 ? 'dia' : 'dias'}',
      if (horas > 0) '$horas h',
      if (min > 0 && (dias == 0 || horas == 0)) '$min min',
      if (total == 0) '0 min',
    ];
    final texto = partes.length == 1
        ? partes.first
        : '${partes.sublist(0, partes.length - 1).join(', ')} e ${partes.last}';
    return bruto < 0 ? 'vencido há $texto' : 'vence em $texto';
  }
}

/// Payload de abertura idêntico ao contrato do painel/backend
/// (`validarAbertura`): técnico não leva gestor; permissão leva gestor,
/// permissão solicitada e justificativa.
Map<String, dynamic> montarAberturaSuporte({
  required String tipo,
  required String categoria,
  required String urgencia,
  required String assunto,
  required String descricao,
  String? permissaoSolicitada,
  String? gestorId,
  String? justificativa,
}) {
  return {
    'tipo': tipo,
    'categoria': tipo == 'acesso' ? 'acesso' : categoria,
    'urgencia': urgencia,
    'assunto': assunto.trim(),
    'descricao': descricao.trim(),
    'parte_sistema': 'App do Motorista',
    'tela': 'app_suporte',
    if (tipo == 'acesso') ...{
      'permissao_solicitada': permissaoSolicitada?.trim(),
      'gestor_id': gestorId,
      'justificativa': justificativa?.trim(),
    },
  };
}

class SuporteService {
  static Map<String, dynamic> _json(http.Response r, String erro) {
    Map<String, dynamic> corpo = {};
    try {
      final decodificado = jsonDecode(r.body);
      if (decodificado is Map<String, dynamic>) corpo = decodificado;
    } catch (_) {}
    if (r.statusCode >= 200 && r.statusCode < 300) return corpo;
    throw SuporteException(
      '${corpo['message'] ?? erro} (HTTP ${r.statusCode})',
    );
  }

  static Future<List<Map<String, dynamic>>> meusChamados() async {
    final r = await ApiService.getAutenticado(
      Uri.parse('${ApiService.baseUrl}/tickets'),
    );
    final corpo = _json(r, 'Não foi possível carregar seus chamados.');
    return [
      for (final t in (corpo['tickets'] as List? ?? const []))
        if (t is Map<String, dynamic>) t,
    ];
  }

  /// Badge da barra inferior: só chamado aguardando o próprio usuário.
  static Future<int> aguardandoVoce() async {
    try {
      final chamados = await meusChamados();
      return chamados.where((t) => t['status'] == 'aguardando_cliente').length;
    } catch (_) {
      return 0;
    }
  }

  static Future<List<Map<String, dynamic>>> gestores() async {
    final r = await ApiService.getAutenticado(
      Uri.parse('${ApiService.baseUrl}/tickets/gestores'),
    );
    final corpo = _json(r, 'Não foi possível carregar os gestores.');
    return [
      for (final g in (corpo['gestores'] as List? ?? const []))
        if (g is Map<String, dynamic>) g,
    ];
  }

  static Future<Map<String, dynamic>> detalhe(String id) async {
    final r = await ApiService.getAutenticado(
      Uri.parse('${ApiService.baseUrl}/tickets/$id'),
    );
    return _json(r, 'Não foi possível abrir o chamado.');
  }

  static Future<void> responder(String id, String texto) async {
    final r = await ApiService.postJsonAutenticado(
      Uri.parse('${ApiService.baseUrl}/tickets/$id/mensagens'),
      body: {'corpo': texto.trim()},
    );
    _json(r, 'Não foi possível enviar a mensagem.');
  }

  static Future<void> reabrir(String id) async {
    final r = await ApiService.postJsonAutenticado(
      Uri.parse('${ApiService.baseUrl}/tickets/$id/acoes'),
      body: {'acao': 'reabrir'},
    );
    _json(r, 'Não foi possível reabrir o chamado.');
  }

  static MediaType? _mime(String nome) {
    final ext = nome.split('.').last.toLowerCase();
    return switch (ext) {
      'png' => MediaType('image', 'png'),
      'jpg' || 'jpeg' => MediaType('image', 'jpeg'),
      'webp' => MediaType('image', 'webp'),
      'pdf' => MediaType('application', 'pdf'),
      'txt' => MediaType('text', 'plain'),
      'doc' => MediaType('application', 'msword'),
      'docx' => MediaType(
          'application',
          'vnd.openxmlformats-officedocument.wordprocessingml.document',
        ),
      'xls' => MediaType('application', 'vnd.ms-excel'),
      'xlsx' => MediaType(
          'application',
          'vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ),
      _ => null,
    };
  }

  /// Abertura com anexos (multipart, campo `anexos`, máx. 5 × 10 MB —
  /// mesmas travas do painel). Sem anexo, JSON autenticado com refresh.
  static Future<Map<String, dynamic>> abrir(
    Map<String, dynamic> payload, {
    List<({String caminho, String nome})> anexos = const [],
  }) async {
    if (anexos.isEmpty) {
      final r = await ApiService.postJsonAutenticado(
        Uri.parse('${ApiService.baseUrl}/tickets'),
        body: payload,
      );
      return _json(r, 'Não foi possível abrir o chamado.');
    }
    final token = await ApiService.currentSessionToken();
    final req = http.MultipartRequest(
      'POST',
      Uri.parse('${ApiService.baseUrl}/tickets'),
    );
    if (token != null && token.isNotEmpty) {
      req.headers['Authorization'] = 'Bearer $token';
    }
    payload.forEach((k, v) {
      if (v != null) req.fields[k] = '$v';
    });
    for (final anexo in anexos.take(5)) {
      req.files.add(
        await http.MultipartFile.fromPath(
          'anexos',
          anexo.caminho,
          filename: anexo.nome,
          contentType: _mime(anexo.nome),
        ),
      );
    }
    final streamed = await req.send().timeout(const Duration(seconds: 60));
    final r = await http.Response.fromStream(streamed);
    return _json(r, 'Não foi possível abrir o chamado.');
  }
}
