/// 中心服务 API 客户端（契约见 docs/ARCHITECTURE.md §4）。
/// 单密钥形态走 /admin/api/*（key 鉴权）；账号形态走 /auth/* + /api/*（Bearer）。
import 'dart:convert';
import 'package:http/http.dart' as http;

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
  final http.Client _h = http.Client();

  ApiClient({required this.base, required this.key, this.token});

  static Future<ApiResult> login(String base, String username, String password) async {
    final r = await _post(base, '/auth/login', {'username': username, 'password': password});
    return r;
  }

  static Future<ApiResult> register(String base, String username, String password) async {
    return _post(base, '/auth/register', {'username': username, 'password': password});
  }

  static Future<ApiResult> _post(String base, String path, Map<String, dynamic> body) async {
    try {
      final clean = base.replaceAll(RegExp(r'/+$'), '');
      final r = await _h0().post(Uri.parse('$clean$path'),
          headers: {'Content-Type': 'application/json'}, body: jsonEncode(body))
          .timeout(const Duration(seconds: 15));
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  static http.Client _h0() => http.Client();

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

  Future<ApiResult> _delete(String path) async {
    try {
      final r = await _h.delete(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: _headers()).timeout(const Duration(seconds: 15));
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  Future<ApiResult> _get(String path) async {
    try {
      final r = await _h.get(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: _headers()).timeout(const Duration(seconds: 15));
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  Future<ApiResult> _post2(String path, Map<String, dynamic> body) async {
    try {
      final r = await _h.post(_u(path).replace(queryParameters: {
        ..._u(path).queryParameters, 'key': key,
      }), headers: {..._headers(), 'Content-Type': 'application/json'},
          body: jsonEncode(body)).timeout(const Duration(seconds: 30));
      return ApiResult(r.statusCode, _json(r.body));
    } catch (e) {
      return ApiResult(0, {'ok': false, 'error': '连接失败: $e'});
    }
  }

  static Map<String, dynamic> _json(String s) {
    try { return jsonDecode(s) as Map<String, dynamic>; } catch (_) { return {'ok': false, 'error': s}; }
  }
}
