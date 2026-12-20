import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../services/api_service.dart';
import '../services/push_service.dart';
import 'dispatch_ofertas_screen.dart';

/// Chamada de frete em tela cheia, sobreposta à tela atual.
///
/// Não abre "Ofertas de viagem" antes da decisão: aceitar substitui esta
/// sobreposição pelos detalhes; recusar apenas fecha e volta para onde o
/// motorista estava, mantendo o registro da recusa no backend/notificação.
/// O toque nativo (campainha) continua até aceitar, recusar ou expirar.
class ChamadaFreteTelaCheiaScreen extends StatefulWidget {
  const ChamadaFreteTelaCheiaScreen({
    super.key,
    this.ofertaInicial,
    this.ofertaId,
  });

  final Map<String, dynamic>? ofertaInicial;
  final String? ofertaId;

  static bool _aberta = false;
  static String? _ofertaAbertaId;

  /// Apresenta uma única sobreposição por vez. Chamadas repetidas do push,
  /// do resume e da verificação ao abrir não empilham telas.
  static Future<void> mostrar(
    NavigatorState navigator, {
    Map<String, dynamic>? oferta,
    String? ofertaId,
  }) async {
    final id = oferta?['id']?.toString() ?? ofertaId;
    if (_aberta && (id == null || id == _ofertaAbertaId)) return;
    if (_aberta) return;
    _aberta = true;
    _ofertaAbertaId = id;
    try {
      await navigator.push<void>(
        MaterialPageRoute<void>(
          fullscreenDialog: true,
          builder: (_) => ChamadaFreteTelaCheiaScreen(
            ofertaInicial: oferta,
            ofertaId: ofertaId,
          ),
        ),
      );
    } finally {
      _aberta = false;
      _ofertaAbertaId = null;
    }
  }

  @override
  State<ChamadaFreteTelaCheiaScreen> createState() =>
      _ChamadaFreteTelaCheiaScreenState();
}

