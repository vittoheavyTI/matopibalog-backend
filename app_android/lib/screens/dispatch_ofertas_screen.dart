import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../services/api_service.dart';
import '../services/app_logger.dart';
import '../services/push_service.dart';

/// Ofertas recebidas pelo motorista: despacho de campanha (Dispatch V1) e
/// chamadas de frete estilo Uber. Só mostra o que o PRÓPRIO motorista recebeu
/// — identidade sempre do token, nunca de parâmetro local.
/// Aceitar/recusar são ações reais e imediatas: o primeiro aceite válido vence
/// atomicamente no backend; um 409 ao aceitar significa que outro motorista já
/// aceitou, ou que a oferta expirou/foi cancelada — nunca é um erro genérico.
class DispatchOfertasScreen extends StatefulWidget {
  const DispatchOfertasScreen({super.key});

  @override
  State<DispatchOfertasScreen> createState() => _DispatchOfertasScreenState();
}

class _DispatchOfertasScreenState extends State<DispatchOfertasScreen> {
  List<Map<String, dynamic>> _ofertas = []; // campanha (Dispatch V1)
  List<Map<String, dynamic>> _chamadas = []; // chamada de frete (normalizadas)
  bool _loading = true;
  String? _erro;
  String? _acaoEmCurso; // id da oferta em accept/decline, para desabilitar botões
  Timer? _polling;
  Timer? _relogio; // 1s: contagem regressiva da validade das chamadas

