import 'package:shared_preferences/shared_preferences.dart';

/// Disponibilidade do motorista para chamadas: Disponível, Descansando ou
/// Férias, com horário de chamada opcional. Fora disso, não toca — nem com
/// app fechado (push_service consulta antes de tocar) e o backend também
/// exclui da chamada. Pausa automática: em viagem ativa, novas chamadas
/// ficam pausadas (descanso/paradas) sem afetar a viagem em curso.
///
/// Sincronização: a preferência local só é "valendo no servidor" depois que
/// o PUT confirma. Enquanto não confirma, fica marcada como pendente
/// (disp_pendente_sync) e é reenviada na reconciliação (GET + decisão
/// pura abaixo) ao abrir o app/Configurações. Sem a migration 139 o
/// servidor responde 503/schema_139_pendente e a preferência local NUNCA é
/// sobrescrita pelo padrão que o servidor devolve.
class DisponibilidadeService {
  static const disponivel = 'disponivel';
  static const descansando = 'descansando';
  static const ferias = 'ferias';

  static Future<Map<String, dynamic>> ler() async {
    final p = await SharedPreferences.getInstance();
    return {
      'status': p.getString('disp_status') ?? disponivel,
      'ate': p.getString('disp_ate'),
      'horario_inicio_min': p.getInt('disp_inicio'),
      'horario_fim_min': p.getInt('disp_fim'),
      'pausa_automatica_descanso': p.getBool('disp_pausa_auto') ?? true,
      'pendente_sincronizacao': p.getBool('disp_pendente_sync') ?? false,
    };
  }

  static Future<void> salvar(Map<String, dynamic> v,
      {bool pendenteSincronizacao = false}) async {
    final p = await SharedPreferences.getInstance();
    await p.setString('disp_status', '${v['status'] ?? disponivel}');
    if (v['ate'] == null) {
      await p.remove('disp_ate');
    } else {
      await p.setString('disp_ate', '${v['ate']}');
    }
    if (v['horario_inicio_min'] == null) {
      await p.remove('disp_inicio');
    } else {
      await p.setInt('disp_inicio', v['horario_inicio_min'] as int);
    }
    if (v['horario_fim_min'] == null) {
      await p.remove('disp_fim');
    } else {
      await p.setInt('disp_fim', v['horario_fim_min'] as int);
    }
    await p.setBool('disp_pausa_auto', v['pausa_automatica_descanso'] != false);
    await p.setBool('disp_pendente_sync', pendenteSincronizacao);
  }

  static Future<void> marcarPendenteSincronizacao(bool pendente) async {
    final p = await SharedPreferences.getInstance();
    await p.setBool('disp_pendente_sync', pendente);
  }

  /// Normaliza a resposta do backend (GET/PUT /freight-calls/disponibilidade)
  /// para o formato local. Retorna null se não for um mapa utilizável.
  static Map<String, dynamic>? doServidor(dynamic dados) {
    if (dados is! Map) return null;
    return {
      'status': '${dados['status'] ?? disponivel}',
      'ate': dados['ate'],
      'horario_inicio_min': dados['horario_inicio_min'],
      'horario_fim_min': dados['horario_fim_min'],
      'pausa_automatica_descanso': dados['pausa_automatica_descanso'] != false,
      'schema_139_pendente': dados['schema_139_pendente'] == true,
    };
  }

  static bool _mesmoInstante(dynamic a, dynamic b) {
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    final da = DateTime.tryParse('$a');
    final db = DateTime.tryParse('$b');
    if (da != null && db != null) return da.isAtSameMomentAs(db);
    return '$a' == '$b';
  }

  static bool iguais(Map<String, dynamic> a, Map<String, dynamic> b) {
    return '${a['status'] ?? disponivel}' == '${b['status'] ?? disponivel}' &&
        _mesmoInstante(a['ate'], b['ate']) &&
        a['horario_inicio_min'] == b['horario_inicio_min'] &&
        a['horario_fim_min'] == b['horario_fim_min'] &&
        (a['pausa_automatica_descanso'] != false) ==
            (b['pausa_automatica_descanso'] != false);
  }

  /// Decisão pura de reconciliação local × servidor:
  /// - 'manter_local_pendente': GET falhou ou servidor sem a 139 (o padrão
  ///   dele não pode apagar a preferência deste aparelho);
  /// - 'reenviar_local': há preferência local ainda não confirmada — ela é
  ///   a mais recente e sobe para o servidor;
  /// - 'adotar_remoto': local sincronizado e servidor difere (mudou em
  ///   outro aparelho);
  /// - 'sem_mudanca': iguais e sincronizado.
  static String decidirReconciliacao({
    required Map<String, dynamic> local,
    required Map<String, dynamic>? remoto,
  }) {
    if (remoto == null || remoto['schema_139_pendente'] == true) {
      return 'manter_local_pendente';
    }
    if (local['pendente_sincronizacao'] == true) return 'reenviar_local';
    if (!iguais(local, remoto)) return 'adotar_remoto';
    return 'sem_mudanca';
  }

  /// Regra pura (testável): pode tocar agora?
  static bool podeTocar(Map<String, dynamic> v, DateTime agora,
      {bool emViagem = false}) {
    if (emViagem && v['pausa_automatica_descanso'] != false) return false;
    final status = '${v['status'] ?? disponivel}';
    if (status != disponivel) {
      final ate = DateTime.tryParse('${v['ate'] ?? ''}');
      if (ate == null || agora.isBefore(ate)) return false;
    }
    final ini = v['horario_inicio_min'] as int?;
    final fim = v['horario_fim_min'] as int?;
    if (ini != null && fim != null && ini != fim) {
      final min = agora.hour * 60 + agora.minute;
      final dentro =
          ini < fim ? (min >= ini && min < fim) : (min >= ini || min < fim);
      if (!dentro) return false;
    }
    return true;
  }

  static Future<bool> podeTocarAgora({bool emViagem = false}) async =>
      podeTocar(await ler(), DateTime.now(), emViagem: emViagem);
}
