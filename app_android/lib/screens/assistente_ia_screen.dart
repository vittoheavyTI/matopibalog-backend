import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../providers/auth_provider.dart';
import '../services/api_service.dart';
import '../theme/app_tokens.dart';
import '../utils/regime_motorista.dart';
import 'suporte_screen.dart';

/// Assistente por voz do motorista — estrutura implantada em 2026-12-15
/// conforme o plano de voz via VPS/OpenClaw, com gates de custo/provedor
/// FECHADOS por padrão (nada contratado, provider desligado).
///
/// Enquanto `GET /ai/capabilities` indicar a voz indisponível
/// (`estrutura.voz.permitido != true`, campo ausente em backend antigo ou
/// qualquer estado diferente de `disponivel`), esta tela:
/// - NÃO grava áudio, NÃO pede microfone e NÃO abre sessão de voz;
/// - mostra o estado honesto "assistente em preparação / aguardando
///   ativação", com o motivo pt-BR do backend quando houver;
/// - degrada com graça offline (avisa, oferece tentar de novo e o caminho
///   manual do suporte) sem travar o app.
///
/// Quando o gate abrir (decisão de Jordão: provedor, teto e piloto), o
/// toque em "Ligar para o assistente" com consentimento aceito cria a sessão
/// pelo contrato `POST /ai/voice/session` e "Encerrar" fecha em
/// `POST /ai/voice/session/:id/end`. O transporte de áudio (WebRTC) entra
/// nessa ativação; até lá nenhuma conversa é fingida.
///
/// Linguagem por regime: "viagem" para vinculado, "frete" para autônomo.
/// Salário fechado não vê/ouve valor algum — esta tela não exibe valores e
/// o assistente herda as permissões/redação do backend, igual à tela.
enum EstadoAssistenteIA {
  verificando,
  emPreparacao,
  offline,
  disponivel,
  sessaoPronta,
  encerrado,
}

/// Leitura defensiva de `GET /ai/capabilities`: só considera a voz
/// disponível com `estrutura.voz.permitido == true` E
/// `estrutura.voz.estado == 'disponivel'`. Backend antigo (sem `estrutura`)
/// ou qualquer campo divergente = em preparação, nunca "disponível".
({bool vozDisponivel, String? motivo}) interpretarCapabilitiesIA(
  Map<String, dynamic> corpo,
) {
  final estrutura = corpo['estrutura'];
  if (estrutura is Map) {
    final voz = estrutura['voz'];
    if (voz is Map) {
      final disponivel =
          voz['permitido'] == true && voz['estado'] == 'disponivel';
      final motivo = voz['motivo'];
      return (
        vozDisponivel: disponivel,
        motivo: motivo is String && motivo.trim().isNotEmpty
            ? motivo.trim()
            : null,
      );
    }
  }
  return (vozDisponivel: false, motivo: null);
}

class AssistenteIaScreen extends StatefulWidget {
  const AssistenteIaScreen({
    super.key,
    this.buscarCapabilities,
    this.criarSessaoVoz,
    this.encerrarSessaoVoz,
  });

  /// Injetáveis para teste; em produção usam a API real autenticada.
  final Future<Map<String, dynamic>> Function()? buscarCapabilities;
  final Future<Map<String, dynamic>> Function()? criarSessaoVoz;
  final Future<void> Function(String sessionId)? encerrarSessaoVoz;

  @override
  State<AssistenteIaScreen> createState() => _AssistenteIaScreenState();
}

class _AssistenteIaScreenState extends State<AssistenteIaScreen> {
  EstadoAssistenteIA _estado = EstadoAssistenteIA.verificando;
  bool _consentimento = false;
  bool _ocupado = false;
  String? _motivoGate;
  String? _sessionId;
  String _legenda = 'Um momento. Estou verificando o assistente.';
  // Pergunta atual respondível por Sim/Não (consentimento, suporte etc.).
  String? _perguntaPendente;
  bool _mudo = false;
  bool _vivaVoz = true;
  int _segundosChamada = 0;
  Timer? _cronometro;

