import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:freight_call_ring/freight_call_ring.dart';
import 'package:geolocator/geolocator.dart';
import 'package:provider/provider.dart';

import '../config/build_info.dart';
import '../providers/theme_provider.dart';
import '../services/api_service.dart';
import '../services/app_logger.dart';
import '../services/location_tracking_service.dart';
import '../services/app_lock_service.dart';
import '../services/disponibilidade_service.dart';

/// Configurações do app (dentro do "Mais"): reúne num lugar só o que
/// antes ficava espalhado — toque/volume da chamada (estava no Perfil),
/// aparência Claro/Escuro (estava no próprio Mais), permissão de
/// localização da viagem e o Sobre/Diagnóstico. Nenhuma função nova
/// além da escolha do toque: são os mesmos controles existentes.
class ConfiguracoesScreen extends StatefulWidget {
  const ConfiguracoesScreen({super.key});

  @override
  State<ConfiguracoesScreen> createState() => _ConfiguracoesScreenState();
}

class _ConfiguracoesScreenState extends State<ConfiguracoesScreen> {
  double _volumeToque = 0.8;
  String _toque = FreightCallRing.toqueCampainha;
  bool _testando = false;
  String _localizacao = 'Verificando…';
  bool _bateriaIsenta = true;
  int _bloqueioMinutos = AppLockService.padraoMinutos;
  bool _biometriaDisponivel = false;
  bool _temPin = false;
  Map<String, dynamic> _disp = {'status': 'disponivel', 'pausa_automatica_descanso': true};
  bool _dispPendente = false;
  String? _dispAviso;

  @override
  void initState() {
    super.initState();
    AppLogger.action('screen_open', params: {'tela': 'configuracoes'});
    FreightCallRing.getVolume().then((v) {
      if (mounted) setState(() => _volumeToque = v);
    });
    FreightCallRing.getToque().then((t) {
      if (mounted) setState(() => _toque = t);
    });
    _atualizarLocalizacao();
    FreightCallRing.isIgnoringBatteryOptimizations().then((v) {
      if (mounted) setState(() => _bateriaIsenta = v);
    });
    AppLockService.minutos().then((v) {
      if (mounted) setState(() => _bloqueioMinutos = v);
    });
    AppLockService.biometriaDisponivel().then((v) {
      if (mounted) setState(() => _biometriaDisponivel = v);
    });
    DisponibilidadeService.ler().then((v) {
      if (mounted) {
        setState(() {
          _disp = v;
          _dispPendente = v['pendente_sincronizacao'] == true;
        });
      }
    });
    _reconciliarDisp();
    AppLockService.temPin().then((v) {
      if (mounted) setState(() => _temPin = v);
    });
  }

  Future<void> _atualizarLocalizacao() async {
    String texto;
    try {
      final permissao = await Geolocator.checkPermission();
      texto = switch (permissao) {
        LocationPermission.always ||
        LocationPermission.whileInUse =>
          'Permitida — usada só durante viagens em andamento.',
        LocationPermission.deniedForever =>
          'Bloqueada. Libere nas configurações do aparelho.',
        _ => 'Ainda não permitida.',
      };
    } catch (_) {
      texto = 'Não foi possível verificar agora.';
    }
    if (mounted) setState(() => _localizacao = texto);
  }

  Future<void> _permitirLocalizacao() async {
    final resultado =
        await LocationTrackingService.requestPermissionFromOnboarding();
    if (!mounted) return;
    if (resultado == LocationTrackingStartResult.deniedForever ||
        resultado == LocationTrackingStartResult.approximateOnly) {
      await LocationTrackingService.openOperationalSettings(resultado);
    }
    await _atualizarLocalizacao();
  }

  /// Tocar num toque já escolhe, salva no aparelho e toca a prévia —
  /// o motorista ouve exatamente o que vai tocar na chamada real.
  Future<void> _escolherToque(String toque) async {
    setState(() => _toque = toque);
    AppLogger.action('config_toque_chamada', params: {'toque': toque});
    await FreightCallRing.setToque(toque);
    await _testarToque();
  }

