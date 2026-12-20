import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:sqflite/sqflite.dart';
import 'package:path/path.dart';
import 'package:path_provider/path_provider.dart';
import 'package:geolocator/geolocator.dart';
import '../utils/regime_motorista.dart';
import 'api_service.dart';
import 'app_logger.dart';

/// Fila offline persistente e assinada (anti-fraude, 2026-12-20).
///
/// Cada registro nasce com horário, localização (best-effort), sequência
/// crescente do aparelho, hash do conteúdo + hash do registro anterior
/// (cadeia: apagar/alterar um registro quebra os seguintes) e assinatura
/// HMAC com chave guardada no armazenamento seguro do aparelho. Arquivos
/// são copiados para pasta persistente do app (cache pode ser limpo).
/// O servidor confere duplicidade/ordem/horário/distância-tempo/KM e marca
/// divergência como pendente de validação do gestor.
class OfflineSync {
  static Database? _database;
  static const _storage = FlutterSecureStorage();
  static const _chaveKey = 'offline_hmac_key';

  static Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDB();
    return _database!;
  }

  static Future<Database> _initDB() async {
    String path = join(await getDatabasesPath(), 'offline_sync.db');
    return await openDatabase(
      path,
      version: 3,
      onCreate: (db, version) async {
        await db.execute('''
          CREATE TABLE sync_queue (
            id TEXT PRIMARY KEY,
            task_type TEXT,
            fields TEXT,
            local_path TEXT,
            attempts INTEGER DEFAULT 0,
            status TEXT DEFAULT 'pending',
            criado_em TEXT,
            latitude REAL,
            longitude REAL,
            sequencia INTEGER,
            hash TEXT,
            hash_anterior TEXT,
            assinatura TEXT,
            device_id TEXT,
            arquivo_hash TEXT
          )
        ''');
      },
      onUpgrade: (db, oldVersion, newVersion) async {
        if (oldVersion < 2) {
          await db.execute('ALTER TABLE sync_queue ADD COLUMN criado_em TEXT');
          await db.execute('ALTER TABLE sync_queue ADD COLUMN latitude REAL');
          await db.execute('ALTER TABLE sync_queue ADD COLUMN longitude REAL');
        }
        if (oldVersion < 3) {
          for (final col in [
            'sequencia INTEGER', 'hash TEXT', 'hash_anterior TEXT',
            'assinatura TEXT', 'device_id TEXT', 'arquivo_hash TEXT',
          ]) {
            await db.execute('ALTER TABLE sync_queue ADD COLUMN $col');
          }
        }
      },
    );
  }

  static Future<String> _chaveAparelho() async {
    var chave = await _storage.read(key: _chaveKey);
    if (chave == null || chave.isEmpty) {
      final rnd = Random.secure();
      chave = base64Encode(List<int>.generate(32, (_) => rnd.nextInt(256)));
      await _storage.write(key: _chaveKey, value: chave);
    }
    return chave;
  }

  /// Hash canônico do registro (puro/testável).
  static String hashRegistro({
    required String id,
    required String taskType,
    required Map<String, String> fields,
    required String criadoEm,
    required int sequencia,
    required String hashAnterior,
    String arquivoHash = '',
  }) {
    final chaves = fields.keys.toList()..sort();
    final canonico = [
      id, taskType, criadoEm, '$sequencia', hashAnterior, arquivoHash,
      ...chaves.map((k) => '$k=${fields[k]}'),
    ].join('|');
    return sha256.convert(utf8.encode(canonico)).toString();
  }

  static String assinar(String chaveBase64, String hash) {
    final hmac = Hmac(sha256, base64Decode(chaveBase64));
    return hmac.convert(utf8.encode(hash)).toString();
  }

  static Future<String> _copiarArquivoPersistente(String id, String origem) async {
    try {
      final dir = await getApplicationDocumentsDirectory();
      final pasta = Directory(join(dir.path, 'offline_files'));
      await pasta.create(recursive: true);
      final destino = join(pasta.path, '${id}_${basename(origem)}');
      await File(origem).copy(destino);
      return destino;
    } catch (_) {
      return origem;
    }
  }

  static Future<void> addPendingTask({
    required String id,
    required String taskType,
    required Map<String, String> fields,
    String localPath = '',
  }) async {
    final db = await database;
    final agora = DateTime.now();
    double? latitude;
    double? longitude;
    try {
      final pos = await Geolocator.getLastKnownPosition()
          .timeout(const Duration(seconds: 3));
      latitude = pos?.latitude;
      longitude = pos?.longitude;
    } catch (_) {}
    final carimbados = comRegistroOffline(
      fields,
      registradoEm: agora,
      latitude: latitude,
      longitude: longitude,
    );

    // Arquivo persistente + hash do arquivo.
    var caminhoFinal = localPath;
    var arquivoHash = '';
    if (localPath.isNotEmpty) {
      caminhoFinal = await _copiarArquivoPersistente(id, localPath);
      try {
        arquivoHash = sha256.convert(await File(caminhoFinal).readAsBytes()).toString();
      } catch (_) {}
    }

    // Sequência + cadeia de hashes a partir do último registro da fila.
    final ultimos = await db.query('sync_queue',
        columns: ['sequencia', 'hash'], orderBy: 'sequencia DESC', limit: 1);
    final sequencia = ((ultimos.isEmpty ? null : ultimos.first['sequencia'] as int?) ?? 0) + 1;
    final hashAnterior = (ultimos.isEmpty ? null : ultimos.first['hash'] as String?) ?? '';
    final criadoEm = agora.toUtc().toIso8601String();
    final deviceId = await ApiService.currentDeviceId();
    final hash = hashRegistro(
      id: id, taskType: taskType, fields: carimbados, criadoEm: criadoEm,
      sequencia: sequencia, hashAnterior: hashAnterior, arquivoHash: arquivoHash,
    );
    final assinatura = assinar(await _chaveAparelho(), hash);

    carimbados.addAll({
      'offline': 'true',
      'client_request_id': id,
      'offline_device_id': deviceId,
      'offline_sequencia': '$sequencia',
      'offline_registrado_em': criadoEm,
      if (latitude != null) 'offline_latitude': '$latitude',
      if (longitude != null) 'offline_longitude': '$longitude',
      'offline_hash': hash,
      'offline_hash_anterior': hashAnterior,
      'offline_assinatura': assinatura,
      if (arquivoHash.isNotEmpty) 'offline_arquivo_hash': arquivoHash,
    });

    await db.insert('sync_queue', {
      'id': id,
      'task_type': taskType,
      'fields': jsonEncode(carimbados),
      'local_path': caminhoFinal,
      'attempts': 0,
      'status': 'pending',
      'criado_em': criadoEm,
      'latitude': latitude,
      'longitude': longitude,
      'sequencia': sequencia,
      'hash': hash,
      'hash_anterior': hashAnterior,
      'assinatura': assinatura,
      'device_id': deviceId,
      'arquivo_hash': arquivoHash,
    }, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  static Future<int> pendentes() async {
    final db = await database;
    final r = await db.rawQuery(
        "SELECT COUNT(*) c FROM sync_queue WHERE status = 'pending'");
    return (r.first['c'] as int?) ?? 0;
  }

  static bool _sincronizando = false;

  static Future<void> syncPendingTasks() async {
    if (_sincronizando) return;
    _sincronizando = true;
    try {
      await _syncPendingTasks();
    } finally {
      _sincronizando = false;
    }
  }

  static Future<void> _syncPendingTasks() async {
    final db = await database;
    // Ordem cronológica/sequência: registro de ePOD antes da evidência,
    // foto do odômetro antes da finalização.
    final List<Map<String, dynamic>> tasks = await db.query(
      'sync_queue',
      where: 'status = ? AND attempts < ?',
      whereArgs: ['pending', 10],
      orderBy: 'sequencia ASC, criado_em ASC',
    );
    if (tasks.isEmpty) return;
    AppLogger.action('offline_sync_iniciado', params: {'total': tasks.length});

    int ok = 0;
    int falhas = 0;
    for (var task in tasks) {
      final fields = Map<String, String>.from(jsonDecode(task['fields']));
      try {
        final result = await _executar(task['task_type'] as String, fields,
            (task['local_path'] as String?) ?? '');
        if (result['ok'] == true) {
          ok++;
          await db.delete('sync_queue', where: 'id = ?', whereArgs: [task['id']]);
          final lp = (task['local_path'] as String?) ?? '';
          if (lp.contains('offline_files')) {
            try { await File(lp).delete(); } catch (_) {}
          }
          AppLogger.action('offline_sync_task_ok', params: {'tipo': task['task_type']});
        } else {
          falhas++;
          await db.update('sync_queue',
              {'attempts': (task['attempts'] as int? ?? 0) + 1},
              where: 'id = ?', whereArgs: [task['id']]);
          AppLogger.warning('OfflineSync',
              'task ${task["task_type"]} falhou: ${result['message']}');
          // Falha de rede: para aqui para preservar a ordem da cadeia.
          if (result['status'] == 0) break;
        }
      } catch (e) {
        falhas++;
        await db.update('sync_queue',
            {'attempts': (task['attempts'] as int? ?? 0) + 1},
            where: 'id = ?', whereArgs: [task['id']]);
        AppLogger.error('OfflineSync', 'task ${task["task_type"]} excecao', e);
        break;
      }
    }
    AppLogger.action('offline_sync_concluido', params: {'ok': ok, 'falhas': falhas});
  }

  static Future<Map<String, dynamic>> _executar(
      String taskType, Map<String, String> fields, String localPath) async {
    final freteId = fields['frete_id'] ?? '';
    switch (taskType) {
      case 'CREATE_DESPESA':
      case 'CREATE_ABASTECIMENTO':
      case 'CREATE_VALE':
        final endpoint = _getEndpoint(taskType);
        return localPath.isEmpty
            ? ApiService.createMovementJson(endpoint, fields)
            : ApiService.createMovementWithPhoto(endpoint, fields, localPath);
      case 'FOTO_ODOMETRO_FINAL':
        return ApiService.uploadFotoOdometro(freteId, 'final', localPath,
            offlineFields: fields);
      case 'FINALIZAR_FRETE':
        final r = await ApiService.finalizarViagem(
          freteId,
          kmInicial: int.tryParse(fields['km_inicial'] ?? ''),
          kmFinal: int.tryParse(fields['km_final'] ?? ''),
          offlineFields: fields,
        );
        if (r != null && r['_error'] != true) return {'ok': true};
        // Já finalizada (duplicidade do sync) = objetivo alcançado.
        if ((r?['message'] ?? '').toString().contains('já está finalizada')) {
          return {'ok': true};
        }
        return {'ok': false, 'status': r?['status'] ?? 0, 'message': r?['message']};
      case 'DOCUMENTO_FRETE':
        return ApiService.uploadDocumentoFrete(
          freteId, fields['tipo_documento'] ?? 'outro', localPath,
          clientRequestId: fields['client_request_id'],
          documentContractVersion: 2,
          nomeDocumento: fields['nome_documento'],
          descricao: fields['descricao'],
          offlineFields: fields,
        );
      case 'EPOD_REGISTRO':
        final r = await ApiService.registrarEpod(freteId,
            recebidoPor: fields['recebido_por'],
            observacao: fields['observacao'],
            offlineFields: fields);
        // 409 = já existe comprovação: objetivo alcançado, segue p/ evidência.
        if (r['status'] == 409) return {'ok': true};
        return r;
      case 'EPOD_EVIDENCIA':
        return ApiService.uploadEvidenciaEpod(freteId, localPath,
            clientRequestId: fields['client_request_id'],
            offlineFields: fields);
      default:
        return {'ok': false, 'status': 400, 'message': 'Tipo offline desconhecido: $taskType'};
    }
  }

  static String _getEndpoint(String taskType) {
    switch (taskType) {
      case 'CREATE_DESPESA': return 'despesas';
      case 'CREATE_ABASTECIMENTO': return 'abastecimentos';
      case 'CREATE_VALE': return 'vales';
      default: return '';
    }
  }
}
