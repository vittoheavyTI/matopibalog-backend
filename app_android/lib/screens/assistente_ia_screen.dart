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
/// toque em "Falar com o assistente" com consentimento aceito cria a sessão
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

  static const _legendaPreparacao =
      'O assistente por voz está em preparação, aguardando ativação. '
      'Ele ainda não está ligado, então não vou pedir seu microfone nem '
      'gravar nada. Quer falar com uma pessoa do suporte?';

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
              ? 'Obrigado. Toque em "Falar com o assistente" para começar.'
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
          'Assistente em preparação · aguardando ativação',
        EstadoAssistenteIA.offline => 'Sem internet no momento',
        EstadoAssistenteIA.disponivel => 'Assistente disponível',
        EstadoAssistenteIA.sessaoPronta => 'Sessão pronta',
        EstadoAssistenteIA.encerrado => 'Conversa encerrada',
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
    final palavra = auth.regime.palavra.toLowerCase(); // viagem × frete
    final scheme = Theme.of(context).colorScheme;
    final verificando = _estado == EstadoAssistenteIA.verificando;

    return Scaffold(
      appBar: AppBar(title: const Text('Assistente por voz')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            // Avatar simples da marca + estado honesto do serviço.
            Center(
              child: CircleAvatar(
                radius: 44,
                backgroundColor: AppTokens.superficieEscura,
                child: Icon(_iconeEstado, size: 44, color: Colors.white),
              ),
            ),
            const SizedBox(height: 12),
            Semantics(
              liveRegion: true,
              label: _rotuloEstado,
              child: Text(
                _rotuloEstado,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            if (_estado == EstadoAssistenteIA.emPreparacao &&
                _motivoGate != null) ...[
              const SizedBox(height: 6),
              Text(
                _motivoGate!,
                textAlign: TextAlign.center,
                style: TextStyle(color: scheme.onSurfaceVariant),
              ),
            ],
            const SizedBox(height: 20),
            // Legenda grande: o que foi entendido/dito, conferível por quem
            // lê um pouco e por quem acompanha o motorista.
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Semantics(
                  liveRegion: true,
                  label: _legenda,
                  child: Text(
                    _legenda,
                    style: const TextStyle(fontSize: 24, height: 1.35),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 20),
            // Botão principal grande (alvo bem acima dos 56dp do plano).
            SizedBox(
              height: 72,
              child: ElevatedButton.icon(
                onPressed: verificando || _ocupado ? null : _falar,
                icon: verificando || _ocupado
                    ? const SizedBox(
                        width: 28,
                        height: 28,
                        child: CircularProgressIndicator(
                          strokeWidth: 3,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.mic_none_outlined, size: 32),
                label: Text(
                  _estado == EstadoAssistenteIA.offline
                      ? 'Tentar de novo'
                      : 'Falar com o assistente',
                  style: const TextStyle(fontSize: 22),
                ),
              ),
            ),
            const SizedBox(height: 16),
            // Consentimento simples do primeiro uso, em linguagem direta.
            Card(
              child: CheckboxListTile(
                value: _consentimento,
                onChanged: (v) =>
                    setState(() => _consentimento = v ?? false),
                controlAffinity: ListTileControlAffinity.leading,
                title: const Text(
                  'Aceito conversar com o assistente',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                ),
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
            // Respostas enormes, sempre no mesmo lugar: Sim/Não/Repetir/
            // Encerrar (plano §3.2). Nenhuma grava áudio com o gate fechado.
            Row(
              children: [
                Expanded(
                  child: _BotaoGrande(
                    rotulo: 'Sim',
                    icone: Icons.check,
                    primario: true,
                    onPressed: verificando ? null : () => _responder(true),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _BotaoGrande(
                    rotulo: 'Não',
                    icone: Icons.close,
                    onPressed: verificando ? null : () => _responder(false),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: _BotaoGrande(
                    rotulo: 'Repetir',
                    icone: Icons.replay_outlined,
                    onPressed: verificando ? null : _repetir,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _BotaoGrande(
                    rotulo: 'Encerrar',
                    icone: Icons.call_end_outlined,
                    onPressed: verificando ? null : _encerrar,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),
            // Caminho humano sempre visível, sem depender da IA.
            SizedBox(
              height: 60,
              child: OutlinedButton.icon(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const SuporteScreen()),
                ),
                icon: const Icon(Icons.support_agent_outlined, size: 28),
                label: const Text(
                  'Falar com uma pessoa',
                  style: TextStyle(fontSize: 19),
                ),
              ),
            ),
          ],
        ),
      ),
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
