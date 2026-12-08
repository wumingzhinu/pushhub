/// 纯 Dart 本地中心降级实现（dart:io HttpServer + 内存态）。
/// Rust FFI（relay_hub_start）不可用时使用；契约与 CF Worker / 自建 Rust 形态一致。
/// 如实边界：无 SQLite 持久化（重启即空）；渠道投递仅支持 ntfy / generic_webhook，
/// 其余渠道记录失败原因（降级模式暂不支持该渠道，请启用 Rust 核心）。
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;
import 'applog.dart';
import 'local_hub_state.dart';

class DartLocalHubServer {
  static HttpServer? _srv;
  static String _token = '';
  static final List<Map<String, dynamic>> _targets = [];
  static final List<Map<String, dynamic>> _logs = [];
  static Map<String, dynamic> _settings = {'host_image': true, 'image_ttl': 3600, 'max_logs': 50};
  static int _seq = 0;
  static const _maxLogs = 50;

  static bool get running => _srv != null;

  static Future<LocalHubState> start({
    required int port,
    required String host,
    required String dbDir,
    required String adminToken,
    required String adminPassword,
  }) async {
    await stop();
    _token = adminToken;
    InternetAddress bindAddr;
    try {
      bindAddr = InternetAddress(host);
    } catch (_) {
      throw SocketException('无效监听地址: $host');
    }
    HttpServer? srv;
    var tryPort = port;
    for (var i = 0; i <= 50; i++) {
      try {
        srv = await HttpServer.bind(bindAddr, tryPort);
        break;
      } on SocketException {
        if (port == 0 || i == 50) rethrow;
        tryPort = port + i + 1;
      }
    }
    _srv = srv!;
    _srv!.listen(_handle, onError: (_) {}, cancelOnError: false);
    return LocalHubState(
      running: true,
      port: _srv!.port,
      address: 'http://$host:${_srv!.port}',
      adminToken: adminToken,
      adminPassword: adminPassword,
      dbDir: dbDir,
      driver: 'dart-fallback',
    );
  }

  static Future<void> stop() async {
    final s = _srv;
    _srv = null;
    await s?.close(force: true);
  }

  // ---------------- HTTP ----------------

  static void _handle(HttpRequest req) {
    _route(req).catchError((Object e) {
      try { _json(req, 500, {'ok': false, 'error': '$e'}); } catch (_) {}
    });
  }

  static Future<void> _route(HttpRequest req) async {
    final path = req.uri.path;
    final q = req.uri.queryParameters;
    if (path == '/health') {
      return _json(req, 200, {'ok': true, 'service': 'pushhub', 'users': 1, 'version': '2.0.0-dart'});
    }
    if (path == '/auth/login' && req.method == 'POST') {
      final body = await _body(req);
      if (body['username'] == 'admin' && body['password'] == _token) {
        return _json(req, 200, {'ok': true, 'token': _token, 'role': 'admin'});
      }
      return _json(req, 401, {'ok': false, 'error': 'unauthorized'});
    }
    if (path.startsWith('/push') ) {
      final key = path.length > 6
          ? path.substring(6)
          : (q['token'] ?? q['key'] ?? req.headers.value('x-push-secret') ?? '');
      if (key.isEmpty || key != _token) {
        return _json(req, 403, {'ok': false, 'error': 'forbidden: bad or missing secret'});
      }
      final body = await _body(req);
      final title = body['title']?.toString() ?? q['title'] ?? '推送通知';
      final content = body['content']?.toString() ?? q['content'] ?? '';
      final link = body['url']?.toString() ?? q['url'];
      AppLog.info(AppLogCat.push, '收到推送：$title（${_targets.where((t) => t['enabled'] != false).length} 个启用目标）');
      final results = await _fanout(_targets.where((t) => t['enabled'] != false).toList(), title, content, link);
      _log(results);
      return _json(req, 200, {'ok': true, 'results': results});
    }
    if (path.startsWith('/admin/api/')) {
      final key = q['key'] ?? req.headers.value('x-admin-key') ?? '';
      if (key.isEmpty || key != _token) {
        return _json(req, 401, {'ok': false, 'error': 'unauthorized'});
      }
      final body = await _body(req);
      switch (path) {
        case '/admin/api/state':
          return _json(req, 200, _state());
        case '/admin/api/targets':
          final list = (body['targets'] as List?) ?? [];
          _targets
            ..clear()
            ..addAll(list.whereType<Map>().map((e) => Map<String, dynamic>.from(e)));
          return _json(req, 200, {'ok': true, 'targets': _targets});
        case '/admin/api/settings':
          if (body is Map<String, dynamic>) _settings = {..._settings, ...body};
          return _json(req, 200, {'ok': true, 'settings': _settings});
        case '/admin/api/test': {
          final id = body['id']?.toString() ?? '';
          final t = _targets.where((x) => x['id'] == id).firstOrNull;
          if (t == null) return _json(req, 404, {'ok': false, 'error': 'target not found'});
          final results = await _fanout([t], '推送通知', '这是一条测试消息', null);
          _log(results);
          return _json(req, 200, {'ok': results.first['ok'] == true, 'detail': results.first['detail']});
        }
        case '/admin/api/logs':
          if (req.method == 'DELETE') { _logs.clear(); return _json(req, 200, {'ok': true}); }
          return _json(req, 200, {'ok': true, 'logs': _logs});
        case '/admin/api/cleartargets':
          _targets.clear();
          return _json(req, 200, {'ok': true});
        default:
          return _json(req, 404, {'ok': false, 'error': 'not found'});
      }
    }
    _json(req, 404, {'ok': false, 'error': 'not found'});
  }

