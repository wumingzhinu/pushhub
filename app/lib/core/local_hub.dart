/// 本地服务中心管理器（独立运行模式）。
/// 优先用 Rust FFI 内嵌 relay-server（axum + SQLite，与 CF Worker 同契约）；
/// FFI 不可用时降级为纯 Dart 内存实现（见 local_hub_server.dart）。
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../ffi/relay_ffi.dart';
import 'applog.dart';
import 'local_hub_server.dart';
import 'local_hub_state.dart';

class LocalHub {
  static const _kInfo = 'pushhub.localhub.info';
  static const _kPort = 'pushhub.localhub.port';
  static const _kHost = 'pushhub.localhub.host';

  /// 监听配置：端口（0=自动）与绑定地址（127.0.0.1 / 0.0.0.0 / 局域网 IP）。持久化。
  static Future<int> loadPort() async => (await _sp).getInt(_kPort) ?? 8787;
  static Future<String> loadHost() async => (await _sp).getString(_kHost) ?? '127.0.0.1';
  static Future<void> saveConfig({required int port, required String host}) async {
    final sp = await _sp;
    await sp.setInt(_kPort, port);
    await sp.setString(_kHost, host);
    AppLog.info(AppLogCat.hub, '本地中心监听配置已保存：$host:$port');
  }

  /// 第一个非回环 IPv4（局域网地址），用于 0.0.0.0 监听时的展示地址。
  static Future<String?> lanIPv4() async {
    try {
      final ifs = await NetworkInterface.list(type: InternetAddressType.IPv4);
      for (final i in ifs) {
        for (final a in i.addresses) {
          if (!a.isLoopback) return a.address;
        }
      }
    } catch (_) {}
    return null;
  }

  /// 0.0.0.0 监听时把展示/推送地址替换为实际局域网 IP（raw 形如 http://host:port）。
  static Future<String> _displayAddress(String raw, String host) async {
    if (host == '0.0.0.0') {
      final m = RegExp(r':(\d+)$').firstMatch(raw);
      final port = m != null ? int.tryParse(m.group(1)!) ?? 0 : 0;
      final lan = await lanIPv4();
      if (lan != null && port > 0) return 'http://$lan:$port';
    }
    return raw;
  }
  static LocalHubState? _running;
  static LocalHubState? get state => _running;
  static bool get running => _running?.running == true;

  static Future<SharedPreferences> get _sp => SharedPreferences.getInstance();