  Future<void> _testarToque() async {
    if (_testando) return;
    setState(() => _testando = true);
    await FreightCallRing.setVolume(_volumeToque);
    final ok = await FreightCallRing.preview(toque: _toque);
    if (!mounted) return;
    setState(() => _testando = false);
    if (!ok) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Não foi possível tocar a prévia. Verifique o silencioso.',
          ),
        ),
      );
    }
  }

  String _hora(int min) => '${(min ~/ 60).toString().padLeft(2, '0')}:${(min % 60).toString().padLeft(2, '0')}';

  /// Ao abrir: confere o servidor (GET) e reenvia a preferência local
  /// pendente. Se continuar sem sincronizar, o aviso fica visível na seção.
  Future<void> _reconciliarDisp() async {
    final resultado = await ApiService.sincronizarDisponibilidade();
    if (!mounted) return;
    setState(() {
      _disp = resultado;
      _dispPendente = resultado['sincronizado'] != true;
      _dispAviso = _dispPendente ? '${resultado['mensagem'] ?? ''}' : null;
    });
  }

  Future<void> _salvarDisp(Map<String, dynamic> v) async {
    setState(() => _disp = v);
    // Salva local já como pendente: só deixa de ser pendente quando o
    // servidor confirma o PUT. Sem confirmação, avisa claramente que a
    // preferência vale só neste aparelho por enquanto.
    await DisponibilidadeService.salvar(v, pendenteSincronizacao: true);
    final resultado = await ApiService.atualizarDisponibilidade(v);
    if (!mounted) return;
    if (resultado['ok'] == true) {
      await DisponibilidadeService.salvar(
          resultado['dados'] as Map<String, dynamic>);
      if (!mounted) return;
      setState(() {
        _disp = resultado['dados'] as Map<String, dynamic>;
        _dispPendente = false;
        _dispAviso = null;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Disponibilidade salva e sincronizada.')),
      );
    } else {
      setState(() {
        _dispPendente = true;
        _dispAviso = '${resultado['mensagem'] ?? ''}';
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          duration: const Duration(seconds: 8),
          content: Text(
            'Salvo neste aparelho, mas NÃO sincronizado com o servidor. '
            '${resultado['mensagem'] ?? ''} '
            'Até sincronizar, você pode continuar recebendo chamadas de '
            'outras empresas/aparelhos. Tentaremos de novo ao abrir o app.',
          ),
        ),
      );
    }
  }
  Future<void> _definirHorario() async {
    final ini = await showTimePicker(context: context, initialTime: const TimeOfDay(hour: 6, minute: 0), helpText: 'Chamadas a partir de');
    if (ini == null || !mounted) return;
    final fim = await showTimePicker(context: context, initialTime: const TimeOfDay(hour: 22, minute: 0), helpText: 'Chamadas até');
    if (fim == null) return;
    await _salvarDisp({..._disp, 'horario_inicio_min': ini.hour * 60 + ini.minute, 'horario_fim_min': fim.hour * 60 + fim.minute});
  }

  Future<void> _definirPin() async {
    final pinCtrl = TextEditingController();
    final confirmarCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Senha do app'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('Senha local de 4 a 6 números para desbloquear sem internet. Não é a senha da conta.'),
            const SizedBox(height: 12),
            TextField(controller: pinCtrl, obscureText: true, keyboardType: TextInputType.number, maxLength: 6, decoration: const InputDecoration(labelText: 'Nova senha do app', counterText: '')),
            TextField(controller: confirmarCtrl, obscureText: true, keyboardType: TextInputType.number, maxLength: 6, decoration: const InputDecoration(labelText: 'Confirme a senha', counterText: '')),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancelar')),
          ElevatedButton(onPressed: () => Navigator.pop(dialogContext, true), child: const Text('Salvar')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    if (pinCtrl.text != confirmarCtrl.text) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('As senhas não conferem.')));
      return;
    }
    try {
      await AppLockService.definirPin(pinCtrl.text);
      if (!mounted) return;
      setState(() => _temPin = true);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Senha do app salva.')));
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    final tema = context.watch<ThemeProvider>();
    return Scaffold(
      appBar: AppBar(title: const Text('Configurações')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          const _TituloSecao('Disponibilidade para chamadas'),
          const Text('Descansando ou de férias, a chamada não toca. '
              'Fora do horário definido, também não. Em viagem, novas '
              'chamadas pausam automaticamente para seu descanso.'),
          if (_dispPendente) ...[
            const SizedBox(height: 8),
            Card(
              color: Theme.of(context).colorScheme.errorContainer,
              child: ListTile(
                leading: const Icon(Icons.sync_problem_outlined),
                title: const Text('Disponibilidade não sincronizada'),
                subtitle: Text(
                  'Sua escolha está salva só neste aparelho e ainda não vale '
                  'no servidor. ${_dispAviso ?? ''}',
                ),
                trailing: TextButton(
                  onPressed: _reconciliarDisp,
                  child: const Text('Tentar agora'),
                ),
              ),
            ),
          ],
          const SizedBox(height: 8),
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'disponivel', label: Text('Disponível')),
              ButtonSegment(value: 'descansando', label: Text('Descansando')),
              ButtonSegment(value: 'ferias', label: Text('Férias')),
            ],
            selected: {'${_disp['status'] ?? 'disponivel'}'},
            onSelectionChanged: (s) => _salvarDisp({..._disp, 'status': s.first}),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Pausa automática em viagem/descanso'),
            value: _disp['pausa_automatica_descanso'] != false,
            onChanged: (v) => _salvarDisp({..._disp, 'pausa_automatica_descanso': v}),
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.schedule_outlined),
            title: const Text('Horário de chamada'),
            subtitle: Text(_disp['horario_inicio_min'] == null
                ? 'Qualquer horário'
                : '${_hora(_disp['horario_inicio_min'] as int)} às ${_hora(_disp['horario_fim_min'] as int)}'),
            trailing: TextButton(onPressed: _definirHorario, child: const Text('Definir')),
          ),
          const _TituloSecao('Chamada de frete'),
          const Text(
            'Toque que toca sem parar até aceitar ou recusar. '
            'Toque numa opção para ouvir e já deixar escolhida. '
            'No silencioso/vibrar, só vibra.',
          ),
          const SizedBox(height: 8),
          for (final toque in FreightCallRing.toques)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                toque.id == _toque
                    ? Icons.radio_button_checked
                    : Icons.radio_button_unchecked,
                color: toque.id == _toque
                    ? Theme.of(context).colorScheme.primary
                    : null,
              ),
              title: Text(toque.nome),
              subtitle: Text(toque.descricao),
              trailing: const Icon(Icons.play_arrow_outlined),
              selected: toque.id == _toque,
              onTap: () => _escolherToque(toque.id),
            ),
          const SizedBox(height: 8),
          const Text('Volume da chamada'),
          Row(
            children: [
              const Icon(Icons.volume_down_outlined),
              Expanded(
                child: Slider(
                  value: _volumeToque,
                  min: 0,
                  max: 1,
                  divisions: 10,
                  label: '${(_volumeToque * 100).round()}%',
                  onChanged: (v) => setState(() => _volumeToque = v),
                  onChangeEnd: (v) => FreightCallRing.setVolume(v),
                ),
              ),
              const Icon(Icons.volume_up_outlined),
              SizedBox(
                width: 48,
                child: Text(
                  '${(_volumeToque * 100).round()}%',
                  textAlign: TextAlign.end,
                ),
              ),
            ],
          ),
          OutlinedButton.icon(
            onPressed: _testando ? null : _testarToque,
            icon: const Icon(Icons.notifications_active_outlined, size: 18),
            label: const Text('Testar toque'),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(double.infinity, 44),
            ),
          ),
          const _TituloSecao('Aparência'),
          SegmentedButton<ThemeMode>(
            segments: const [
              ButtonSegment(
                value: ThemeMode.light,
                icon: Icon(Icons.wb_sunny_outlined),
                label: Text('Claro'),
              ),
              ButtonSegment(
                value: ThemeMode.dark,
                icon: Icon(Icons.dark_mode_outlined),
                label: Text('Escuro'),
              ),
            ],
            selected: {tema.themeMode},
            onSelectionChanged: (selecao) {
              context.read<ThemeProvider>().setThemeMode(selecao.first);
            },
          ),
          const _TituloSecao('Localização da viagem'),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.location_on_outlined),
            title: const Text('Localização precisa'),
            subtitle: Text(_localizacao),
            trailing: TextButton(
              onPressed: _permitirLocalizacao,
              child: const Text('Permitir'),
            ),
          ),
          const _TituloSecao('Chamada com o app fechado'),
          if (_bateriaIsenta)
            const ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.battery_saver_outlined),
              title: Text('Bateria liberada para chamadas'),
              subtitle: Text(
                'O aparelho não bloqueia a chamada com o app fechado.',
              ),
            )
          else ...[
            const Text(
              'Para a chamada tocar com o aplicativo fechado e após '
              'ligar o aparelho, permita que o Matopiba Log fique fora '
              'da otimização de bateria. Sem isso, o aparelho pode '
              'atrasar ou bloquear a chamada.',
            ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: () async {
                await FreightCallRing.requestIgnoreBatteryOptimizations();
                final isenta =
                    await FreightCallRing.isIgnoringBatteryOptimizations();
                if (mounted) setState(() => _bateriaIsenta = isenta);
              },
              icon: const Icon(Icons.battery_saver_outlined, size: 18),
              label: const Text('Permitir chamadas com app fechado'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(double.infinity, 44),
              ),
            ),
          ],
          const _TituloSecao('Segurança'),
          const Text(
            'Bloqueia o app após inatividade. Desbloqueio por biometria '
            '(digital/facial do aparelho) ou senha do app, inclusive offline. '
            'Com viagem ativa, o app nunca bloqueia.',
          ),
          const SizedBox(height: 8),
          DropdownButtonFormField<int>(
            value: _bloqueioMinutos,
            decoration: const InputDecoration(
              labelText: 'Bloquear após inatividade',
              border: OutlineInputBorder(),
            ),
            items: [
              for (final minutos in AppLockService.opcoesMinutos)
                DropdownMenuItem(
                  value: minutos,
                  child: Text(minutos == 0 ? 'Nunca' : '$minutos minutos'),
                ),
            ],
            onChanged: (v) async {
              if (v == null) return;
              setState(() => _bloqueioMinutos = v);
              await AppLockService.definirMinutos(v);
            },
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.fingerprint),
            title: const Text('Biometria'),
            subtitle: Text(_biometriaDisponivel
                ? 'Disponível neste aparelho (digital ou facial).'
                : 'Não disponível ou não cadastrada neste aparelho.'),
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.pin_outlined),
            title: Text(_temPin ? 'Trocar senha do app' : 'Criar senha do app'),
            subtitle: const Text('4 a 6 números, funciona sem internet.'),
            trailing: const Icon(Icons.chevron_right),
            onTap: _definirPin,
          ),
          const _TituloSecao('Sobre / Diagnóstico'),
          _linha('Versão', '${BuildInfo.appVersion}+${BuildInfo.appBuildNumber}'),
          _linha('Build (SHA)', BuildInfo.gitShaShort),
          FutureBuilder<String>(
            future: ApiService.currentDeviceId(),
            builder: (context, snap) {
              final id = snap.data ?? '';
              final curto = id.isEmpty
                  ? '--'
                  : id.substring(0, id.length >= 12 ? 12 : id.length);
              return _linha('Device ID', curto);
            },
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: () async {
              final messenger = ScaffoldMessenger.of(context);
              final deviceId = await ApiService.currentDeviceId();
              await Clipboard.setData(
                ClipboardData(
                  text: 'build=${BuildInfo.gitSha} '
                      'versao=${BuildInfo.appVersion}+${BuildInfo.appBuildNumber} '
                      'device=$deviceId',
                ),
              );
              messenger.showSnackBar(
                const SnackBar(content: Text('Diagnóstico copiado.')),
              );
            },
            icon: const Icon(Icons.copy_all_outlined, size: 18),
            label: const Text('Copiar diagnóstico'),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(double.infinity, 44),
            ),
          ),
        ],
      ),
    );
  }

  Widget _linha(String label, String valor) {
    final corLabel =
        Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.75);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 130,
            child: Text(label, style: TextStyle(color: corLabel)),
          ),
          Expanded(
            child: Text(
              valor,
              style: const TextStyle(fontWeight: FontWeight.w500),
            ),
          ),
        ],
      ),
    );
  }
}

class _TituloSecao extends StatelessWidget {
  const _TituloSecao(this.texto);

  final String texto;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 24, bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            texto,
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.bold,
              color: Theme.of(context).colorScheme.primary,
              letterSpacing: 0.3,
            ),
          ),
          const SizedBox(height: 4),
          const Divider(height: 1),
        ],
      ),
    );
  }
}
