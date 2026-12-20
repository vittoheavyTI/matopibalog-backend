import 'dart:async';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../services/api_service.dart';
import '../services/app_logger.dart';
import '../services/realtime_service.dart';
import '../services/document_scanner_service.dart';
import '../services/document_upload_service.dart';
import '../services/location_tracking_service.dart';
import '../services/mapa_vivo.dart';
import '../services/offline_sync.dart';
import 'package:uuid/uuid.dart';
import 'package:geolocator/geolocator.dart';
import '../widgets/foto_preview.dart';
import 'document_preview_screen.dart';
import 'document_scan_review_screen.dart';
import 'dart:io';
import 'package:image_picker/image_picker.dart';
import 'package:file_picker/file_picker.dart';

class _DocumentoOutroMetadata {
  final String? nomeDocumento;
  final String? descricao;

  const _DocumentoOutroMetadata({this.nomeDocumento, this.descricao});
}

class DetalheViagemScreen extends StatefulWidget {
  final Map<String, dynamic> frete;

  const DetalheViagemScreen({super.key, required this.frete});

  @override
  State<DetalheViagemScreen> createState() => _DetalheViagemScreenState();
}

class _DetalheViagemScreenState extends State<DetalheViagemScreen>
    with WidgetsBindingObserver {
  List<dynamic> _despesas = [];
  List<dynamic> _abastecimentos = [];
  List<dynamic> _vales = [];
  List<dynamic> _documentos = [];
  bool _enviandoDoc = false;
  // Id do documento cujo download (para abrir/compartilhar) está em andamento,
  // para mostrar o spinner só naquela linha e evitar toques repetidos.
  String? _abrindoDocId;
  // Comprovação de entrega (ePOD) do frete: null = ainda não comprovado.
  Map<String, dynamic>? _epod;
  List<dynamic> _evidenciasEpod = [];
  bool _enviandoEpod = false; // trava anti-duplicação enquanto comprova/anexa
  String? _abrindoEvidId;
  bool _loading = true;
  bool _finalizando = false;
  bool _relatandoEstrada = false;
  bool _alterandoRastreamento = false;
  String _rastreamentoMensagem = '';
  String _error = '';
  Map<String, dynamic>? _perfilCache;
  // Estado local do frete: parte do snapshot recebido, mas pode ser atualizado
  // (ex.: após finalizar pelo próprio app) sem depender de novo fetch da lista.
  late Map<String, dynamic> _frete;
  // Polling leve (60s) enquanto a tela está aberta E o app em primeiro plano —
  // reflete validação/rejeição feita no painel sem reabrir a tela, sem pesar no
  // rate limit. Pausa em background; ao voltar (resumed) faz um refetch imediato.
  Timer? _pollTimer;
  bool _emPrimeiroPlano = true;
  // Onda 1 — realtime: refetch instantâneo ao chegar evento de lançamento do backend
  // (aprovar/rejeitar/cancelar feitos no painel aparecem na hora, sem esperar o poll de
  // 60s). O poll fica como fallback. Debounce evita rajada de refetch.
  StreamSubscription<Map<String, dynamic>>? _realtimeSub;
  Timer? _realtimeDebounce;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _frete = widget.frete;
    AppLogger.action('screen_open', params: {
      'tela': 'detalhe_frete',
      'frete_id': _frete['id']?.toString()
    });
    _fetchDetalhes();
    _pollTimer = Timer.periodic(const Duration(seconds: 60), (_) {
      if (mounted && _emPrimeiroPlano && !_enviandoEpod && !_enviandoDoc) {
        _fetchDetalhes(silent: true);
      }
    });
    // Garante o stream ativo (idempotente) e assina os eventos. Filtra pelo frete
    // desta tela quando o evento traz freight_id; eventos sintéticos (reconnect/resume)
    // vêm sem freight_id e disparam resync.
    RealtimeService.instance.start();
    _realtimeSub = RealtimeService.instance.eventos.listen((ev) {
      final fid = ev['freight_id'];
      final freteId = _frete['id']?.toString();
      if (fid != null && freteId != null && fid.toString() != freteId) return;
      _realtimeDebounce?.cancel();
      _realtimeDebounce = Timer(const Duration(milliseconds: 350), () {
        if (mounted && !_enviandoEpod && !_enviandoDoc) {
          _fetchDetalhes(silent: true);
        }
      });
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _emPrimeiroPlano = state == AppLifecycleState.resumed;
    // Ao voltar ao app, atualiza uma vez (sincroniza o que mudou no painel).
    if (_emPrimeiroPlano && mounted && !_enviandoEpod && !_enviandoDoc) {
      _fetchDetalhes(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    _realtimeDebounce?.cancel();
    _realtimeSub
        ?.cancel(); // não para o RealtimeService (compartilhado com a home)
    super.dispose();
  }

  // silent=true (polling / após envio) não pisca o spinner nem troca a tela pelo
  // banner de erro; só atualiza os dados em segundo plano.
  Future<void> _fetchDetalhes({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _loading = true;
        _error = '';
      });
    }
    final freteId = _frete['id']?.toString() ?? '';
    if (freteId.isEmpty) {
      if (!silent) {
        setState(() {
          _loading = false;
        });
      }
      return;
    }
    try {
      final despesas =
          ApiService.getListComFiltro('despesas', {'frete_id': freteId});
      final abast =
          ApiService.getListComFiltro('abastecimentos', {'frete_id': freteId});
      final vales = ApiService.getListComFiltro('vales', {'frete_id': freteId});
      final documentos = ApiService.getDocumentosFrete(freteId);
      // ePOD retorna Map (não List) — awaited À PARTE do Future.wait das listas.
      // No mesmo wait, o tipo comum viraria Object e results[i] deixaria de ser
      // List<dynamic> (erro de compilação). Segue o mesmo padrão do `perfil`.
      final epod = ApiService.getEpodFrete(freteId);
      final perfil = ApiService.getMe();
      final results = await Future.wait([despesas, abast, vales, documentos]);
      final perfilData = await perfil;
      final epodData = await epod;
      if (mounted) {
        setState(() {
          _despesas = results[0];
          _abastecimentos = results[1];
          _vales = results[2];
          _documentos = results[3];
          _epod = epodData['epod'] as Map<String, dynamic>?;
          _evidenciasEpod = (epodData['evidencias'] as List<dynamic>?) ?? [];
          _perfilCache = perfilData;
          _loading = false;
        });
        AppLogger.action('detalhe_frete_fetch_ok', params: {
          'despesas': _despesas.length,
          'abastecimentos': _abastecimentos.length,
          'vales': _vales.length,
        });
      }
    } catch (e) {
      AppLogger.error('DetalheFrete', 'fetchDetalhes', e);
      if (mounted && !silent) {
        setState(() {
          _error = 'Erro ao carregar detalhes.';
          _loading = false;
        });
      }
    }
  }

  bool _podeFinalizar() {
    final status = _frete['status'] ?? '';
    if (status == 'finalizado' || status == 'cancelado') return false;
    final perfil = _perfilCache;
    if (perfil == null) return false;
    if (perfil['is_super_admin'] == true) return true;
    if (perfil['role'] == 'admin') return true;
    // P2 — permissão efetiva V9 (freight.finish) quando o backend a fornecer.
    // O resolver já embute bypass do autônomo + dual-read do pode_finalizar_viagem.
    final eff = perfil['effective_permissions'];
    if (eff is Map) return eff['freight.finish'] == true;
    // Compat backend/APK antigos (sem effective_permissions):
    final empresa = perfil['empresas'] as Map<String, dynamic>?;
    final isAutonomo = empresa?['tipo'] == 'autonomo';
    if (isAutonomo) return true;
    final motorista = perfil['motoristas'] as Map<String, dynamic>?;
    return motorista?['pode_finalizar_viagem'] == true;
  }

  bool get _podeRastrearViagem {
    final status = (_frete['status'] ?? '').toString();
    return status == 'ativo' ||
        status == 'em_viagem' ||
        status == 'em_andamento';
  }

  Future<void> _alternarRastreamento() async {
    if (_alterandoRastreamento) {
      return;
    }

    if (!_podeRastrearViagem) {
      setState(() => _rastreamentoMensagem =
          'Compartilhamento disponivel somente durante uma viagem ativa.');
      return;
    }

    setState(() {
      _alterandoRastreamento = true;
      _rastreamentoMensagem = '';
    });
    // Fase 4: reconcilia pelo conjunto CANÔNICO de fretes (busca fresca) em vez de emitir por
    // contagem sem escopo — garante a viagem atual no snapshot e evita storm/escopo fabricado.
    // Falha de busca → o próximo refresh/loadData recupera pela reconciliação canônica.
    LocationTrackingStartResult result;
    try {
      final fretes = await ApiService.getFretes();
      result = await LocationTrackingService.reconcileWithFretes(
        fretes,
        requestPermission: true,
        reason: TrackingEmissionReason.manualEnable,
      );
    } catch (_) {
      result = LocationTrackingStartResult.failed;
    }
    if (!mounted) {
      return;
    }
    setState(() {
      _alterandoRastreamento = false;
      _rastreamentoMensagem = _mensagemRastreamento(result);
    });
    await LocationTrackingService.openOperationalSettings(result);
  }

  /// Mapa vivo das estradas agro: folha com os tipos de relato; um toque
  /// registra a condição da via na posição atual, durante a viagem.
  Future<void> _abrirRelatoEstrada() async {
    final tipo = await showModalBottomSheet<TipoRelatoEstrada>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Como está a estrada aqui?',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final t in tiposRelatoEstrada)
                    ActionChip(
                      avatar: Icon(t.icone, size: 18),
                      label: Text(t.rotulo),
                      onPressed: () => Navigator.of(sheetContext).pop(t),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
    if (tipo == null || !mounted) return;
    await _enviarRelatoEstrada(tipo);
  }

  Future<void> _enviarRelatoEstrada(TipoRelatoEstrada tipo) async {
    setState(() => _relatandoEstrada = true);
    String mensagem;
    try {
      final servicoAtivo = await Geolocator.isLocationServiceEnabled();
      var permissao = await Geolocator.checkPermission();
      if (permissao == LocationPermission.denied) {
        permissao = await Geolocator.requestPermission();
      }
      if (!servicoAtivo ||
          permissao == LocationPermission.denied ||
          permissao == LocationPermission.deniedForever) {
        mensagem =
            'Ative a localização do aparelho para relatar a estrada.';
      } else {
        final posicao = await Geolocator.getCurrentPosition(
          locationSettings:
              const LocationSettings(accuracy: LocationAccuracy.high),
        );
        final resultado = await ApiService.relatarEstrada(
          tipo: tipo.codigo,
          latitude: posicao.latitude,
          longitude: posicao.longitude,
          freteId: _frete['id']?.toString(),
        );
        mensagem = resultado['_error'] == true
            ? (resultado['message']?.toString() ??
                'Não foi possível registrar o relato.')
            : resultado['duplicado'] == true
                ? '${tipo.rotulo} já relatado aqui há pouco. Obrigado!'
                : '${tipo.rotulo} registrado no mapa vivo. Obrigado!';
      }
    } catch (_) {
      mensagem = 'Não foi possível registrar o relato agora.';
    }
    if (!mounted) return;
    setState(() => _relatandoEstrada = false);
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(mensagem)));
  }

  String _mensagemRastreamento(LocationTrackingStartResult result) {
    switch (result) {
      case LocationTrackingStartResult.started:
        return 'Compartilhamento ativo. Ultima localizacao enviada sera atualizada durante a viagem.';
      case LocationTrackingStartResult.serviceDisabled:
        return 'Ative a localizacao do aparelho para compartilhar a viagem.';
      case LocationTrackingStartResult.denied:
        return 'Permissao negada. O app segue utilizavel, mas o compartilhamento nao esta ativo.';
      case LocationTrackingStartResult.deniedForever:
        return 'Permissao bloqueada nas configuracoes do Android. O compartilhamento nao esta ativo.';
      case LocationTrackingStartResult.approximateOnly:
        return 'A operacao exige localizacao precisa. Ajuste a permissao nas configuracoes do Android.';
      case LocationTrackingStartResult.missingSession:
        return 'Sessao nao encontrada para iniciar o compartilhamento.';
      case LocationTrackingStartResult.unsupported:
        return 'Compartilhamento disponivel apenas no app Android.';
      case LocationTrackingStartResult.failed:
        return 'Nao foi possivel iniciar o compartilhamento agora.';
    }
  }

  Widget _secaoRastreamento() {
    return Card(
      color: Colors.amber.shade50,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: ValueListenableBuilder<LocationTrackingSnapshot>(
          valueListenable: LocationTrackingService.snapshot,
          builder: (context, tracking, _) {
            if (!_deveMostrarSecaoRastreamento(tracking)) {
              return const SizedBox.shrink();
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.location_on_outlined,
                        color: Colors.amber.shade800),
                    const SizedBox(width: 8),
                    const Expanded(
                        child: Text('Localizacao precisa de atencao',
                            style: TextStyle(
                                fontSize: 15, fontWeight: FontWeight.bold))),
                    TextButton(
                      onPressed:
                          _alterandoRastreamento ? null : _alternarRastreamento,
                      child: const Text('Ativar'),
                    ),
                  ],
                ),
                Text(
                  tracking.message,
                  style: TextStyle(color: Colors.grey.shade600, fontSize: 12),
                ),
                if (_rastreamentoMensagem.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(_rastreamentoMensagem,
                        style: const TextStyle(fontSize: 12)),
                  ),
                if (_alterandoRastreamento)
                  const Padding(
                    padding: EdgeInsets.only(top: 8),
                    child: LinearProgressIndicator(minHeight: 2),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  bool _deveMostrarSecaoRastreamento(LocationTrackingSnapshot tracking) {
    if (!_podeRastrearViagem || tracking.isActive) return false;
    return const {
      LocationTrackingStatus.awaitingPermission,
      LocationTrackingStatus.permissionDenied,
      LocationTrackingStatus.deniedForever,
      LocationTrackingStatus.approximateOnly,
      LocationTrackingStatus.gpsDisabled,
      LocationTrackingStatus.failed,
      LocationTrackingStatus.missingSession,
    }.contains(tracking.status);
  }

  bool get _isAutonomo {
    final empresa = _perfilCache?['empresas'] as Map<String, dynamic>?;
    return empresa?['tipo'] == 'autonomo';
  }

  /// Salário fechado: empresa não paga comissão — sem valor de acerto.
  bool get _salarioFechado =>
      !_isAutonomo && _perfilCache?['motoristas']?['paga_comissao'] == false;

  double get _percentualComissao {
    // Sem fallback de 12%: percentual ausente/desconhecido → 0% (nunca assume 12).
    // Usado só no ramo vinculado; autônomo tem cálculo próprio (faturamento−gastos).
    return double.tryParse(
          _perfilCache?['motoristas']?['percentual_comissao']?.toString() ?? '',
        ) ??
        0.0;
  }

  /// Converte valor para quilômetro inteiro positivo. Aceita int, double ou
  /// string com vírgula decimal brasileira. Retorna null se inválido (<=0).
  /// Ex: "1000" → 1000, "1000.5" → 1001, "1000,3" → 1000, "" → null, "0" → null.
  int? _parseKm(dynamic valor) {
    if (valor == null) return null;
    final str = valor.toString().trim().replaceAll(',', '.');
    final parsed = double.tryParse(str);
    if (parsed == null || parsed <= 0) return null;
    return parsed.round();
  }

  /// Modal de coleta de KM antes de finalizar (Série 1.5). Pede o KM final e,
  /// se o frete ainda não tem KM inicial, pede os dois. Valida números positivos
  /// e km_final > km_inicial. Retorna null se o usuário cancelar.
  Future<Map<String, int>?> _coletarKmFinalizacao(int? kmInicialExistente) {
    final precisaKmInicial = kmInicialExistente == null;
    final kmIniCtrl = TextEditingController();
    final kmFimCtrl = TextEditingController();
    return showDialog<Map<String, int>>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) {
        String? erro;
        return StatefulBuilder(
          builder: (ctx, setLocal) => AlertDialog(
            title: const Text('Finalizar Frete'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                    'Informe a quilometragem para registrar a média de consumo.'),
                const SizedBox(height: 12),
                if (precisaKmInicial)
                  TextField(
                    controller: kmIniCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: 'KM Inicial'),
                  )
                else ...[
                  Text('KM inicial registrado: $kmInicialExistente',
                      style: const TextStyle(fontWeight: FontWeight.w600)),
                  const SizedBox(height: 8),
                ],
                TextField(
                  controller: kmFimCtrl,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: 'KM Final'),
                ),
                if (erro != null) ...[
                  const SizedBox(height: 8),
                  Text(erro!,
                      style: const TextStyle(color: Colors.red, fontSize: 13)),
                ],
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Cancelar'),
              ),
              ElevatedButton(
                onPressed: () {
                  final kmFim = _parseKm(kmFimCtrl.text.trim());
                  final kmIni = _parseKm(kmIniCtrl.text.trim());
                  if (kmFim == null) {
                    setLocal(
                        () => erro = 'KM final inválido. Use apenas números.');
                    return;
                  }
                  if (precisaKmInicial && kmIni == null) {
                    setLocal(() =>
                        erro = 'KM inicial inválido. Use apenas números.');
                    return;
                  }
                  final int kmIniEfetivo;
                  if (precisaKmInicial) {
                    kmIniEfetivo = kmIni!;
                  } else {
                    kmIniEfetivo = kmInicialExistente;
                  }
                  if (kmFim <= kmIniEfetivo) {
                    setLocal(() =>
                        erro = 'KM final deve ser maior que o KM inicial.');
                    return;
                  }
                  final result = <String, int>{'km_final': kmFim};
                  if (precisaKmInicial) result['km_inicial'] = kmIni!;
                  Navigator.pop(ctx, result);
                },
                child: const Text('Finalizar'),
              ),
            ],
          ),
        );
      },
    );
  }

  Future<void> _finalizarFrete() async {
    final freteId = _frete['id']?.toString() ?? '';
    if (freteId.isEmpty) return;

    // Compatibilidade: a foto final é obrigatória no novo fluxo (que possui
    // foto inicial). Fretes legados sem path inicial continuam finalizáveis.
    File? fotoFinal;
    final exigeFotoFinal = _frete['foto_odometro_inicial_path'] != null &&
        _frete['foto_odometro_inicial_path'].toString().isNotEmpty &&
        (_frete['foto_odometro_final_path'] == null ||
            _frete['foto_odometro_final_path'].toString().isEmpty);
    if (exigeFotoFinal) {
      try {
        final picked = await ImagePicker().pickImage(
          source: ImageSource.camera,
          imageQuality: 75,
          maxWidth: 1800,
          maxHeight: 1800,
        );
        if (picked == null) return;
        fotoFinal = File(picked.path);
      } catch (e) {
        AppLogger.error('DetalheFrete', 'erro_foto_odometro_final', e);
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Erro ao acessar a câmera.')));
        }
        return;
      }
    }

    // Coleta de KM antes de finalizar (Série 1.5). Cancelar o modal não finaliza.
    final kmInicialExistente = _parseKm(_frete['km_inicial']);
    final kmColetado = await _coletarKmFinalizacao(kmInicialExistente);
    if (kmColetado == null) return;
    if (!mounted) return;

    AppLogger.action('finalizar_frete', params: {'frete_id': freteId});
    setState(() => _finalizando = true);
    try {
      if (fotoFinal != null) {
        final upload = await ApiService.uploadFotoOdometro(
            freteId, 'final', fotoFinal.path);
        if (!mounted) return;
        if (upload['ok'] != true) {
          if (upload['status'] == 0) {
            // Sem rede: foto + finalização vão para a fila offline assinada.
            await OfflineSync.addPendingTask(
              id: const Uuid().v4(),
              taskType: 'FOTO_ODOMETRO_FINAL',
              fields: {'frete_id': freteId},
              localPath: fotoFinal.path,
            );
            await OfflineSync.addPendingTask(
              id: const Uuid().v4(),
              taskType: 'FINALIZAR_FRETE',
              fields: {
                'frete_id': freteId,
                if (kmColetado['km_inicial'] != null)
                  'km_inicial': '${kmColetado['km_inicial']}',
                if (kmColetado['km_final'] != null)
                  'km_final': '${kmColetado['km_final']}',
              },
            );
            if (!mounted) return;
            setState(() => _frete['status'] = 'finalizacao_pendente');
            ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
                content: Text(
                    'Sem conexão: finalização registrada no aparelho e será enviada ao voltar o sinal (pendente de validação).')));
            Navigator.pop(context, true);
            return;
          }
          final msg = upload['message']?.toString() ??
              'Erro ao enviar foto do odômetro final.';
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text(msg)));
          return;
        }
        setState(() => _frete['foto_odometro_final_path'] = upload['path']);
      }
      final result = await ApiService.finalizarViagem(
        freteId,
        kmInicial: kmColetado['km_inicial'],
        kmFinal: kmColetado['km_final'],
      );
      if (!mounted) return;
      if (result != null && result['_error'] != true) {
        AppLogger.action('finalizar_frete_ok', params: {'frete_id': freteId});
        try {
          final fretesAtualizados = await ApiService.getFretes();
          await LocationTrackingService.reconcileWithFretes(fretesAtualizados);
        } catch (_) {
          // Se a reconciliacao falhar, a Home fara nova tentativa no refresh.
        }
        if (!mounted) return;
        // Atualiza o status local para 'finalizado' para que o botão não
        // reapareça caso a tela permaneça/seja reaberta com este snapshot.
        setState(() => _frete['status'] = 'finalizado');
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Frete finalizado com sucesso!')),
        );
        Navigator.pop(context, true);
      } else if (result?['status'] == 0) {
        await OfflineSync.addPendingTask(
          id: const Uuid().v4(),
          taskType: 'FINALIZAR_FRETE',
          fields: {
            'frete_id': freteId,
            if (kmColetado['km_inicial'] != null)
              'km_inicial': '${kmColetado['km_inicial']}',
            if (kmColetado['km_final'] != null)
              'km_final': '${kmColetado['km_final']}',
          },
        );
        if (!mounted) return;
        setState(() => _frete['status'] = 'finalizacao_pendente');
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text(
                'Sem conexão: finalização registrada no aparelho e será enviada ao voltar o sinal (pendente de validação).')));
        Navigator.pop(context, true);
      } else {
        final msg = result?['message'] ?? 'Erro ao finalizar.';
        AppLogger.warning('DetalheFrete', 'finalizar falhou: $msg');
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
      }
    } catch (e) {
      AppLogger.error('DetalheFrete', 'finalizarFrete exception', e);
    } finally {
      if (mounted) setState(() => _finalizando = false);
    }
  }

  double _soma(List<dynamic> items, String campo,
      {String? filtroStatus, String? quemPagou}) {
    double total = 0.0;
    for (final item in items) {
      if (filtroStatus != null && item['status'] != filtroStatus) continue;
      if (quemPagou != null && item['quem_pagou'] != quemPagou) continue;
      total += double.tryParse(item[campo]?.toString() ?? '0') ?? 0.0;
    }
    return total;
  }

  /// Soma lançamentos EFETIVADOS (aprovado/finalizado) de um determinado pagador.
  /// Usado no saldo do vinculado, que segue o painel: só conta o que foi aprovado
  /// (e 'finalizado', estado dos aprovados após o encerramento do frete).
  double _somaPorPagador(List<dynamic> items, String campo, String quemPagou) {
    double total = 0.0;
    for (final item in items) {
      final status = item['status'];
      if (status != 'aprovado' && status != 'finalizado') continue;
      if (item['quem_pagou'] != quemPagou) continue;
      total += double.tryParse(item[campo]?.toString() ?? '0') ?? 0.0;
    }
    return total;
  }

  // Menu de tipo do documento antes de escolher o arquivo (cte/mdfe/nfe/outro).
  Future<String?> _escolherTipoDocumento() {
    const opcoes = [
      ('cte', 'CT-e'),
      ('mdfe', 'MDF-e'),
      ('nfe', 'NF-e'),
      ('outro', 'Outro'),
    ];
    return showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text('Tipo do documento',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            ),
            for (final o in opcoes)
              ListTile(
                leading: const Icon(Icons.description_outlined),
                title: Text(o.$2),
                onTap: () => Navigator.pop(ctx, o.$1),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  // Origem do arquivo do documento: scanner, câmera (foto na hora), galeria ou
  // arquivo do dispositivo/drive (PDF/XML/imagem). Retorna
  // 'scan'|'camera'|'galeria'|'arquivo' ou null se o usuário fechar a folha.
  Future<String?> _escolherOrigemDocumento(
      {String titulo = 'Anexar documento'}) {
    return showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(titulo,
                  style: const TextStyle(
                      fontWeight: FontWeight.bold, fontSize: 16)),
            ),
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: const Text('Tirar foto agora'),
              subtitle:
                  const Text('Mais rápido', style: TextStyle(fontSize: 11)),
              onTap: () => Navigator.pop(ctx, 'camera'),
            ),
            ListTile(
              leading: const Icon(Icons.document_scanner_outlined),
              title: const Text('Escanear documento'),
              subtitle: const Text(
                  'Detecta as bordas; pode levar alguns segundos',
                  style: TextStyle(fontSize: 11)),
              onTap: () => Navigator.pop(ctx, 'scan'),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Escolher da galeria'),
              onTap: () => Navigator.pop(ctx, 'galeria'),
            ),
            ListTile(
              leading: const Icon(Icons.attach_file),
              title: const Text('Anexar arquivo (PDF, XML ou imagem)'),
              onTap: () => Navigator.pop(ctx, 'arquivo'),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  // Captura (câmera) ou seleciona (galeria) uma imagem e retorna o caminho, ou
  // null se cancelar/der erro. Mesmos limites das demais telas de foto do app.
  // Câmera (foto manual): PREVIEW no app antes de enviar (Usar/Refazer/Cancelar),
  // pois aqui o upload é imediato (não há formulário para revisar antes).
  Future<String?> _selecionarImagemDocumento(ImageSource source) async {
    if (source == ImageSource.camera) {
      return capturarFotoManualComPreview(context,
          imageQuality: 75, maxLado: 1800);
    }
    try {
      final picked = await ImagePicker().pickImage(
        source: source,
        imageQuality: 75,
        maxWidth: 1800,
        maxHeight: 1800,
      );
      return picked?.path;
    } catch (e) {
      AppLogger.error('DetalheFrete', 'image_picker documento', e);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(source == ImageSource.camera
                  ? 'Erro ao acessar a câmera.'
                  : 'Erro ao acessar a galeria.')),
        );
      }
      return null;
    }
  }

  // Seleciona um arquivo do dispositivo/drive (PDF, XML ou imagem) via
  // file_picker — mesma allowlist do backend. Retorna o caminho ou null.
  Future<String?> _selecionarArquivoDocumento() async {
    try {
      final escolhido = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: const ['pdf', 'xml', 'jpg', 'jpeg', 'png', 'webp'],
      );
      return escolhido?.files.single.path;
    } catch (e) {
      AppLogger.error('DetalheFrete', 'file_picker', e);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('Não foi possível abrir o seletor de arquivos.')),
        );
      }
      return null;
    }
  }

  Future<DocumentScanReviewResult?> _escanearMultipaginaParaPdf({
    required String fileName,
  }) async {
    if (mounted) setState(() => _enviandoDoc = true);
    final resultado = await DocumentScannerService.escanearDocumento(
      maxPaginas: 10,
      comoPdf: false,
    );
    if (!mounted) return null;
    setState(() => _enviandoDoc = false);

    if (resultado.cancelado) return null;
    if (!resultado.ok) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(resultado.mensagem ??
              'Não foi possível escanear o documento. Use câmera, galeria ou arquivo.'),
        ),
      );
      return null;
    }
    final review = await Navigator.push<DocumentScanReviewResult>(
      context,
      MaterialPageRoute(
        builder: (_) => DocumentScanReviewScreen(
          initialPages: resultado.caminhos,
          fileName: fileName,
        ),
      ),
    );
    return review;
  }

  Future<_DocumentoOutroMetadata?> _coletarMetadataOutro() async {
    final nomeCtrl = TextEditingController();
    final descCtrl = TextEditingController();
    try {
      while (mounted) {
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Documento Outro'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: nomeCtrl,
                  decoration:
                      const InputDecoration(labelText: 'Nome do documento'),
                  textCapitalization: TextCapitalization.sentences,
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: descCtrl,
                  decoration: const InputDecoration(labelText: 'Descrição'),
                  maxLines: 2,
                ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Cancelar'),
              ),
              ElevatedButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Continuar'),
              ),
            ],
          ),
        );
        if (!mounted) return null;
        if (ok != true) return null;
        final nome = nomeCtrl.text.trim();
        final desc = descCtrl.text.trim();
        if (nome.isNotEmpty || desc.isNotEmpty) {
          return _DocumentoOutroMetadata(
            nomeDocumento: nome.isEmpty ? null : nome,
            descricao: desc.isEmpty ? null : desc,
          );
        }
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('Informe nome ou descrição para documento Outro.')),
        );
      }
      return null;
    } finally {
      nomeCtrl.dispose();
      descCtrl.dispose();
    }
  }

  String _nomeArquivo(String caminho, String fallback) {
    final nome = caminho.split(RegExp(r'[\\/]')).last.trim();
    return nome.isEmpty ? fallback : nome;
  }

  Future<void> _previewLocal(String caminho, {String? mime}) async {
    await Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => DocumentPreviewScreen.local(
          title: 'Prévia',
          fileName: _nomeArquivo(caminho, 'documento'),
          localPath: caminho,
          mime: mime,
        ),
      ),
    );
  }

  // Envia os documentos selecionados para o frete e atualiza a lista.
  // Reaproveitado pelas quatro origens (scanner/câmera/galeria/arquivo); o
  // scanner pode devolver mais de uma página.
  Future<void> _enviarDocumentos(
    String tipo,
    List<String> caminhos, {
    _DocumentoOutroMetadata? metadata,
  }) async {
    if (caminhos.isEmpty) return;
    setState(() => _enviandoDoc = true);
    final freteId = _frete['id']?.toString() ?? '';

    var enviados = 0;
    String? ultimaMensagemErro;
    DocumentUploadController? retryController;
    for (final caminho in caminhos) {
      final controller = DocumentUploadController(
        DocumentUploadOperation.create(caminho),
      );
      final op = await controller.upload(
        uploader: (filePath, clientRequestId) =>
            ApiService.uploadDocumentoFrete(
          freteId,
          tipo,
          filePath,
          clientRequestId: clientRequestId,
          documentContractVersion: 2,
          nomeDocumento: metadata?.nomeDocumento,
          descricao: metadata?.descricao,
        ),
      );
      if (!mounted) return;
      if (op.state == DocumentUploadState.success) {
        enviados++;
      } else if (op.state == DocumentUploadState.retryableError) {
        // Sem rede: documento vai para a fila offline assinada.
        await OfflineSync.addPendingTask(
          id: const Uuid().v4(),
          taskType: 'DOCUMENTO_FRETE',
          fields: {
            'frete_id': freteId,
            'tipo_documento': tipo,
            if (metadata?.nomeDocumento != null)
              'nome_documento': metadata!.nomeDocumento!,
            if (metadata?.descricao != null)
              'descricao': metadata!.descricao!,
          },
          localPath: caminho,
        );
        enviados++;
        ultimaMensagemErro =
            'Sem conexão: documento guardado no aparelho e será enviado ao voltar o sinal.';
      } else {
        ultimaMensagemErro =
            op.lastFailure?.message ?? 'Erro ao anexar documento.';
      }
    }

    if (!mounted) return;
    setState(() => _enviandoDoc = false);
    if (enviados == caminhos.length) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(enviados == 1
                ? 'Documento anexado.'
                : '$enviados documentos anexados.')),
      );
      _fetchDetalhes();
    } else if (enviados > 0) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
            content: Text(
                '$enviados de ${caminhos.length} documentos anexados. Reenvie os demais.')),
      );
      _fetchDetalhes();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(ultimaMensagemErro ?? 'Erro ao anexar documento.'),
          action: retryController == null
              ? null
              : SnackBarAction(
                  label: 'Tentar novamente',
                  onPressed: () => _retryDocumento(
                    tipo: tipo,
                    metadata: metadata,
                    controller: retryController!,
                  ),
                ),
        ),
      );
    }
  }

  Future<void> _retryDocumento({
    required String tipo,
    required DocumentUploadController controller,
    _DocumentoOutroMetadata? metadata,
  }) async {
    if (_enviandoDoc) return;
    final freteId = _frete['id']?.toString() ?? '';
    setState(() => _enviandoDoc = true);
    final op = await controller.upload(
      uploader: (filePath, clientRequestId) => ApiService.uploadDocumentoFrete(
        freteId,
        tipo,
        filePath,
        clientRequestId: clientRequestId,
        documentContractVersion: 2,
        nomeDocumento: metadata?.nomeDocumento,
        descricao: metadata?.descricao,
      ),
    );
    if (!mounted) return;
    setState(() => _enviandoDoc = false);
    if (op.state == DocumentUploadState.success) {
      _snack('Documento anexado.');
      _fetchDetalhes();
    } else {
      _snack(op.lastFailure?.message ?? 'Erro ao anexar documento.');
    }
  }

  // Anexa um documento ao frete: escolhe o tipo (CT-e/MDF-e/NF-e/Outro), depois a
  // origem (scanner, câmera, galeria ou arquivo) e envia. Bucket privado no backend.
  Future<void> _anexarDocumento() async {
    final tipo = await _escolherTipoDocumento();
    if (tipo == null || !mounted) return;
    final metadata = tipo == 'outro' ? await _coletarMetadataOutro() : null;
    if (tipo == 'outro' && metadata == null) return;

    final origem = await _escolherOrigemDocumento();
    if (origem == null || !mounted) return;

    List<String>? caminhos;
    switch (origem) {
      case 'scan':
        final review = await _escanearMultipaginaParaPdf(
          fileName: '${tipo}_${DateTime.now().millisecondsSinceEpoch}.pdf',
        );
        caminhos = review == null ? null : [review.pdfPath];
        break;
      case 'camera':
        final caminho = await _selecionarImagemDocumento(ImageSource.camera);
        if (caminho != null) caminhos = [caminho];
        break;
      case 'galeria':
        final caminho = await _selecionarImagemDocumento(ImageSource.gallery);
        if (caminho != null) caminhos = [caminho];
        break;
      default:
        final caminho = await _selecionarArquivoDocumento();
        if (caminho != null) caminhos = [caminho];
    }
    if (caminhos == null || caminhos.isEmpty || !mounted) {
      return; // cancelou ou erro
    }

    await _previewLocal(caminhos.first);
    if (!mounted) return;
    await _enviarDocumentos(tipo, caminhos, metadata: metadata);
  }

  // Ao tocar num documento: busca signed URL curta, baixa para temp e abre
  // preview interno antes das ações secundárias.
  Future<void> _abrirCompartilharDocumento(Map<String, dynamic> doc) async {
    if (_abrindoDocId != null) return; // já há um download em andamento
    final docId = doc['id']?.toString() ?? '';
    if (docId.isEmpty) return;
    final freteId = _frete['id']?.toString() ?? '';

    setState(() => _abrindoDocId = docId);
    try {
      final nome = doc['nome_arquivo']?.toString();
      final nomeArquivo = (nome != null && nome.trim().isNotEmpty)
          ? nome.trim()
          : 'documento_$docId';
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => DocumentPreviewScreen.remote(
            title: nomeArquivo,
            fileName: nomeArquivo,
            mime: doc['mime']?.toString(),
            tempScope: 'frete_${freteId}_documentos',
            signedUrlProvider: () => ApiService.getDocumentoUrl(freteId, docId),
          ),
        ),
      );
    } catch (e) {
      AppLogger.error('DetalheFrete', 'abrir/compartilhar documento', e);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Não foi possível abrir o documento.')),
        );
      }
    } finally {
      if (mounted) setState(() => _abrindoDocId = null);
    }
  }

  void _snack(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  // ── Comprovação de entrega (ePOD, sem expor o termo ao motorista) ───────────
  // Captura foto/canhoto (scanner/câmera/galeria/arquivo). Retorna caminhos ou null.
  Future<List<String>?> _capturarComprovante() async {
    final origem =
        await _escolherOrigemDocumento(titulo: 'Adicionar comprovante');
    if (origem == null || !mounted) return null;
    switch (origem) {
      case 'scan':
        final review = await _escanearMultipaginaParaPdf(
          fileName: 'comprovante_${DateTime.now().millisecondsSinceEpoch}.pdf',
        );
        return review == null ? null : [review.pdfPath];
      case 'camera':
        final c = await _selecionarImagemDocumento(ImageSource.camera);
        return c == null ? null : [c];
      case 'galeria':
        final c = await _selecionarImagemDocumento(ImageSource.gallery);
        return c == null ? null : [c];
      default:
        final c = await _selecionarArquivoDocumento();
        return c == null ? null : [c];
    }
  }

  // Diálogo opcional (quem recebeu + observação) antes de registrar a comprovação.
  Future<Map<String, String>?> _coletarDadosComprovacao() async {
    final recebidoCtrl = TextEditingController();
    final obsCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Comprovar entrega'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: recebidoCtrl,
              decoration:
                  const InputDecoration(labelText: 'Quem recebeu (opcional)'),
              textCapitalization: TextCapitalization.words,
            ),
            const SizedBox(height: 8),
            TextField(
              controller: obsCtrl,
              decoration:
                  const InputDecoration(labelText: 'Observação (opcional)'),
              maxLines: 2,
            ),
          ],
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Cancelar')),
          ElevatedButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Continuar')),
        ],
      ),
    );
    if (ok != true) return null;
    return {'recebido_por': recebidoCtrl.text, 'observacao': obsCtrl.text};
  }

  // Fluxo: coleta dados (se ainda não comprovado) → registra → captura e anexa a
  // evidência → atualiza. Anti-duplicação: 1 comprovação por frete (409 do backend
  // não é erro fatal — segue para anexar). _enviandoEpod trava toques repetidos.
  Future<void> _comprovarEntrega() async {
    if (_enviandoEpod) return;
    final freteId = _frete['id']?.toString() ?? '';
    if (freteId.isEmpty) return;

    // Se já há comprovação, a ação é anexar evidência à existente (1 por frete).
    var jaExistia = _epod != null;

    if (_epod == null) {
      final dados = await _coletarDadosComprovacao();
      if (dados == null || !mounted) return;
      setState(() => _enviandoEpod = true);
      final reg = await ApiService.registrarEpod(freteId,
          recebidoPor: dados['recebido_por'], observacao: dados['observacao']);
      if (!mounted) return;
      setState(() => _enviandoEpod = false);
      if (reg['ok'] != true) {
        if (reg['status'] == 0) {
          await OfflineSync.addPendingTask(
            id: const Uuid().v4(),
            taskType: 'EPOD_REGISTRO',
            fields: {
              'frete_id': freteId,
              if ((dados['recebido_por'] ?? '').isNotEmpty)
                'recebido_por': dados['recebido_por']!,
              if ((dados['observacao'] ?? '').isNotEmpty)
                'observacao': dados['observacao']!,
            },
          );
          jaExistia = true; // registro na fila; evidência entra depois dele
        } else if (reg['status'] == 409) {
          // 409 = já existe comprovação (estado desatualizado). NÃO diz "enviado"
          // genérico: recarrega o estado real e segue anexando à existente.
          jaExistia = true;
          await _fetchDetalhes(silent: true);
          if (!mounted) return;
        } else {
          _snack(
              reg['message']?.toString() ?? 'Erro ao registrar a comprovação.');
          return;
        }
      }
    }

    final caminhos = await _capturarComprovante();
    if (caminhos == null || caminhos.isEmpty || !mounted) {
      _fetchDetalhes(
          silent: true); // comprovação pode ter sido registrada sem evidência
      return;
    }

    setState(() => _enviandoEpod = true);
    var enviadas = 0;
    String? erro;
    for (final caminho in caminhos) {
      final controller = DocumentUploadController(
        DocumentUploadOperation.create(caminho),
      );
      final op = await controller.upload(
        uploader: (filePath, clientRequestId) => ApiService.uploadEvidenciaEpod(
          freteId,
          filePath,
          clientRequestId: clientRequestId,
        ),
      );
      if (!mounted) return;
      if (op.state == DocumentUploadState.success) {
        enviadas++;
      } else if (op.state == DocumentUploadState.retryableError) {
        await OfflineSync.addPendingTask(
          id: const Uuid().v4(),
          taskType: 'EPOD_EVIDENCIA',
          fields: {'frete_id': freteId},
          localPath: caminho,
        );
        enviadas++;
        erro =
            'Sem conexão: comprovante guardado no aparelho e será enviado ao voltar o sinal.';
      } else {
        erro = op.lastFailure?.message;
      }
    }
    if (!mounted) return;
    setState(() => _enviandoEpod = false);
    if (enviadas > 0) {
      _snack(jaExistia
          ? 'Este frete já possui comprovação. O arquivo foi anexado ao comprovante existente.'
          : 'Comprovante enviado. Aguardando validação.');
    } else {
      _snack(erro ?? 'Erro ao enviar o comprovante. Tente novamente.');
    }
    _fetchDetalhes(silent: true);
  }

  // Abre uma evidência com preview interno antes das ações secundárias.
  Future<void> _abrirEvidenciaEpod(Map<String, dynamic> ev) async {
    if (_abrindoEvidId != null) return;
    final evidId = ev['id']?.toString() ?? '';
    if (evidId.isEmpty) return;
    final freteId = _frete['id']?.toString() ?? '';
    setState(() => _abrindoEvidId = evidId);
    try {
      final nome = ev['nome_arquivo']?.toString();
      final nomeArquivo = (nome != null && nome.trim().isNotEmpty)
          ? nome.trim()
          : 'evidencia_$evidId';
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => DocumentPreviewScreen.remote(
            title: nomeArquivo,
            fileName: nomeArquivo,
            mime: ev['mime']?.toString(),
            tempScope: 'frete_${freteId}_epod',
            signedUrlProvider: () =>
                ApiService.getEvidenciaEpodUrl(freteId, evidId),
          ),
        ),
      );
    } catch (e) {
      AppLogger.error('DetalheFrete', 'abrir evidencia epod', e);
      if (mounted) _snack('Não foi possível abrir o comprovante.');
    } finally {
      if (mounted) setState(() => _abrindoEvidId = null);
    }
  }

  Widget _secaoComprovacao() {
    final epod = _epod;
    final temComprovacao = epod != null;
    final status = epod?['status']?.toString();
    final limiteArquivosAtingido = _evidenciasEpod.length >= 10;

    String statusTexto;
    Color statusCor;
    IconData statusIcone;
    if (status == 'validado') {
      statusTexto = 'Validada';
      statusCor = const Color(0xFF1B5E20);
      statusIcone = Icons.verified_outlined;
    } else if (status == 'rejeitado') {
      statusTexto = 'Rejeitada';
      statusCor = Colors.red.shade700;
      statusIcone = Icons.error_outline;
    } else if (status == 'parcial') {
      statusTexto = 'Parcial';
      statusCor = Colors.blue.shade700;
      statusIcone = Icons.hourglass_bottom_outlined;
    } else {
      statusTexto = 'Aguardando validação';
      statusCor = Colors.orange.shade800;
      statusIcone = Icons.hourglass_top_outlined;
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.assignment_turned_in_outlined,
                    color: Color(0xFF1B5E20)),
                const SizedBox(width: 8),
                const Expanded(
                  child: Text('Comprovante de entrega',
                      style:
                          TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
                ),
                if (temComprovacao) ...[
                  Icon(statusIcone, size: 16, color: statusCor),
                  const SizedBox(width: 4),
                  Text(statusTexto,
                      style: TextStyle(
                          color: statusCor,
                          fontWeight: FontWeight.w600,
                          fontSize: 12)),
                ],
              ],
            ),
            const Divider(),
            if (epod == null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Text('Entrega ainda não comprovada.',
                    style:
                        TextStyle(color: Colors.grey.shade600, fontSize: 13)),
              )
            else ...[
              if ((epod['recebido_por']?.toString() ?? '').isNotEmpty)
                Text('Recebido por: ${epod['recebido_por']}',
                    style: const TextStyle(fontSize: 13)),
              if ((epod['observacao']?.toString() ?? '').isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Text('Observação: ${epod['observacao']}',
                      style: const TextStyle(fontSize: 13)),
                ),
              if (status == 'rejeitado' &&
                  (epod['motivo_rejeicao']?.toString() ?? '').isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text('Motivo: ${epod['motivo_rejeicao']}',
                      style:
                          TextStyle(fontSize: 13, color: Colors.red.shade700)),
                ),
              const SizedBox(height: 6),
              Text('Arquivos enviados (${_evidenciasEpod.length})',
                  style: TextStyle(
                      fontSize: 12,
                      color: Colors.grey.shade600,
                      fontWeight: FontWeight.w600)),
              ..._evidenciasEpod.map((e) {
                final m = e as Map<String, dynamic>;
                final id = m['id']?.toString() ?? '';
                final abrindo = _abrindoEvidId == id;
                final st = m['status']?.toString() ?? 'pendente';
                final stTxt = st == 'aprovada'
                    ? 'Aprovada'
                    : st == 'rejeitada'
                        ? 'Rejeitada'
                        : 'Pendente';
                final stCor = st == 'aprovada'
                    ? const Color(0xFF1B5E20)
                    : st == 'rejeitada'
                        ? Colors.red.shade700
                        : Colors.orange.shade800;
                final motivo = m['motivo_rejeicao']?.toString() ?? '';
                return ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: const Icon(Icons.image_outlined),
                  title: Text(m['nome_arquivo']?.toString() ?? 'Comprovante'),
                  subtitle: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(stTxt,
                          style: TextStyle(
                              color: stCor,
                              fontWeight: FontWeight.w600,
                              fontSize: 12)),
                      if (st == 'rejeitada' && motivo.isNotEmpty)
                        Text('Motivo: $motivo',
                            style: TextStyle(
                                color: Colors.red.shade700, fontSize: 11)),
                    ],
                  ),
                  trailing: abrindo
                      ? const SizedBox(
                          height: 18,
                          width: 18,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.ios_share,
                          color: Color(0xFF1B5E20), size: 20),
                  onTap: _abrindoEvidId != null
                      ? null
                      : () => _abrirEvidenciaEpod(m),
                );
              }),
            ],
            const SizedBox(height: 6),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton.icon(
                icon: _enviandoEpod
                    ? const SizedBox(
                        height: 16,
                        width: 16,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white))
                    : Icon(temComprovacao
                        ? Icons.add_a_photo_outlined
                        : Icons.assignment_turned_in_outlined),
                label:
                    Text(_enviandoEpod ? 'Enviando…' : 'Adicionar comprovante'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF1B5E20),
                  foregroundColor: Colors.white,
                ),
                onPressed: _enviandoEpod || limiteArquivosAtingido
                    ? null
                    : _comprovarEntrega,
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                limiteArquivosAtingido
                    ? 'Limite de 10 arquivos atingido para este comprovante.'
                    : !temComprovacao
                        ? 'Registre a entrega com foto/canhoto. O administrador valida no painel.'
                        : status == 'rejeitado'
                            ? 'Comprovação rejeitada. Envie um novo arquivo.'
                            : 'Novos arquivos são anexados a esta comprovação. O administrador valida cada um no painel.',
                style: TextStyle(color: Colors.grey.shade500, fontSize: 11),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _secaoDocumentos() {
    IconData iconePorMime(String? mime) {
      if (mime == null) return Icons.insert_drive_file_outlined;
      if (mime.contains('pdf')) return Icons.picture_as_pdf_outlined;
      if (mime.contains('xml')) return Icons.code_outlined;
      if (mime.startsWith('image/')) return Icons.image_outlined;
      return Icons.insert_drive_file_outlined;
    }

    String rotuloTipo(String? tipo) {
      switch (tipo) {
        case 'cte':
          return 'CT-e';
        case 'mdfe':
          return 'MDF-e';
        case 'nfe':
          return 'NF-e';
        default:
          return 'Outro';
      }
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.folder_open_outlined,
                    color: Color(0xFF1B5E20)),
                const SizedBox(width: 8),
                const Text('Documentos',
                    style:
                        TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
                const Spacer(),
                Text('${_documentos.length}',
                    style: TextStyle(color: Colors.grey.shade600)),
              ],
            ),
            const Divider(),
            if (_documentos.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Text('Nenhum documento anexado.',
                    style:
                        TextStyle(color: Colors.grey.shade600, fontSize: 13)),
              )
            else
              ..._documentos.map((d) {
                final m = d as Map<String, dynamic>;
                final docId = m['id']?.toString() ?? '';
                final abrindo = _abrindoDocId == docId;
                return ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: Icon(iconePorMime(m['mime']?.toString())),
                  title: Text(m['nome_arquivo']?.toString() ??
                      rotuloTipo(m['tipo']?.toString())),
                  subtitle: Text(rotuloTipo(m['tipo']?.toString())),
                  trailing: abrindo
                      ? const SizedBox(
                          height: 18,
                          width: 18,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.ios_share,
                          color: Color(0xFF1B5E20), size: 20),
                  // Um download por vez: desabilita o toque enquanto outro abre.
                  onTap: _abrindoDocId != null
                      ? null
                      : () => _abrirCompartilharDocumento(m),
                );
              }),
            const SizedBox(height: 6),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                icon: _enviandoDoc
                    ? const SizedBox(
                        height: 16,
                        width: 16,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.attach_file),
                label: Text(_enviandoDoc ? 'Processando…' : 'Anexar documento'),
                onPressed: _enviandoDoc ? null : _anexarDocumento,
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                  'PDF, XML ou imagem. Toque no documento para abrir ou compartilhar.',
                  style: TextStyle(color: Colors.grey.shade500, fontSize: 11)),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final f = _frete;
    final origem = f['origem'] ?? '-';
    final destino = f['destino'] ?? '-';

    return Scaffold(
      appBar: AppBar(
          title: Text('$origem → $destino', overflow: TextOverflow.ellipsis)),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error.isNotEmpty
              ? Center(
                  child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(_error),
                    const SizedBox(height: 12),
                    ElevatedButton(
                        onPressed: _fetchDetalhes,
                        child: const Text('Tentar novamente')),
                  ],
                ))
              : RefreshIndicator(
                  onRefresh: _fetchDetalhes,
                  child: SingleChildScrollView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _cardFrete(f),
                        const SizedBox(height: 16),
                        if (_despesas.isNotEmpty) ...[
                          _secaoLancamentos('Despesas', _despesas, 'valor'),
                          const SizedBox(height: 12),
                        ],
                        if (_abastecimentos.isNotEmpty) ...[
                          _secaoLancamentos(
                              'Abastecimentos', _abastecimentos, 'valor_total'),
                          const SizedBox(height: 12),
                        ],
                        if (_vales.isNotEmpty) ...[
                          _secaoLancamentos('Vales', _vales, 'valor'),
                          const SizedBox(height: 12),
                        ],
                        _secaoDocumentos(),
                        const SizedBox(height: 12),
                        _secaoComprovacao(),
                        const SizedBox(height: 12),
                        if (_deveMostrarSecaoRastreamento(
                            LocationTrackingService.snapshot.value)) ...[
                          _secaoRastreamento(),
                          const SizedBox(height: 12),
                        ],
                        _cardResumo(f),
                        const SizedBox(height: 16),
                        if (_podeRastrearViagem) ...[
                          SizedBox(
                            height: 48,
                            child: OutlinedButton.icon(
                              icon: _relatandoEstrada
                                  ? const SizedBox(
                                      height: 18,
                                      width: 18,
                                      child: CircularProgressIndicator(
                                          strokeWidth: 2))
                                  : const Icon(Icons.add_road_outlined),
                              label: const Text('RELATAR ESTRADA'),
                              onPressed: _relatandoEstrada
                                  ? null
                                  : _abrirRelatoEstrada,
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],
                        if (_podeFinalizar())
                          SizedBox(
                            height: 48,
                            child: ElevatedButton.icon(
                              icon: _finalizando
                                  ? const SizedBox(
                                      height: 18,
                                      width: 18,
                                      child: CircularProgressIndicator(
                                          strokeWidth: 2, color: Colors.white))
                                  : const Icon(Icons.check_circle_outline),
                              label: const Text('FINALIZAR FRETE'),
                              style: ElevatedButton.styleFrom(
                                  backgroundColor: Colors.green.shade700),
                              onPressed: _finalizando ? null : _finalizarFrete,
                            ),
                          )
                        else if (_frete['status'] != 'finalizado' &&
                            _frete['status'] != 'cancelado')
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Row(
                              children: [
                                Icon(Icons.lock_outline,
                                    color: Colors.grey.shade500, size: 14),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    'Finalização pelo app não autorizada. Contate o administrador.',
                                    style: TextStyle(
                                        color: Colors.grey.shade600,
                                        fontSize: 13),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        const SizedBox(height: 24),
                      ],
                    ),
                  ),
                ),
    );
  }

  Widget _cardFrete(Map<String, dynamic> f) {
    final data = f['data'] != null
        ? DateFormat('dd/MM/yyyy').format(DateTime.parse(f['data']))
        : '--';
    final status = f['status'] ?? 'pendente';
    final valorFrete =
        double.tryParse(f['valor_frete']?.toString() ?? '0') ?? 0.0;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.local_shipping_outlined,
                    color: Color(0xFF1B5E20)),
                const SizedBox(width: 8),
                const Text('Dados do Frete',
                    style:
                        TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                const Spacer(),
                _badge(status),
              ],
            ),
            const Divider(),
            _linhaDado('Data', data),
            _linhaDado('Origem', f['origem'] ?? '--'),
            _linhaDado('Destino', f['destino'] ?? '--'),
            if (f['placa'] != null) _linhaDado('Placa', f['placa']),
            // P2 — visibilidade financeira: o backend omite valor_frete quando o
            // motorista não pode ver o bruto (commission_only). Só exibe a linha
            // quando o campo veio na resposta (não redigido).
            if (_isAutonomo && f['valor_frete'] != null)
              _linhaDado('Valor', 'R\$ ${valorFrete.toStringAsFixed(2)}'),
            if (f['quem_recebeu'] != null)
              _linhaDado('Quem recebeu', f['quem_recebeu']),
          ],
        ),
      ),
    );
  }

  Widget _secaoLancamentos(
      String titulo, List<dynamic> items, String campoValor) {
    final aprovados = items.where((i) => i['status'] == 'aprovado').toList();
    final pendentes = items.where((i) => i['status'] == 'pendente').toList();
    final rejeitados = items.where((i) => i['status'] == 'rejeitado').toList();

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(titulo,
                style:
                    const TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
            const Divider(),
            if (aprovados.isNotEmpty)
              _subSecao('Aprovados', aprovados, campoValor, Colors.green),
            if (pendentes.isNotEmpty)
              _subSecao('Pendentes', pendentes, campoValor, Colors.orange),
            if (rejeitados.isNotEmpty)
              _subSecao('Rejeitados', rejeitados, campoValor, Colors.red),
          ],
        ),
      ),
    );
  }

  Widget _subSecao(
      String label, List<dynamic> items, String campoValor, Color cor) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Text(label,
              style: TextStyle(
                  color: cor, fontSize: 13, fontWeight: FontWeight.w600)),
        ),
        ...items.map((item) {
          final val =
              double.tryParse(item[campoValor]?.toString() ?? '0') ?? 0.0;
          final desc =
              item['descricao'] ?? item['posto'] ?? item['tipo'] ?? '-';
          final obs = item['obs_resolucao'] as String?;
          return Padding(
            padding: const EdgeInsets.only(left: 8, bottom: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                        child:
                            Text(desc, style: const TextStyle(fontSize: 14))),
                    Text('R\$ ${val.toStringAsFixed(2)}',
                        style: TextStyle(fontSize: 14, color: cor)),
                  ],
                ),
                if (obs != null && obs.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(
                      'Obs: $obs',
                      style: TextStyle(
                          fontSize: 13,
                          color: Colors.grey.shade600,
                          fontStyle: FontStyle.italic),
                    ),
                  ),
              ],
            ),
          );
        }),
        const SizedBox(height: 4),
      ],
    );
  }

  Widget _cardResumo(Map<String, dynamic> f) {
    // Frete cancelado: NÃO exibir comissão/saldo/resultado — o frete não tem valor
    // financeiro válido. Substitui o resumo financeiro por um aviso claro. Os dados do
    // frete (_cardFrete) e os lançamentos seguem visíveis. Espelha a regra do
    // finance_provider, que já exclui cancelados das somas gerais.
    if ((f['status'] ?? '') == 'cancelado') {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              const Icon(Icons.block, color: Colors.red),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Frete cancelado — fora dos cálculos financeiros.',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                    color: Theme.of(context).colorScheme.onSurface,
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    }

    final valorFrete =
        double.tryParse(f['valor_frete']?.toString() ?? '0') ?? 0.0;

    // Alinhado com FinanceProvider: vinculado só deduz lancamentos pagos pelo
    // proprietario (quem_pagou == 'proprietario'); autonomo deduz todos.
    final quemPagouFilter = _isAutonomo ? null : 'proprietario';
    final despesasAprov = _soma(_despesas, 'valor',
        filtroStatus: 'aprovado', quemPagou: quemPagouFilter);
    final abastAprov = _soma(_abastecimentos, 'valor_total',
        filtroStatus: 'aprovado', quemPagou: quemPagouFilter);
    final valesAprov = _soma(_vales, 'valor',
        filtroStatus: 'aprovado', quemPagou: quemPagouFilter);
    final totalDeducoes = despesasAprov + abastAprov + valesAprov;

    final pendentes = _despesas.where((i) => i['status'] == 'pendente').length +
        _abastecimentos.where((i) => i['status'] == 'pendente').length +
        _vales.where((i) => i['status'] == 'pendente').length;
    final rejeitados =
        _despesas.where((i) => i['status'] == 'rejeitado').length +
            _abastecimentos.where((i) => i['status'] == 'rejeitado').length +
            _vales.where((i) => i['status'] == 'rejeitado').length;

    if (_isAutonomo) {
      // Autônomo: Faturamento - Despesas = Resultado
      final resultado = valorFrete - totalDeducoes;
      return Card(
        // sem color explícita → segue tema (evita fundo verde-escuro no dark mode)
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Resumo do Frete',
                  style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                      color: Theme.of(context).colorScheme.onSurface)),
              const Divider(),
              _linhaResumo('Valor do Frete', valorFrete),
              _linhaResumo('Despesas aprovadas', -despesasAprov,
                  color: Colors.red),
              _linhaResumo('Abastecimentos aprovados', -abastAprov,
                  color: Colors.red),
              if (valesAprov > 0)
                _linhaResumo('Vales aprovados', -valesAprov, color: Colors.red),
              const Divider(),
              _linhaResumo('Resultado', resultado,
                  color: resultado >= 0 ? Colors.green : Colors.red,
                  bold: true),
              _avisosPendentes(pendentes, rejeitados),
            ],
          ),
        ),
      );
    }

    // Vinculado (igual ao painel): comissão + reembolsos − adiantamentos.
    //   • comissão = % do valor do frete (crédito);
    //   • reembolso = despesas + abastecimentos pagos PELO MOTORISTA (crédito);
    //   • adiantamentos = vales pagos PELA EMPRESA (desconto);
    //   • despesas/abast pagos pela EMPRESA NÃO reduzem a comissão do motorista.
    // Só entram lançamentos efetivados (aprovado/finalizado); pendentes/rejeitados ficam fora.
    final pct = _percentualComissao;
    // P2 — visibilidade financeira: quando o backend redige o valor bruto do frete
    // (commission_only), ele fornece `comissao_valor` já calculada. Preferimos esse
    // valor para o motorista ver a própria comissão sem expor o bruto.
    final comissaoBackend =
        double.tryParse(f['comissao_valor']?.toString() ?? '');
    final comissao = comissaoBackend ?? (valorFrete * (pct / 100));
    final reembolso = _somaPorPagador(_despesas, 'valor', 'motorista') +
        _somaPorPagador(_abastecimentos, 'valor_total', 'motorista');
    final adiantamentos = _somaPorPagador(_vales, 'valor', 'proprietario');
    final saldoLiquido = comissao + reembolso - adiantamentos;

    return Card(
      // sem color explícita → segue tema (evita fundo escuro no dark mode), igual ao autônomo
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Resumo da Viagem',
                style: TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                    color: Theme.of(context).colorScheme.onSurface)),
            const Divider(),
            if (_salarioFechado)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: Text(
                    'Viagem registrada. O acerto é feito pela empresa.'),
              )
            else ...[
            _linhaResumo('Comissão ($pct%)', comissao, color: Colors.blue),
            if (reembolso > 0)
              _linhaResumo('Reembolso (pago por você)', reembolso,
                  color: Colors.green),
            if (adiantamentos > 0)
              _linhaResumo('Vales / adiantamentos', -adiantamentos,
                  color: Colors.red),
            const Divider(),
            _linhaResumo('Saldo Líquido', saldoLiquido,
                color: saldoLiquido >= 0 ? Colors.green : Colors.red,
                bold: true),
            ],
            _avisosPendentes(pendentes, rejeitados),
          ],
        ),
      ),
    );
  }

  Widget _avisosPendentes(int pendentes, int rejeitados) {
    return Column(
      children: [
        if (pendentes > 0)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(
              children: [
                Icon(Icons.warning_amber_outlined,
                    color: Colors.orange.shade700, size: 16),
                const SizedBox(width: 4),
                Text('$pendentes lançamento(s) pendente(s)',
                    style:
                        TextStyle(color: Colors.orange.shade700, fontSize: 13)),
              ],
            ),
          ),
        if (rejeitados > 0)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Row(
              children: [
                const Icon(Icons.cancel_outlined, color: Colors.red, size: 16),
                const SizedBox(width: 4),
                Text('$rejeitados lançamento(s) rejeitado(s)',
                    style: const TextStyle(color: Colors.red, fontSize: 13)),
              ],
            ),
          ),
      ],
    );
  }

  Widget _linhaResumo(String label, double valor,
      {Color? color, bool bold = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label,
              style: TextStyle(
                  fontWeight: bold ? FontWeight.bold : FontWeight.normal,
                  fontSize: 14)),
          Text(
            'R\$ ${valor.abs().toStringAsFixed(2)}',
            style: TextStyle(
              color: color ?? Theme.of(context).colorScheme.onSurface,
              fontWeight: bold ? FontWeight.bold : FontWeight.normal,
              fontSize: 14,
            ),
          ),
        ],
      ),
    );
  }

  Widget _linhaDado(String label, String valor) {
    final corLabel =
        Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.75);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
              width: 130,
              child:
                  Text(label, style: TextStyle(color: corLabel, fontSize: 15))),
          Expanded(child: Text(valor, style: const TextStyle(fontSize: 15))),
        ],
      ),
    );
  }

  Widget _badge(String status) {
    final color = _corStatus(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
          color: color.withValues(alpha: 0.15),
          borderRadius: BorderRadius.circular(6)),
      child: Text(status,
          style: TextStyle(
              color: color, fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }

  Color _corStatus(String status) {
    switch (status) {
      case 'finalizado':
        return Colors.green;
      case 'em_viagem':
        return Colors.blue;
      case 'cancelado':
        return Colors.red;
      default:
        return Colors.orange;
    }
  }
}