  static Future<LocalHubState?> loadInfo() async {
    final raw = (await _sp).getString(_kInfo);
    if (raw == null) return null;
    try {
      return LocalHubState.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  static Future<void> _saveInfo(LocalHubState s) async {
    await (await _sp).setString(_kInfo, jsonEncode(s.toJson()));
  }

  /// 本地数据目录：应用支持目录优先，失败退回系统临时目录。
  static Future<String> dbDir() async {
    try {
      final d = await getApplicationSupportDirectory();
      return '${d.path}${Platform.pathSeparator}local-hub';
    } catch (_) {
      return '${Directory.systemTemp.path}${Platform.pathSeparator}pushhub-local';
    }
  }

  static String _randToken() {
    final r = Random.secure();
    return List.generate(32, (_) => r.nextInt(16).toRadixString(16)).join();
  }

  /// 启动（或复用已运行的）本地中心。凭据持久化，重启进程后可复用同一本地账号。
  static Future<LocalHubState> ensureStarted({int? port, String? host, bool forceRestart = false}) async {
    if (_running != null && !forceRestart) return _running!;
    if (forceRestart) await stop();
    port ??= await loadPort();
    host ??= await loadHost();
    AppLog.info(AppLogCat.hub, '正在启动本地中心（FFI=${RelayFfi.available && RelayFfi.hubAvailable ? '可用' : '不可用'}，监听 $host:$port${forceRestart ? '，强制重启' : ''}）');
    final info = await loadInfo();
    final password = info?.adminPassword ?? _randToken();
    final token = info?.adminToken ?? _randToken();
    final dbDirPath = await dbDir();
    final cfg = jsonEncode({'port': port, 'host': host, 'db_dir': dbDirPath, 'admin_password': password, 'admin_token': token});

    RelayFfi.tryLoad();
    if (RelayFfi.available && RelayFfi.hubAvailable) {
      Map<String, dynamic> r = RelayFfi.hubStart(cfg);
      if (r['ok'] != true && (r['error'] ?? '').toString().contains('admin_password')) {
        // 本地数据库还在但凭据无法复用（应用数据被清过）：重置后重建
        RelayFfi.hubReset(jsonEncode({'db_dir': dbDirPath}));
        r = RelayFfi.hubStart(cfg);
      }
      if (r['ok'] == true) {
        final addr = await _displayAddress(r['address']?.toString() ?? 'http://$host:$port', host);
        final st = LocalHubState(
          running: true,
          port: r['port'] is int ? r['port'] as int : int.tryParse('${r['port']}') ?? port,
          address: addr,
          adminToken: r['admin_token']?.toString() ?? token,
          adminPassword: r['admin_password']?.toString() ?? password,
          dbDir: r['db']?.toString() ?? dbDirPath,
          driver: 'rust-ffi',
        );
        _running = st;
        await _saveInfo(st);
        AppLog.info(AppLogCat.hub, 'FFI 内嵌服务启动成功：${st.address}（rust-ffi）');
        return st;
      }
      AppLog.warn(AppLogCat.hub, 'FFI 启动失败，降级纯 Dart 服务', detail: '${r['error'] ?? r}');
    }
    // FFI 不可用或启动失败：纯 Dart 降级（内存态，重启即空）
    final raw = await DartLocalHubServer.start(
      port: port, host: host, dbDir: dbDirPath, adminToken: token, adminPassword: password);
    final st = LocalHubState(
      running: raw.running,
      port: raw.port,
      address: await _displayAddress(raw.address, host),
      adminToken: raw.adminToken,
      adminPassword: raw.adminPassword,
      dbDir: raw.dbDir,
      driver: raw.driver,
    );
    _running = st;
    await _saveInfo(st);
    AppLog.warn(AppLogCat.hub, '纯 Dart 降级服务启动成功：${st.address}（内存态，重启即空）');
    return st;
  }

  /// 保存 targets 到本地中心（独立运行模式的初始化数据）。
  static Future<bool> saveTargets(List<Map<String, dynamic>> targets) async {
    final hub = _running;
    if (hub == null) return false;
    try {
      final r = await httpPostJson('${hub.address}/admin/api/targets?key=${Uri.encodeComponent(hub.adminToken)}',
          {'targets': targets});
      final ok = r['ok'] == true;
      AppLog.info(AppLogCat.hub, '本地中心 targets 保存：${ok ? '成功' : '失败'}（${targets.length} 条）',
          detail: ok ? null : '${r['error']}');
      return ok;
    } catch (e) {
      AppLog.warn(AppLogCat.hub, '本地中心 targets 保存异常', detail: '$e');
      return false;
    }
  }

  static Future<Map<String, dynamic>> httpPostJson(String url, Map<String, dynamic> body) async {
    try {
      final r = await httpPost(Uri.parse(url), body);
      return r;
    } catch (e) {
      return {'ok': false, 'error': '$e'};
    }
  }

  static Future<Map<String, dynamic>> httpPost(Uri uri, Map<String, dynamic> body) async {
    final client = http.Client();
    try {
      final r = await client.post(uri,
          headers: {'Content-Type': 'application/json', 'X-Admin-Key': _running?.adminToken ?? ''},
          body: jsonEncode(body)).timeout(const Duration(seconds: 15));
      return jsonDecode(r.body) as Map<String, dynamic>;
    } finally {
      client.close();
    }
  }

  static Future<void> stop() async {
    final st = _running;
    _running = null;
    if (st != null) AppLog.info(AppLogCat.hub, '正在停止本地中心（${st.address}）');
    if (st != null && st.driver == 'dart-fallback') {
      await DartLocalHubServer.stop();
      return;
    }
    RelayFfi.tryLoad();
    if (RelayFfi.hubAvailable) RelayFfi.hubStop();
  }

  /// 清空本地中心持久数据（SQLite 文件）。dart-fallback 为内存态，无需清。
  static Future<bool> resetData() async {
    final st = _running ?? await loadInfo();
    if (st != null && st.driver == 'dart-fallback') return true;
    final dbDirPath = st?.dbDir ?? await dbDir();
    RelayFfi.tryLoad();
    if (!RelayFfi.hubAvailable) return false;
    final ok = RelayFfi.hubReset(jsonEncode({'db_dir': dbDirPath}))['ok'] == true;
    AppLog.info(AppLogCat.hub, '本地中心数据重置：${ok ? '成功' : '失败'}');
    return ok;
  }

  /// Android 前台服务（保持本机服务常驻）。通道由 CI 构建注入；桌面端为空操作。
  static Future<void> notifyNativeForeground(bool start) async {
    try {
      if (!Platform.isAndroid) return;
      const ch = MethodChannel('pushhub/local_hub');
      await ch.invokeMethod(start ? 'startForeground' : 'stopForeground');
    } catch (_) {
      // 通道未注入（降级构建）时静默
    }
  }
}