  static Map<String, dynamic> _state() => {
    'ok': true,
    'targets': _targets,
    'settings': _settings,
    'types': {'ntfy': {'label': 'ntfy'}, 'generic_webhook': {'label': '通用 Webhook'}},
    'logs': _logs,
    'pushPath': '/push/****',
  };

  // ---------------- 渠道投递（子集） ----------------

  static Future<List<Map<String, dynamic>>> _fanout(
      List<Map<String, dynamic>> targets, String title, String content, String? url) async {
    final out = <Map<String, dynamic>>[];
    for (final t in targets) {
      final type = t['type']?.toString() ?? '';
      final cfg = Map<String, dynamic>.from(((t['config'] ?? {}) as Map?) ?? {});
      var ok = false;
      var detail = '降级模式暂不支持该渠道，请启用 Rust 核心（FFI）';
      try {
        if (type == 'ntfy') {
          final topic = cfg['topic']?.toString() ?? 'pushhub';
          final server = (cfg['server']?.toString() ?? 'https://ntfy.sh').replaceAll(RegExp(r'/+$'), '');
          final r = await http.post(Uri.parse('$server/$topic'),
              body: content, headers: {'X-Title': title, 'Title': title});
          ok = r.statusCode >= 200 && r.statusCode < 300;
          detail = 'HTTP ${r.statusCode}';
        } else if (type == 'generic_webhook') {
          var u = (cfg['url'] ?? '').toString()
              .replaceAll('{{title}}', title)
              .replaceAll('{{content}}', content);
          final headers = <String, String>{'Content-Type': 'application/json'};
          final secret = cfg['secret']?.toString();
          if (secret != null && secret.isNotEmpty) headers['X-Webhook-Secret'] = secret;
          final r = await http.post(Uri.parse(u),
              body: jsonEncode({'title': title, 'content': content, if (url != null) 'url': url}),
              headers: headers);
          ok = r.statusCode >= 200 && r.statusCode < 300;
          detail = 'HTTP ${r.statusCode}';
        }
      } catch (e) {
        ok = false;
        detail = '$e';
        AppLog.connError('投递 ${t['type']} 目标 ${t['id']} 失败', e);
      }
      out.add({'targetId': t['id']?.toString() ?? '', 'type': type, 'ok': ok, 'detail': detail});
      if (!ok && !detail.contains('降级模式')) AppLog.warn(AppLogCat.push, '投递 ${t['type']} 目标 ${t['id']} 失败：$detail');
    }
    return out;
  }

  static void _log(List<Map<String, dynamic>> results) {
    for (final r in results) {
      _seq += 1;
      _logs.add({
        'id': 'l$_seq',
        'ts': DateTime.now().millisecondsSinceEpoch ~/ 1000,
        'targetId': r['targetId'],
        'targetType': r['type'],
        'ok': r['ok'],
        'detail': r['detail'],
      });
    }
    while (_logs.length > _maxLogs) {
      _logs.removeAt(0);
    }
  }

  // ---------------- 工具 ----------------

  static Future<Map<String, dynamic>> _body(HttpRequest req) async {
    try {
      final s = await utf8.decoder.bind(req).join();
      if (s.isEmpty) return {};
      final v = jsonDecode(s);
      return v is Map<String, dynamic> ? v : {};
    } catch (_) {
      return {};
    }
  }

  static void _json(HttpRequest req, int status, Map<String, dynamic> body) {
    req.response.statusCode = status;
    req.response.headers.contentType = ContentType.json;
    req.response.write(jsonEncode(body));
    req.response.close();
  }
}

extension _FirstOrNull<T> on Iterable<T> {
  T? get firstOrNull => isEmpty ? null : first;
}