  @override
  void initState() {
    super.initState();
    AppLogger.action('screen_open', params: {'tela': 'dispatch_ofertas'});
    // Abrir as ofertas NÃO para o toque: a chamada continua tocando
    // enquanto houver oferta pendente, até aceitar/recusar/expirar.
    // Quem para é o _fetch ao confirmar que não há mais pendência.
    _fetch();
    // Polling leve enquanto a tela está aberta: vagas de chamada são
    // disputadas, o motorista precisa ver confirmações/expirações sem puxar.
    _polling = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted && _acaoEmCurso == null) _fetch(mostrarLoading: false);
    });
    _relogio = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      final pendentes = _chamadas.where(
        (c) => c['status'] == 'PENDING' && c['expires_at'] != null,
      );
      if (pendentes.isEmpty) return;
      // Todas as pendentes venceram no relógio: para o toque já e
      // recarrega o estado real, sem esperar o polling de 30s.
      final agora = DateTime.now();
      final todasVencidas = pendentes.every((c) {
        final expiraEm = DateTime.tryParse(c['expires_at'].toString());
        return expiraEm != null && !expiraEm.isAfter(agora);
      });
      if (todasVencidas) {
        PushService.pararChamada();
        if (_acaoEmCurso == null) _fetch(mostrarLoading: false);
        return;
      }
      setState(() {});
    });
  }

  @override
  void dispose() {
    _polling?.cancel();
    _relogio?.cancel();
    super.dispose();
  }

  Future<void> _fetch({bool mostrarLoading = true}) async {
    if (mostrarLoading) {
      setState(() {
        _loading = true;
        _erro = null;
      });
    }
    // Geração do toque antes da busca: resultado velho "sem pendência"
    // não pode parar a re-chamada que chegou durante o fetch.
    final geracaoToque = PushService.geracaoToque;
    // As duas fontes são independentes: se uma falhar, a outra ainda aparece.
    var campanhaOk = false;
    var chamadaOk = false;
    List<Map<String, dynamic>>? ofertas;
    List<Map<String, dynamic>>? chamadas;
    await Future.wait([
      () async {
        try {
          final data = await ApiService.getMinhasOfertasDispatch();
          ofertas = data
              .whereType<Map>()
              .map((item) => Map<String, dynamic>.from(item))
              .toList();
          campanhaOk = true;
        } catch (_) {
          /* mantém a lista anterior; erro só se as duas fontes falharem */
        }
      }(),
      () async {
        try {
          chamadas = await ApiService.getFreightCallOffers();
          chamadaOk = true;
        } catch (_) {
          /* idem */
        }
      }(),
    ]);
    if (!mounted) return;
    setState(() {
      if (ofertas != null) _ofertas = ofertas!;
      if (chamadas != null) _chamadas = chamadas!;
      _erro = (!campanhaOk && !chamadaOk)
          ? 'Não foi possível carregar suas ofertas.'
          : null;
      _loading = false;
    });
    // Toque da chamada acompanha a pendência real: com oferta pendente,
    // mantém/renova o toque em loop; sem nenhuma (aceitou, recusou,
    // expirou, cancelou ou outro motorista preencheu), para. Se a busca
    // de chamadas falhou, não mexe: o teto de 2 min da notificação cobre.
    if (chamadaOk) {
      final pendentes =
          _chamadas.where((c) => c['status'] == 'PENDING').toList();
      if (pendentes.isNotEmpty) {
        PushService.retocarChamada(
          ofertaId: pendentes.first['id']?.toString(),
          expiraEm: pendentes.first['expires_at'],
        );
      } else {
        PushService.pararChamada(geracaoEsperada: geracaoToque);
      }
    }
  }

  Future<void> _aceitar(String id) async {
    setState(() => _acaoEmCurso = id);
    try {
      await ApiService.aceitarOfertaDispatch(id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Viagem aceita! Ela já está sendo preparada.')),
      );
      await _fetch();
    } on ApiException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
      await _fetch(); // outro motorista pode ter vencido — recarrega o estado real
    } finally {
      if (mounted) setState(() => _acaoEmCurso = null);
    }
  }

  Future<void> _recusar(String id) async {
    setState(() => _acaoEmCurso = id);
    try {
      await ApiService.recusarOfertaDispatch(id);
      if (!mounted) return;
      await _fetch();
    } on ApiException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _acaoEmCurso = null);
    }
  }

  Future<void> _aceitarChamada(String id) async {
    setState(() => _acaoEmCurso = 'freight:$id');
    try {
      await ApiService.acceptFreightCallOffer(id);
      PushService.pararChamada(); // aceitou: para o toque na hora
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Vaga confirmada! Você entrou nesta chamada de frete.'),
        ),
      );
      await _fetch(mostrarLoading: false);
    } on ApiException catch (e) {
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
      await _fetch(mostrarLoading: false); // recarrega o estado real das vagas
    } finally {
      if (mounted) setState(() => _acaoEmCurso = null);
    }
  }

  Future<void> _recusarChamada(String id) async {
    setState(() => _acaoEmCurso = 'freight:$id');
    try {
      await ApiService.declineFreightCallOffer(id);
      PushService.pararChamada(); // recusou: para o toque na hora
      if (!mounted) return;
      await _fetch(mostrarLoading: false);
    } on ApiException catch (e) {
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
      await _fetch(mostrarLoading: false);
    } finally {
      if (mounted) setState(() => _acaoEmCurso = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Ofertas de viagem')),
      body: _body(),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());

    if (_erro != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off_outlined, size: 56, color: Colors.grey),
              const SizedBox(height: 12),
              Text(_erro!, textAlign: TextAlign.center),
              const SizedBox(height: 16),
              ElevatedButton.icon(
                onPressed: _fetch,
                icon: const Icon(Icons.refresh),
                label: const Text('Tentar novamente'),
              ),
            ],
          ),
        ),
      );
    }

    final pendentes = _ofertas.where((o) => o['status'] == 'PENDING').toList();
    final resolvidas = _ofertas.where((o) => o['status'] != 'PENDING').toList();
    final chamadasPendentes =
        _chamadas.where((c) => c['status'] == 'PENDING').toList();
    final chamadasResolvidas =
        _chamadas.where((c) => c['status'] != 'PENDING').toList();

    if (_ofertas.isEmpty && _chamadas.isEmpty) {
      return RefreshIndicator(
        onRefresh: _fetch,
        child: ListView(
          children: [
            SizedBox(
              height: MediaQuery.of(context).size.height * 0.6,
              child: Center(
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.local_shipping_outlined,
                      size: 64,
                      color: Colors.grey.shade400,
                    ),
                    const SizedBox(height: 12),
                    Text(
                      'Nenhuma oferta de viagem por enquanto.',
                      style: TextStyle(color: Theme.of(context).colorScheme.onSurface),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _fetch,
      child: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          if (chamadasPendentes.isNotEmpty) ...[
            _secaoTitulo('Chamadas de frete (${chamadasPendentes.length})'),
            ...chamadasPendentes.map(_cardChamada),
          ],
          if (pendentes.isNotEmpty) ...[
            _secaoTitulo('Aguardando sua resposta (${pendentes.length})'),
            ...pendentes.map(_cardOferta),
          ],
          if (resolvidas.isNotEmpty || chamadasResolvidas.isNotEmpty) ...[
            _secaoTitulo('Histórico'),
            ...chamadasResolvidas.map(_cardChamada),
            ...resolvidas.map(_cardOferta),
          ],
        ],
      ),
    );
  }

  Widget _secaoTitulo(String texto) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
    child: Text(
      texto,
      style: TextStyle(
        fontSize: 15,
        fontWeight: FontWeight.bold,
        color: Theme.of(context).colorScheme.onSurface,
      ),
    ),
  );

  Widget _cardOferta(Map<String, dynamic> oferta) {
    final id = oferta['id']?.toString() ?? '';
    final status = oferta['status']?.toString() ?? '';
    final pendente = status == 'PENDING';
    final ctx = oferta['trip_context'] as Map?;
    final camp = oferta['campaign_context'] as Map?;
    final round = oferta['dispatch_rounds'] as Map?;
    final origem = ctx?['origem']?.toString();
    final destino = ctx?['destino']?.toString();
    final quantidade = ctx?['planned_quantity'];
    final unidade = ctx?['quantity_unit']?.toString() ?? '';
    final cargaNome = camp?['cargo_name']?.toString();
    final expiraEm = DateTime.tryParse(round?['expires_at']?.toString() ?? '');
    final emAcao = _acaoEmCurso == id;

    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.local_shipping_outlined,
                  color: pendente ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.onSurfaceVariant,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    origem != null && destino != null
                        ? '$origem → $destino'
                        : 'Viagem de escoamento',
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onSurface),
                  ),
                ),
                _statusChip(status),
              ],
            ),
            if (cargaNome != null || quantidade != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  [
                    if (cargaNome != null) cargaNome,
                    if (quantidade != null) '${quantidade.toString()} $unidade',
                  ].join(' · '),
                  style: TextStyle(fontSize: 16, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
            if (pendente && expiraEm != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  'Válida até ${DateFormat('dd/MM HH:mm').format(expiraEm.toLocal())}',
                  style: TextStyle(fontSize: 15, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
            if (pendente) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: emAcao ? null : () => _recusar(id),
                      style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16), textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                      child: emAcao
                          ? const SizedBox(
                              height: 16,
                              width: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Text('Recusar'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF1B5E20),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        textStyle: const TextStyle(
                            fontSize: 18, fontWeight: FontWeight.bold),
                      ),
                      onPressed: emAcao ? null : () => _aceitar(id),
                      child: emAcao
                          ? const SizedBox(
                              height: 16,
                              width: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Text('Aceitar'),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  String _fmtToneladas(Object? kg) {
    final valor = kg is num ? kg.toDouble() : double.tryParse('$kg');
    if (valor == null) return '—';
    final t = valor / 1000;
    final texto = t == t.roundToDouble()
        ? t.toStringAsFixed(0)
        : t.toStringAsFixed(1).replaceAll('.', ',');
    return '$texto t';
  }

  String _fmtReais(Object? valorBruto) {
    final valor =
        valorBruto is num ? valorBruto.toDouble() : double.tryParse('$valorBruto');
    if (valor == null) return '—';
    return NumberFormat.currency(locale: 'pt_BR', symbol: 'R\$').format(valor);
  }

  /// "Expira em 12min 30s" / "Expira em 45s" / "Validade encerrada".
  String _contagemValidade(DateTime expiraEm) {
    final restante = expiraEm.difference(DateTime.now());
    if (restante.isNegative) return 'Validade encerrada';
    final minutos = restante.inMinutes;
    final segundos = restante.inSeconds % 60;
    if (minutos >= 60) {
      return 'Expira em ${restante.inHours}h ${minutos % 60}min';
    }
    if (minutos > 0) return 'Expira em ${minutos}min ${segundos}s';
    return 'Expira em ${segundos}s';
  }

  List<Map<String, dynamic>> _listaMapas(Object? bruto) {
    if (bruto is! List) return const [];
    return bruto
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList();
  }

  /// Pontos de coleta em sequência (multi-coleta): "1. Fazenda — 45 t".
  Widget _pontosColeta(List<Map<String, dynamic>> pontos) {
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Coletas em sequência (${pontos.length} '
            '${pontos.length == 1 ? 'ponto' : 'pontos'}):',
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.bold,
              color: Theme.of(context).colorScheme.onSurface,
            ),
          ),
          const SizedBox(height: 2),
          for (final ponto in pontos) ...[
            Text(
              '${ponto['sequencia'] ?? ''}. ${ponto['nome'] ?? 'Ponto de coleta'}'
              '${ponto['peso_kg'] != null ? ' — ${_fmtToneladas(ponto['peso_kg'])}' : ''}',
              style: TextStyle(fontSize: 16, color: Theme.of(context).colorScheme.onSurface),
            ),
            if ((ponto['endereco']?.toString() ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(left: 16),
                child: Text(
                  ponto['endereco'].toString(),
                  style: TextStyle(fontSize: 15, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
          ],
        ],
      ),
    );
  }

  /// Frações deste motorista após o aceite: quanto ele carrega em cada fazenda.
  Widget _minhasFracoes(List<Map<String, dynamic>> fracoes) {
    final totalKg = fracoes.fold<num>(0, (soma, fracao) {
      final peso = fracao['peso_kg'];
      return soma + (peso is num ? peso : 0);
    });
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: const Color(0xFF1B5E20).withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Você carrega:',
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.bold,
              color: Color(0xFF1B5E20),
            ),
          ),
          const SizedBox(height: 2),
          for (final fracao in fracoes) ...[
            Text(
              '${fracao['sequencia'] ?? ''}. ${fracao['ponto_nome'] ?? 'Ponto de coleta'}'
              ' — ${_fmtToneladas(fracao['peso_kg'])}',
              style: TextStyle(fontSize: 16, color: Theme.of(context).colorScheme.onSurface),
            ),
            if ((fracao['endereco']?.toString() ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(left: 16),
                child: Text(
                  fracao['endereco'].toString(),
                  style: TextStyle(fontSize: 15, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
          ],
          if (totalKg > 0)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                'Total do seu caminhão: ${_fmtToneladas(totalKg)}',
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _cardChamada(Map<String, dynamic> chamada) {
    final id = chamada['id']?.toString() ?? '';
    final status = chamada['status']?.toString() ?? '';
    final pendente = status == 'PENDING';
    final origem = chamada['origem']?.toString();
    final destino = chamada['destino']?.toString();
    final carga = chamada['carga_descricao']?.toString();
    final necessarios = chamada['caminhoes_necessarios'];
    final confirmados = chamada['confirmados'];
    final expiraEm = DateTime.tryParse(chamada['expires_at']?.toString() ?? '');
    final emAcao = _acaoEmCurso == 'freight:$id';
    final equipamento = chamada['equipamento']?.toString();
    final exigirEquipamento = chamada['exigir_equipamento'] == true;
    final pontosColeta = _listaMapas(chamada['pontos_coleta']);
    final fracoes = _listaMapas(chamada['fracoes']);

    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.campaign_outlined,
                  color: pendente ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.onSurfaceVariant,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    origem != null && destino != null
                        ? '$origem → $destino'
                        : 'Chamada de frete',
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onSurface),
                  ),
                ),
                _statusChip(status),
              ],
            ),
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: const Color(0xFF1B5E20).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(999),
              ),
              child: const Text(
                'Chamada de frete',
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF1B5E20),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                [
                  if (carga != null && carga.isNotEmpty) carga,
                  'Peso total ${_fmtToneladas(chamada['peso_total_kg'])}',
                  if (chamada['mostrar_valor'] == true && chamada['valor_motorista_estimado'] != null)
                    chamada['vinculo_tipo'] == 'externo_autonomo'
                        ? 'Valor do frete: ${_fmtReais(chamada['valor_motorista_estimado'])}'
                        : 'Sua comissão estimada (${chamada['comissao_percentual']}%): ${_fmtReais(chamada['valor_motorista_estimado'])}',
                  if (chamada['mostrar_valor'] == true && chamada['modalidade_valor'] == 'valor_por_tonelada' && chamada['valor_unitario'] != null)
                    '${_fmtReais(chamada['valor_unitario'])} por tonelada',
                ].join(' · '),
                style: TextStyle(fontSize: 16, color: Theme.of(context).colorScheme.onSurface),
              ),
            ),
            if (necessarios != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  'Vagas: ${confirmados ?? 0} de $necessarios caminhões confirmados',
                  style: TextStyle(fontSize: 16, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
            if (chamada['capacidade_kg'] != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  'Capacidade do seu caminhão: ${_fmtToneladas(chamada['capacidade_kg'])}',
                  style: TextStyle(fontSize: 15, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
            if (equipamento != null && equipamento.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  exigirEquipamento
                      ? 'Equipamento exigido: $equipamento'
                      : 'Equipamento: $equipamento',
                  style: TextStyle(
                    fontSize: 16,
                    fontWeight: exigirEquipamento
                        ? FontWeight.bold
                        : FontWeight.normal,
                    color: Theme.of(context).colorScheme.onSurface,
                  ),
                ),
              ),
            if (pontosColeta.isNotEmpty) _pontosColeta(pontosColeta),
            // Frações só fazem sentido depois do aceite (a parte dele).
            if (status == 'ACCEPTED' && fracoes.isNotEmpty)
              _minhasFracoes(fracoes),
            if (pendente && expiraEm != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  '${_contagemValidade(expiraEm)} '
                  '(até ${DateFormat('dd/MM HH:mm').format(expiraEm.toLocal())})',
                  style: TextStyle(fontSize: 15, color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
            if (pendente) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: emAcao ? null : () => _recusarChamada(id),
                      style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16), textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                      child: emAcao
                          ? const SizedBox(
                              height: 16,
                              width: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Text('Recusar'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF1B5E20),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        textStyle: const TextStyle(
                            fontSize: 18, fontWeight: FontWeight.bold),
                      ),
                      onPressed: emAcao ? null : () => _aceitarChamada(id),
                      child: emAcao
                          ? const SizedBox(
                              height: 16,
                              width: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Text('Aceitar'),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _statusChip(String status) {
    final (MaterialColor cor, String texto) = switch (status) {
      'PENDING' => (Colors.amber, 'Aguardando'),
      'ACCEPTED' => (Colors.green, 'Aceita'),
      'DECLINED' => (Colors.grey, 'Recusada'),
      'EXPIRED' => (Colors.grey, 'Expirada'),
      'LOST' => (Colors.grey, 'Não venceu'),
      'CANCELLED' => (Colors.grey, 'Cancelada'),
      _ => (Colors.grey, status),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: cor.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        texto,
        style: TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.bold,
          color: cor.shade700,
        ),
      ),
    );
  }
}
