import 'dart:convert';
import 'package:sqflite/sqflite.dart';
import 'package:path/path.dart';
import 'package:geolocator/geolocator.dart';
import '../utils/regime_motorista.dart';
import 'api_service.dart';
import 'app_logger.dart';

class OfflineSync {
  static Database? _database;

  static Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDB();
    return _database!;
  }

  static Future<Database> _initDB() async {
    String path = join(await getDatabasesPath(), 'offline_sync.db');
    return await openDatabase(
      path,
      version: 2,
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
            longitude REAL
          )
        ''');
      },
      onUpgrade: (db, oldVersion, newVersion) async {
        if (oldVersion < 2) {
          await db.execute('ALTER TABLE sync_queue ADD COLUMN criado_em TEXT');
          await db.execute('ALTER TABLE sync_queue ADD COLUMN latitude REAL');
          await db.execute('ALTER TABLE sync_queue ADD COLUMN longitude REAL');
        }
      },
    );
  }

  static Future<void> addPendingTask({
    required String id,
    required String taskType,
    required Map<String, String> fields,
    String localPath = '', // vazio = tarefa sem foto (ex.: Vale)
  }) async {
    final db = await database;
    // Registra horário e, quando disponível, localização do lançamento
    // offline (best-effort: sem permissão/sinal, segue só com o horário).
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
    await db.insert('sync_queue', {
      'id': id,
      'task_type': taskType,
      'fields': jsonEncode(carimbados),
      'local_path': localPath,
      'attempts': 0,
      'status': 'pending',
      'criado_em': agora.toUtc().toIso8601String(),
      'latitude': latitude,
      'longitude': longitude,
    });
  }

  static bool _sincronizando = false;

  /// Envia a fila local. Chamado ao voltar o sinal, ao retomar o app e
  /// pelo Workmanager. Reentrância é ignorada (uma sincronização por vez).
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
    final List<Map<String, dynamic>> tasks = await db.query(
      'sync_queue',
      where: 'status = ? AND attempts < ?',
      whereArgs: ['pending', 5],
    );

    if (tasks.isEmpty) return;
    AppLogger.action('offline_sync_iniciado', params: {'total': tasks.length});

    int ok = 0;
    int falhas = 0;

    for (var task in tasks) {
      final fields = Map<String, String>.from(jsonDecode(task['fields']));
      final endpoint = _getEndpoint(task['task_type']);

      try {
        final localPath = (task['local_path'] as String?) ?? '';
        // Sem foto (ex.: Vale) → envia JSON; com foto → multipart.
        final result = localPath.isEmpty
            ? await ApiService.createMovementJson(endpoint, fields)
            : await ApiService.createMovementWithPhoto(endpoint, fields, localPath);

        if (result['ok'] == true) {
          ok++;
          await db.delete('sync_queue', where: 'id = ?', whereArgs: [task['id']]);
          AppLogger.action('offline_sync_task_ok', params: {'tipo': task['task_type']});
        } else {
          falhas++;
          await db.update(
            'sync_queue',
            {'attempts': task['attempts'] + 1},
            where: 'id = ?',
            whereArgs: [task['id']],
          );
          AppLogger.warning('OfflineSync', 'task ${task["task_type"]} falhou, tentativas: ${task["attempts"] + 1}');
        }
      } catch (e) {
        falhas++;
        AppLogger.error('OfflineSync', 'task ${task["task_type"]} excecao', e);
      }
    }

    AppLogger.action('offline_sync_concluido', params: {'ok': ok, 'falhas': falhas});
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
