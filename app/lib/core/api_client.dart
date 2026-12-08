/// 中心服务 API 客户端（契约见 docs/ARCHITECTURE.md §4）。
/// 单密钥形态走 /admin/api/*（key 鉴权）；账号形态走 /auth/* + /api/*（Bearer）。
import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'applog.dart';
import 'doh.dart';

class ApiResult {
  final int status;
  final Map<String, dynamic> body;
  bool get ok => body['ok'] == true || (status == 200 && body['error'] == null);
  String? get error => body['error']?.toString();
  ApiResult(this.status, this.body);
}

class ApiClient {
  final String base;
  final String key;      // 管理密钥（v1 形态）
  String? token;         // 账号会话（v2 形态）
  final http.Client _h = DohFallbackClient();

  ApiClient({required this.base, required this.key, this.token});

  /// 密钥指纹（首4…尾4 + 长度）：日志可对照粘贴是否完整，又不外泄完整密钥
  static String maskKey(String k) {
    if (k.length < 12) return '***（长度 ${k.length}）';
    return '${k.substring(0, 4)}…${k.substring(k.length - 4)}（长度 ${k.length}）';
  }

  static Future<ApiResult> login(String base, String username, String password) async {
    final r = await _post(base, '/auth/login', {'username': username, 'password': password});
    return r;
  }

  static Future<ApiResult> register(String base, String username, String password) async {
    return _post(base, '/auth/register', {'username': username, 'password': password});
  }

  static Future<ApiResult> _post(String base, String path, Map<String, dynamic> body) async {
    AppLog.info(AppLogCat.conn, '请求 $base$path（${body['username'] ?? ''}）');
    try {
      final clean = base.replaceAll(RegExp(r'/+$'), '');
      final r = await _h0().post(Uri.parse('$clean$path'),
          headers: {'Content-Type': 'application/json'}, body: jsonEncode(body))
          .timeout(const Duration(seconds: 15));
      AppLog.info(AppLogCat.conn, '响应 $path HTTP ${r.statusCode}',
          detail: r.statusCode != 200 ? r.body : null);
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      AppLog.connError('请求 $base$path 失败', e);
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  static final http.Client _shared = DohFallbackClient();
  static http.Client _h0() => _shared;

  /// 连接自检：后台探测 /health 并记录到应用日志（不阻塞、不改变业务流程）。
  static Future<void> probeHealth(String base) async {
    final clean = base.replaceAll(RegExp(r'/+$'), '');
    final sw = DateTime.now();
    try {
      final r = await _h0().get(Uri.parse('$clean/health')).timeout(const Duration(seconds: 10));
      final ms = DateTime.now().difference(sw).inMilliseconds;
      AppLog.info(AppLogCat.conn, '连接自检 $clean/health → HTTP ${r.statusCode}（${ms}ms）',
          detail: r.statusCode == 200 ? null : r.body);
    } catch (e) {
      AppLog.connError('连接自检 $clean/health 失败', e);
    }
  }

  Uri _u(String path) => Uri.parse('${base.replaceAll(RegExp(r'/+$'), '')}$path');

  Map<String, String> _headers() => {
    if (token != null) 'Authorization': 'Bearer $token',
    'X-Admin-Key': key,
  };

  Future<ApiResult> state() => _get('/admin/api/state');
  Future<ApiResult> logs() => _get('/admin/api/logs');
  Future<ApiResult> targets(List<Map<String, dynamic>> targets) =>
      _post2('/admin/api/targets', {'targets': targets});
  Future<ApiResult> testTarget(String id) => _post2('/admin/api/test', {'id': id});
  Future<ApiResult> clearTargets() => _post2('/admin/api/cleartargets', {});
  Future<ApiResult> clearLogs() => _delete('/admin/api/logs');

  // ===== 消息（收发记录 + 重发 + AI 总结，2026-12-08 v2.5.0） =====
  Future<ApiResult> messages() => _get('/admin/api/messages');
  Future<ApiResult> clearMessages() => _delete('/admin/api/messages');
  Future<ApiResult> sendMessage(String title, String content, [List<String>? targetIds]) =>
      _post2('/admin/api/send', <String, dynamic>{
        'title': title,
        'content': content,
        if (targetIds != null && targetIds.isNotEmpty) 'targets': targetIds,
      });
  Future<ApiResult> resendMessage(String id) =>
      _post2('/admin/api/messages/resend', {'id': id});
  Future<ApiResult> aiSummary(String scope, {String? id}) =>
      _post2('/admin/api/summary', <String, dynamic>{'scope': scope, if (id != null) 'id': id});

  Future<ApiResult> _delete(String path) async {
    try {
      final r = await _h.delete(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: _headers()).timeout(const Duration(seconds: 15));
      if (r.statusCode != 200) {
        AppLog.warn(AppLogCat.conn, 'DELETE $path HTTP ${r.statusCode}',
            detail: r.statusCode == 401 ? '${r.body}（密钥 ${maskKey(key)}）' : r.body);
      }
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      AppLog.connError('DELETE $path 失败', e);
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  Future<ApiResult> _get(String path) async {
    try {
      final r = await _h.get(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: _headers()).timeout(const Duration(seconds: 15));
      if (r.statusCode != 200) {
        AppLog.warn(AppLogCat.conn, 'GET $path HTTP ${r.statusCode}',
            detail: r.statusCode == 401
                ? '${r.body}（已携带 key 参数与 X-Admin-Key，密钥 ${maskKey(key)}）——请对照网页控制台「账号」卡片里的兼容密钥'
                : r.body);
      }
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      AppLog.connError('GET $path 失败', e);
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  Future<ApiResult> _post2(String path, Map<String, dynamic> body) async {
    try {
      final r = await _h.post(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: {..._headers(), 'Content-Type': 'application/json'},
          body: jsonEncode(body)).timeout(const Duration(seconds: 30));
      AppLog.info(AppLogCat.conn, 'POST $path HTTP ${r.statusCode}',
          detail: r.statusCode == 401
              ? '${r.body}（密钥 ${maskKey(key)}）——请对照网页控制台「账号」卡片里的兼容密钥'
              : (r.statusCode != 200 ? r.body : null));
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      AppLog.connError('POST $path 失败', e);
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  static Map<String, dynamic> _json(String s) {
    try { return jsonDecode(s) as Map<String, dynamic>; } catch (_) { return {'ok': false, 'error': s}; }
  }
}
