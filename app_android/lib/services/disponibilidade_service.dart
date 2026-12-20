import 'package:shared_preferences/shared_preferences.dart';

/// Disponibilidade do motorista para chamadas: Disponível, Descansando ou
/// Férias, com horário de chamada opcional. Fora disso, não toca — nem com
/// app fechado (push_service consulta antes de tocar) e o backend também
/// exclui da chamada. Pausa automática: em viagem ativa, novas chamadas
/// ficam pausadas (descanso/paradas) sem afetar a viagem em curso.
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
    };
  }

  static Future<void> salvar(Map<String, dynamic> v) async {
    final p = await SharedPreferences.getInstance();
    await p.setString('disp_status', '${v['status'] ?? disponivel}');
    if (v['ate'] == null) { await p.remove('disp_ate'); } else { await p.setString('disp_ate', '${v['ate']}'); }
    if (v['horario_inicio_min'] == null) { await p.remove('disp_inicio'); } else { await p.setInt('disp_inicio', v['horario_inicio_min'] as int); }
    if (v['horario_fim_min'] == null) { await p.remove('disp_fim'); } else { await p.setInt('disp_fim', v['horario_fim_min'] as int); }
    await p.setBool('disp_pausa_auto', v['pausa_automatica_descanso'] != false);
  }

  /// Regra pura (testável): pode tocar agora?
  static bool podeTocar(Map<String, dynamic> v, DateTime agora, {bool emViagem = false}) {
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
      final dentro = ini < fim ? (min >= ini && min < fim) : (min >= ini || min < fim);
      if (!dentro) return false;
    }
    return true;
  }

  static Future<bool> podeTocarAgora({bool emViagem = false}) async =>
      podeTocar(await ler(), DateTime.now(), emViagem: emViagem);
}