  static const _legendaPreparacao =
      'O assistente por voz está em preparação, aguardando ativação. '
      'Ele ainda não está ligado, então não vou pedir seu microfone nem '
      'gravar nada. Quer falar com uma pessoa do suporte?';

  @override
  void dispose() {
    _cronometro?.cancel();
    super.dispose();
  }

  void _iniciarCronometro() {
    _cronometro?.cancel();
    _segundosChamada = 0;
    _cronometro = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _segundosChamada++);
    });
  }

  String get _tempoChamada {
    final m = (_segundosChamada ~/ 60).toString().padLeft(2, '0');
    final seg = (_segundosChamada % 60).toString().padLeft(2, '0');
    return '$m:$seg';
  }

  @override
  void initState() {
    super.initState();
    _verificar();
  }

  Future<Map<String, dynamic>> _capabilitiesPadrao() async {
    final r = await ApiService.getAutenticado(
      Uri.parse('${ApiService.baseUrl}/ai/capabilities'),
    );
    if (r.statusCode < 200 || r.statusCode >= 300) {
      throw StateError('capabilities HTTP ${r.statusCode}');
    }
    final decodificado = jsonDecode(r.body);
    return decodificado is Map<String, dynamic> ? decodificado : const {};
  }

  Future<void> _verificar() async {
    setState(() {
      _estado = EstadoAssistenteIA.verificando;
      _legenda = 'Um momento. Estou verificando o assistente.';
      _perguntaPendente = null;
    });
    try {
      final corpo =
          await (widget.buscarCapabilities ?? _capabilitiesPadrao)();
      if (!mounted) return;
      final leitura = interpretarCapabilitiesIA(corpo);
      setState(() {
        _motivoGate = leitura.motivo;
        if (leitura.vozDisponivel) {
          _estado = EstadoAssistenteIA.disponivel;
          _legenda = 'O assistente está disponível. Toque em '
              '"Falar com o assistente" para começar.';
        } else {
          _estado = EstadoAssistenteIA.emPreparacao;
          _legenda = _legendaPreparacao;
          _perguntaPendente = 'suporte';
        }
      });
    } catch (_) {
      // Sem internet / backend inacessível: degradação graciosa, sem travar.
      if (!mounted) return;
      setState(() {
        _estado = EstadoAssistenteIA.offline;
        _legenda = 'Estou sem internet agora, então não consigo falar com '
            'o assistente. Você pode tentar de novo quando o sinal voltar '
            'ou falar com uma pessoa do suporte. Quer abrir o suporte?';
        _perguntaPendente = 'suporte';
      });
    }
  }

  Future<Map<String, dynamic>> _criarSessaoPadrao() async {
    final r = await ApiService.postJsonAutenticado(
      Uri.parse('${ApiService.baseUrl}/ai/voice/session'),
      body: const {
        'consentimento': true,
        'consentimento_versao': '1',
        'superficie_origem': 'app',
      },
    );
    Map<String, dynamic> corpo = const {};
    try {
      final decodificado = jsonDecode(r.body);
      if (decodificado is Map<String, dynamic>) corpo = decodificado;
    } catch (_) {}
    if (r.statusCode < 200 || r.statusCode >= 300) {
      // Gate fechado no servidor (403 ia_indisponivel) ou backend antigo:
      // volta ao estado honesto de preparação, sem microfone e sem áudio.
      throw _GateFechadoException(
        corpo['message'] is String ? corpo['message'] as String : null,
      );
    }
    return corpo;
  }

  Future<void> _encerrarSessaoPadrao(String sessionId) async {
    await ApiService.postJsonAutenticado(
      Uri.parse('${ApiService.baseUrl}/ai/voice/session/$sessionId/end'),
      body: const {'motivo': 'usuario'},
    );
  }

  Future<void> _falar() async {
    if (_ocupado) return;
    if (!_consentimento) {
      setState(() {
        _legenda = 'Antes de conversar, preciso do seu aceite: a conversa '
            'é transcrita para ajudar você e registrar o atendimento. '
            'Não é uma pessoa, e você pode encerrar quando quiser. '
            'Você aceita? Toque em Sim para aceitar.';
        _perguntaPendente = 'consentimento';
      });
      return;
    }
    if (_estado == EstadoAssistenteIA.offline ||
        _estado == EstadoAssistenteIA.encerrado) {
      await _verificar();
      return;
    }
    if (_estado != EstadoAssistenteIA.disponivel) {
      // Gate fechado: estado honesto, sem pedir microfone nem gravar áudio.
      setState(() {
        _estado = EstadoAssistenteIA.emPreparacao;
        _legenda = _legendaPreparacao;
        _perguntaPendente = 'suporte';
      });
      return;
    }
    setState(() => _ocupado = true);
    try {
      final sessao = await (widget.criarSessaoVoz ?? _criarSessaoPadrao)();
      if (!mounted) return;
      setState(() {
        _sessionId = sessao['session_id']?.toString();
        _estado = EstadoAssistenteIA.sessaoPronta;
        _iniciarCronometro();
        _legenda = 'Sessão do assistente pronta. A conversa por voz entra '
            'na ativação do serviço; por enquanto, posso te levar ao '
            'suporte. Quer falar com uma pessoa?';
        _perguntaPendente = 'suporte';
      });
    } on _GateFechadoException catch (e) {
      if (!mounted) return;
      setState(() {
        _estado = EstadoAssistenteIA.emPreparacao;
        _motivoGate = e.motivo ?? _motivoGate;
        _legenda = _legendaPreparacao;
        _perguntaPendente = 'suporte';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _estado = EstadoAssistenteIA.offline;
        _legenda = 'Não consegui falar com o assistente agora. '
            'Verifique o sinal e tente de novo, ou fale com uma pessoa '
            'do suporte. Quer abrir o suporte?';
        _perguntaPendente = 'suporte';
      });
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  void _responder(bool sim) {
    switch (_perguntaPendente) {
      case 'consentimento':
        setState(() {
          _consentimento = sim;
          _perguntaPendente = null;
          _legenda = sim
              ? 'Obrigado. Toque em "Ligar para o assistente" para começar.'
              : 'Tudo bem. Sem o seu aceite, a conversa por voz não liga. '
                  'Você pode usar o suporte quando precisar.';
        });
      case 'suporte':
        if (sim) {
          Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => const SuporteScreen()),
          );
        } else {
          setState(() {
            _perguntaPendente = null;
            _legenda = 'Tudo bem. Quando precisar, toque em '
                '"Falar com o assistente" ou volte ao suporte.';
          });
        }
      default:
        setState(() {
          _legenda = sim
              ? 'Entendido: sim.'
              : 'Entendido: não.';
        });
    }
  }

  void _repetir() {
    // Repete a legenda atual em destaque (a voz entra na ativação; até lá
    // a legenda grande é a fonte conferível do que foi dito).
    final atual = _legenda;
    setState(() => _legenda = '');
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() => _legenda = atual);
    });
  }

  Future<void> _encerrar() async {
    _cronometro?.cancel();
    final sessionId = _sessionId;
    if (sessionId != null && sessionId.isNotEmpty) {
      try {
        await (widget.encerrarSessaoVoz ?? _encerrarSessaoPadrao)(sessionId);
      } catch (_) {
        // Encerrar nunca trava o motorista: o servidor expira a sessão.
      }
    }
    if (!mounted) return;
    setState(() {
      _sessionId = null;
      _estado = EstadoAssistenteIA.encerrado;
      _perguntaPendente = null;
      _legenda = 'Conversa encerrada. Obrigado!';
    });
  }

  String get _rotuloEstado => switch (_estado) {
        EstadoAssistenteIA.verificando => 'Verificando…',
        EstadoAssistenteIA.emPreparacao =>
          'Em preparação · aguardando ativação',
        EstadoAssistenteIA.offline => 'Sem internet no momento',
        EstadoAssistenteIA.disponivel => 'Pronto para ligar',
        EstadoAssistenteIA.sessaoPronta => 'Em chamada',
        EstadoAssistenteIA.encerrado => 'Chamada encerrada',
      };

  IconData get _iconeEstado => switch (_estado) {
        EstadoAssistenteIA.verificando => Icons.hourglass_top_outlined,
        EstadoAssistenteIA.emPreparacao => Icons.construction_outlined,
        EstadoAssistenteIA.offline => Icons.cloud_off_outlined,
        EstadoAssistenteIA.disponivel => Icons.mic_none_outlined,
        EstadoAssistenteIA.sessaoPronta => Icons.graphic_eq_outlined,
        EstadoAssistenteIA.encerrado => Icons.check_circle_outline,
      };

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final palavra = auth.regime.palavra.toLowerCase();
    final scheme = Theme.of(context).colorScheme;
    final verificando = _estado == EstadoAssistenteIA.verificando;
    final emChamada = _estado == EstadoAssistenteIA.sessaoPronta;
    final largura = MediaQuery.sizeOf(context).width;
    final avatar = (largura * 0.34).clamp(112.0, 168.0);

    return Scaffold(
      appBar: AppBar(title: const Text('Ligação com o assistente')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 32),
          children: [
            // Layout de ligação: quem está do outro lado, estado e tempo.
            Center(
              child: Container(
                width: avatar,
                height: avatar,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: AppTokens.superficieEscura,
                  border: Border.all(
                    color: emChamada ? Colors.green : scheme.outline,
                    width: 4,
                  ),
                ),
                child: Icon(_iconeEstado, size: avatar * 0.46, color: Colors.white),
              ),
            ),
            const SizedBox(height: 16),
            const Text('Assistente Matopiba', textAlign: TextAlign.center,
                style: TextStyle(fontSize: 28, fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Semantics(
              liveRegion: true,
              label: emChamada ? 'Em chamada há $_tempoChamada' : _rotuloEstado,
              child: Text(
                emChamada ? 'Em chamada · $_tempoChamada' : _rotuloEstado,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 19, color: scheme.onSurfaceVariant),
              ),
            ),
            if (_estado == EstadoAssistenteIA.emPreparacao && _motivoGate != null) ...[
              const SizedBox(height: 6),
              Text(_motivoGate!, textAlign: TextAlign.center,
                  style: TextStyle(color: scheme.onSurfaceVariant)),
            ],
            const SizedBox(height: 20),
            // Legenda grande do que foi dito/entendido.
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Semantics(
                  liveRegion: true,
                  label: _legenda,
                  child: Text(_legenda,
                      style: const TextStyle(fontSize: 23, height: 1.35)),
                ),
              ),
            ),
            const SizedBox(height: 20),
            // Controles da ligação, sempre no mesmo lugar.
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: [
                _ControleChamada(
                  rotulo: _mudo ? 'Ativar som' : 'Silenciar',
                  icone: _mudo ? Icons.mic_off_outlined : Icons.mic_none_outlined,
                  ativo: _mudo,
                  onPressed: emChamada ? () => setState(() => _mudo = !_mudo) : null,
                ),
                _ControleChamada(
                  rotulo: 'Viva-voz',
                  icone: _vivaVoz ? Icons.volume_up_outlined : Icons.volume_off_outlined,
                  ativo: _vivaVoz,
                  onPressed: emChamada ? () => setState(() => _vivaVoz = !_vivaVoz) : null,
                ),
                _ControleChamada(
                  rotulo: 'Repetir',
                  icone: Icons.replay_outlined,
                  onPressed: verificando ? null : _repetir,
                ),
              ],
            ),
            const SizedBox(height: 24),
            if (!emChamada) ...[
              SizedBox(
                height: 72,
                child: ElevatedButton.icon(
                  onPressed: verificando || _ocupado ? null : _falar,
                  icon: verificando || _ocupado
                      ? const SizedBox(width: 28, height: 28,
                          child: CircularProgressIndicator(strokeWidth: 3, color: Colors.white))
                      : const Icon(Icons.call_outlined, size: 32),
                  label: Text(
                    _estado == EstadoAssistenteIA.offline ? 'Tentar de novo' : 'Ligar para o assistente',
                    style: const TextStyle(fontSize: 22),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Card(
                child: CheckboxListTile(
                  value: _consentimento,
                  onChanged: (v) => setState(() => _consentimento = v ?? false),
                  controlAffinity: ListTileControlAffinity.leading,
                  title: const Text('Aceito conversar com o assistente',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
                  subtitle: Text(
                    'A conversa é transcrita para ajudar você com sua $palavra '
                    'e registrar o atendimento. Não é uma pessoa. Você pode '
                    'encerrar quando quiser. O assistente só vê o que você '
                    'pode ver no app.',
                    style: const TextStyle(fontSize: 16, height: 1.3),
                  ),
                ),
              ),
              const SizedBox(height: 20),
            ],
            Row(
              children: [
                Expanded(child: _BotaoGrande(rotulo: 'Sim', icone: Icons.check,
                    primario: true, onPressed: verificando ? null : () => _responder(true))),
                const SizedBox(width: 12),
                Expanded(child: _BotaoGrande(rotulo: 'Não', icone: Icons.close,
                    onPressed: verificando ? null : () => _responder(false))),
              ],
            ),
            const SizedBox(height: 20),
            // Encerrar vermelho, grande e separado, como numa ligação.
            SizedBox(
              height: 72,
              child: ElevatedButton.icon(
                onPressed: verificando ? null : _encerrar,
                style: ElevatedButton.styleFrom(
                  backgroundColor: Colors.red.shade700,
                  foregroundColor: Colors.white,
                ),
                icon: const Icon(Icons.call_end_outlined, size: 32),
                label: const Text('Encerrar ligação', style: TextStyle(fontSize: 22)),
              ),
            ),
            const SizedBox(height: 16),
            SizedBox(
              height: 60,
              child: OutlinedButton.icon(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const SuporteScreen()),
                ),
                icon: const Icon(Icons.support_agent_outlined, size: 28),
                label: const Text('Falar com uma pessoa', style: TextStyle(fontSize: 19)),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ControleChamada extends StatelessWidget {
  const _ControleChamada({
    required this.rotulo,
    required this.icone,
    required this.onPressed,
    this.ativo = false,
  });

  final String rotulo;
  final IconData icone;
  final VoidCallback? onPressed;
  final bool ativo;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Semantics(
          button: true,
          label: rotulo,
          child: IconButton.filledTonal(
            onPressed: onPressed,
            iconSize: 32,
            style: IconButton.styleFrom(
              minimumSize: const Size(72, 72),
              backgroundColor: ativo ? scheme.primaryContainer : null,
            ),
            icon: Icon(icone),
          ),
        ),
        const SizedBox(height: 6),
        Text(rotulo, style: const TextStyle(fontSize: 15)),
      ],
    );
  }
}

class _BotaoGrande extends StatelessWidget {
  const _BotaoGrande({
    required this.rotulo,
    required this.icone,
    required this.onPressed,
    this.primario = false,
  });

  final String rotulo;
  final IconData icone;
  final VoidCallback? onPressed;
  final bool primario;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final style = primario
        ? ElevatedButton.styleFrom(
            minimumSize: const Size(0, 64),
            textStyle: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
          )
        : OutlinedButton.styleFrom(
            minimumSize: const Size(0, 64),
            foregroundColor: scheme.onSurface,
            side: BorderSide(color: scheme.outline, width: 1.5),
            textStyle: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
          );
    final filho = Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Icon(icone, size: 28),
        const SizedBox(width: 8),
        Text(rotulo),
      ],
    );
    return Semantics(
      button: true,
      label: rotulo,
      child: primario
          ? ElevatedButton(onPressed: onPressed, style: style, child: filho)
          : OutlinedButton(onPressed: onPressed, style: style, child: filho),
    );
  }
}

class _GateFechadoException implements Exception {
  const _GateFechadoException(this.motivo);
  final String? motivo;
}