class _ChamadaFreteTelaCheiaScreenState
    extends State<ChamadaFreteTelaCheiaScreen> {
  Map<String, dynamic>? _oferta;
  Timer? _relogio;
  bool _carregando = true;
  bool _agindo = false;
  String? _erro;

  @override
  void initState() {
    super.initState();
    _oferta = widget.ofertaInicial;
    _relogio = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      final expira = _expiraEm;
      if (expira != null && !expira.isAfter(DateTime.now()) && !_agindo) {
        PushService.pararChamada();
        Navigator.of(context).pop();
        return;
      }
      setState(() {});
    });
    _carregar();
  }

  @override
  void dispose() {
    _relogio?.cancel();
    super.dispose();
  }

  DateTime? get _expiraEm =>
      DateTime.tryParse(_oferta?['expires_at']?.toString() ?? '');

  Future<void> _carregar() async {
    // A oferta vinda da verificação ao abrir já está completa. No push,
    // buscamos a pendência real para mostrar somente dados permitidos.
    if (_oferta != null && (_oferta!['origem'] != null)) {
      _carregando = false;
      PushService.retocarChamada(
        ofertaId: _oferta!['id']?.toString(),
        expiraEm: _oferta!['expires_at'],
      );
      return;
    }
    try {
      final ofertas = await ApiService.getFreightCallOffers();
      final pendente = PushService.ofertaPendenteVigente(ofertas);
      if (!mounted) return;
      if (pendente == null) {
        PushService.pararChamada();
        Navigator.of(context).pop();
        return;
      }
      setState(() {
        _oferta = pendente;
        _carregando = false;
      });
      PushService.retocarChamada(
        ofertaId: pendente['id']?.toString(),
        expiraEm: pendente['expires_at'],
      );
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _carregando = false;
        _erro = 'Não foi possível carregar esta chamada agora.';
      });
    }
  }

  Future<void> _aceitar() async {
    final id = _oferta?['id']?.toString() ?? widget.ofertaId;
    if (id == null || id.isEmpty || _agindo) return;
    setState(() => _agindo = true);
    try {
      await ApiService.acceptFreightCallOffer(id);
      await PushService.pararChamada();
      if (!mounted) return;
      // Só depois do aceite abre a página com os dados completos.
      await Navigator.of(context).pushReplacement<void, void>(
        MaterialPageRoute<void>(
          builder: (_) => const DispatchOfertasScreen(),
        ),
      );
    } on ApiException catch (e) {
      await PushService.pararChamada();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            e.statusCode == 409
                ? 'Outro motorista confirmou a última vaga ou a chamada foi encerrada.'
                : e.message,
          ),
        ),
      );
      Navigator.of(context).pop();
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _agindo = false;
        _erro = 'Não foi possível aceitar agora. Tente novamente.';
      });
    }
  }

  Future<void> _recusar() async {
    final id = _oferta?['id']?.toString() ?? widget.ofertaId;
    if (id == null || id.isEmpty || _agindo) return;
    setState(() => _agindo = true);
    try {
      await ApiService.declineFreightCallOffer(id);
      await PushService.pararChamada();
      if (!mounted) return;
      // Recusou: fecha a sobreposição e volta à tela anterior. Não abre
      // Ofertas; o registro permanece no backend e na notificação.
      Navigator.of(context).pop();
    } on ApiException catch (e) {
      await PushService.pararChamada();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            e.statusCode == 409
                ? 'Esta chamada já foi encerrada.'
                : e.message,
          ),
        ),
      );
      Navigator.of(context).pop();
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _agindo = false;
        _erro = 'Não foi possível recusar agora. Tente novamente.';
      });
    }
  }

  String _toneladas(Object? kg) {
    final valor = kg is num ? kg.toDouble() : double.tryParse('$kg');
    if (valor == null) return 'Peso a confirmar';
    final t = valor / 1000;
    final texto = t == t.roundToDouble()
        ? t.toStringAsFixed(0)
        : t.toStringAsFixed(1).replaceAll('.', ',');
    return '$texto t';
  }

  String _reais(Object? bruto) {
    final valor = bruto is num ? bruto.toDouble() : double.tryParse('$bruto');
    if (valor == null) return '';
    return NumberFormat.currency(locale: 'pt_BR', symbol: 'R\$').format(valor);
  }

  String get _tempoRestante {
    final expira = _expiraEm;
    if (expira == null) return 'Responda agora';
    final restante = expira.difference(DateTime.now());
    if (restante.isNegative) return 'Tempo encerrado';
    final minutos = restante.inMinutes;
    final segundos = restante.inSeconds % 60;
    if (minutos >= 60) return '${restante.inHours}h ${minutos % 60}min para responder';
    if (minutos > 0) {
      return '${minutos}min ${segundos.toString().padLeft(2, '0')}s para responder';
    }
    return '${segundos}s para responder';
  }

  double? get _fracaoTempo {
    final expira = _expiraEm;
    if (expira == null) return null;
    final restante = expira.difference(DateTime.now()).inSeconds;
    // Janela visual de até 30 minutos; acima disso a barra fica cheia.
    return (restante / 1800).clamp(0.0, 1.0);
  }

  @override
  Widget build(BuildContext context) {
    final oferta = _oferta;
    final origem = oferta?['origem']?.toString() ?? 'Origem a confirmar';
    final destino = oferta?['destino']?.toString() ?? 'Destino a confirmar';
    final carga = oferta?['carga_descricao']?.toString();
    final mostrarValor = oferta?['mostrar_valor'] == true &&
        oferta?['valor_motorista_estimado'] != null;
    final rotuloValor = oferta?['vinculo_tipo'] == 'externo_autonomo'
        ? 'Valor do frete'
        : 'Sua comissão estimada';

    return PopScope(
      // Como uma chamada: voltar não descarta sem decidir. O Android ainda
      // pode minimizar o app; ao voltar, a chamada continua aqui tocando.
      canPop: false,
      child: Scaffold(
        backgroundColor: const Color(0xFF10251A),
        body: SafeArea(
          child: LayoutBuilder(
            builder: (context, constraints) => SingleChildScrollView(
              child: ConstrainedBox(
                constraints: BoxConstraints(minHeight: constraints.maxHeight),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 560),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(22, 18, 22, 22),
                      child: IntrinsicHeight(
                        child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Container(
                      width: 52,
                      height: 52,
                      decoration: const BoxDecoration(
                        color: Color(0xFFD9A441),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.local_shipping,
                        color: Color(0xFF10251A),
                        size: 30,
                      ),
                    ),
                    const SizedBox(width: 14),
                    const Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Nova chamada de frete',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 25,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          Text(
                            'Tocando até você responder',
                            style: TextStyle(
                              color: Color(0xFFC8D8CC),
                              fontSize: 16,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 18),
                ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: LinearProgressIndicator(
                    value: _fracaoTempo,
                    minHeight: 8,
                    backgroundColor: Colors.white24,
                    color: const Color(0xFFD9A441),
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  _tempoRestante,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Color(0xFFFFD98A),
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const Spacer(),
                if (_carregando)
                  const Center(
                    child: CircularProgressIndicator(color: Colors.white),
                  )
                else
                  Container(
                    padding: const EdgeInsets.all(22),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFFFCF4),
                      borderRadius: BorderRadius.circular(28),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _local(Icons.trip_origin, 'Coleta', origem),
                        Padding(
                          padding: const EdgeInsets.only(left: 13),
                          child: Container(
                            width: 3,
                            height: 34,
                            color: const Color(0xFFB9C8BC),
                          ),
                        ),
                        _local(Icons.place, 'Entrega', destino),
                        const Divider(height: 34),
                        Wrap(
                          spacing: 10,
                          runSpacing: 10,
                          children: [
                            _selo(
                              Icons.scale,
                              _toneladas(oferta?['peso_total_kg']),
                            ),
                            if (carga != null && carga.isNotEmpty)
                              _selo(Icons.inventory_2_outlined, carga),
                            if (oferta?['equipamento'] != null)
                              _selo(
                                Icons.construction,
                                oferta!['equipamento'].toString(),
                              ),
                          ],
                        ),
                        if (mostrarValor) ...[
                          const SizedBox(height: 20),
                          Text(
                            rotuloValor,
                            style: const TextStyle(
                              color: Color(0xFF526357),
                              fontSize: 16,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          Text(
                            _reais(oferta?['valor_motorista_estimado']),
                            style: const TextStyle(
                              color: Color(0xFF175C3A),
                              fontSize: 38,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          if (oferta?['modalidade_valor'] ==
                                  'valor_por_tonelada' &&
                              oferta?['valor_unitario'] != null)
                            Text(
                              '${_reais(oferta?['valor_unitario'])} por tonelada',
                              style: const TextStyle(
                                color: Color(0xFF526357),
                                fontSize: 16,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                        ],
                      ],
                    ),
                  ),
                if (_erro != null) ...[
                  const SizedBox(height: 14),
                  Text(
                    _erro!,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      color: Color(0xFFFFB4A8),
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
                const SizedBox(height: 28),
                const Spacer(),
                Row(
                  children: [
                    Expanded(
                      child: SizedBox(
                        height: 76,
                        child: OutlinedButton.icon(
                          onPressed: _agindo || _carregando ? null : _recusar,
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            side: const BorderSide(color: Colors.white70, width: 2),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(22),
                            ),
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                            textStyle: const TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          icon: const Icon(Icons.call_end, size: 26),
                          label: const FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text('Recusar', softWrap: false),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: SizedBox(
                        height: 76,
                        child: ElevatedButton.icon(
                          onPressed: _agindo || _carregando ? null : _aceitar,
                          style: ElevatedButton.styleFrom(
                            backgroundColor: const Color(0xFF1E7A46),
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(22),
                            ),
                            textStyle: const TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          icon: _agindo
                              ? const SizedBox(
                                  width: 24,
                                  height: 24,
                                  child: CircularProgressIndicator(
                                    color: Colors.white,
                                    strokeWidth: 3,
                                  ),
                                )
                              : const Icon(Icons.check_circle, size: 30),
                          label: const FittedBox(fit: BoxFit.scaleDown, child: Text('Aceitar frete', softWrap: false)),
                        ),
                      ),
                    ),
                  ],
                ),
                        ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _local(IconData icone, String rotulo, String valor) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icone, color: const Color(0xFF175C3A), size: 29),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                rotulo.toUpperCase(),
                style: const TextStyle(
                  color: Color(0xFF718276),
                  fontSize: 13,
                  fontWeight: FontWeight.w900,
                  letterSpacing: 1.1,
                ),
              ),
              Text(
                valor,
                style: const TextStyle(
                  color: Color(0xFF16251B),
                  fontSize: 27,
                  height: 1.12,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _selo(IconData icone, String texto) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
      decoration: BoxDecoration(
        color: const Color(0xFFE7EFE5),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icone, size: 20, color: const Color(0xFF175C3A)),
          const SizedBox(width: 7),
          Text(
            texto,
            style: const TextStyle(
              color: Color(0xFF24352A),
              fontSize: 17,
              fontWeight: FontWeight.w800,
            ),
          ),
        ],
      ),
    );
  }
}
