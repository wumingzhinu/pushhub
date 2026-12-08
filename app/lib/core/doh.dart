/// DoH（DNS over HTTPS）兜底解析 + 按 IP 直连（TLS 仍按原域名校验，不做任何证书豁免）。
/// 背景：部分设备系统解析器对特定域名失败（getaddrinfo errno=7 Failed host lookup），
/// 同一设备浏览器却可用。DoH 源全部为 IP 形态 URL（无需先解析、证书含 IP SAN）；
/// 业务连接改用解析出的 IP 直连，SNI 与证书校验用原域名。解析路径全量记入应用日志。
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart' show IOClient;
import 'package:shared_preferences/shared_preferences.dart';
import 'applog.dart';

class DoH {
  DoH._();

  static const _kEnabled = 'pushhub.doh';
  static const _cacheTtl = Duration(minutes: 10);

  /// DoH JSON 源（按可达性优先级；主机名均为 IP，规避「解析器坏了还要先解析」的死结）
  static const List<MapEntry<String, String>> sources = [
    MapEntry('223.5.5.5', 'https://223.5.5.5/resolve'),
    MapEntry('120.53.53.53', 'https://120.53.53.53/dns-query'),
    MapEntry('1.1.1.1', 'https://1.1.1.1/dns-query'),
    MapEntry('8.8.8.8', 'https://8.8.8.8/resolve'),
  ];

  static http.Client? _plain;
  static http.Client? _doh;
  static final Map<String, List<InternetAddress>> _cache = {};
  static final Map<String, DateTime> _cacheAt = {};
  static final Set<String> _sticky = {};   // 已确认系统解析失败的域名

  static Future<bool> enabled() async =>
      (await SharedPreferences.getInstance()).getBool(_kEnabled) ?? true;

  static Future<void> setEnabled(bool v) async {
    final sp = await SharedPreferences.getInstance();
    if (v) {
      await sp.remove(_kEnabled);   // 默认即开启
    } else {
      await sp.setBool(_kEnabled, false);
    }
    _sticky.clear();
  }

  static http.Client _plainClient() => _plain ??= IOClient();

  /// DNS 类失败判定（errno=7 EAI_NODATA / errno=8 EAI_NONAME / Dart 文案）
  static bool dnsFailure(SocketException e) {
    final oe = e.osError;
    return e.message.contains('Failed host lookup') ||
        (oe != null &&
            (oe.errorCode == 7 ||
                oe.errorCode == 8 ||
                oe.message.contains('Name or service not known') ||
                oe.message.contains('No address associated')));
  }

  /// DoH 查询 A 记录；命中返回 IP 列表并写缓存（10 分钟），全部源失败返回 null。
  static Future<List<InternetAddress>?> resolve(String host) async {
    final cached = _cache[host];
    if (cached != null &&
        DateTime.now().difference(_cacheAt[host] ?? DateTime.fromMillisecondsSinceEpoch(0)) < _cacheTtl) {
      return cached;
    }
    for (final s in sources) {
      final name = s.key;
      final endpoint = s.value;
      try {
        final u = Uri.parse('$endpoint?name=$host&type=A');
        final r = await _plainClient()
            .get(u, headers: const {'accept': 'application/dns-json'})
            .timeout(const Duration(seconds: 8));
        if (r.statusCode != 200) {
          AppLog.warn(AppLogCat.conn, 'DoH 源 $name HTTP ${r.statusCode}（$host）');
          continue;
        }
        final d = jsonDecode(r.body);
        final answers =
            (d is Map && d['Answer'] is List) ? d['Answer'] as List : const [];
        final ips = <InternetAddress>[];
        for (final a in answers) {
          if (a is Map && a['type'] == 1 && a['data'] is String) {
            try {
              ips.add(InternetAddress(a['data'] as String));
            } catch (_) {}
          }
        }
        if (ips.isEmpty) {
          AppLog.warn(AppLogCat.conn,
              'DoH 源 $name 无 A 记录（$host，Status=${d is Map ? d['Status'] : '?'}）');
          continue;
        }
        _cache[host] = ips;
        _cacheAt[host] = DateTime.now();
        AppLog.info(AppLogCat.conn,
            'DoH 解析 $host ← 源 $name → ${ips.map((a) => a.address).join(' / ')}');
        return ips;
      } catch (e) {
        AppLog.warn(AppLogCat.conn, 'DoH 源 $name 查询失败（$host）：$e');
      }
    }
    AppLog.error(AppLogCat.conn, 'DoH 全部源失败（$host）');
    return null;
  }

  /// 按 IP 直连、TLS 按原域名校验的 HttpClient（DoH 兜底后的请求专用）。
  static HttpClient _dohHttpClient() {
    final c = HttpClient();
    c.connectionFactory = (Uri uri, String? proxyHost, int? proxyPort) async {
      final host = uri.host;
      final port = uri.port != 0 ? uri.port : (uri.scheme == 'https' ? 443 : 80);
      final ips = await resolve(host);
      if (ips == null || ips.isEmpty) {
        throw SocketException('DoH 解析失败，无法直连：$host');
      }
      Object? lastErr;
      for (final ip in ips) {
        try {
          final socket =
              await Socket.connect(ip, port, timeout: const Duration(seconds: 10));
          if (uri.scheme != 'https') {
            return ConnectionTask.fromSocket<Socket>(Future.value(socket), () {});
          }
          // TLS：SNI 与证书校验均用原域名（证书不匹配将直接握手失败，不豁免）
          final tls = await SecureSocket.secure(socket, host: host);
          return ConnectionTask.fromSocket<Socket>(Future.value(tls), () {});
        } catch (e) {
          lastErr = e;
          AppLog.warn(AppLogCat.conn, 'IP ${ip.address}:$port 连接失败（$host）：$e');
        }
      }
      throw SocketException(
          'DoH 直连失败：$host（${ips.map((a) => a.address).join(' / ')}）',
          osError: lastErr is OSError ? lastErr : null);
    };
    return c;
  }

  static http.Client _dohClient() => _doh ??= IOClient(_dohHttpClient());
}

/// 带 DoH 兜底的 http 客户端（默认开启）。
/// 系统解析成功的请求走原生路径（零额外开销）；仅当出现 DNS 类失败
/// 且开关开启时改走 DoH 直连客户端重试，并把该域名记入 sticky 集合（后续直达兜底路径）。
class DohFallbackClient extends http.BaseClient {
  final http.Client _plain = IOClient();

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final host = request.url.host;
    if (InternetAddress.tryParse(host) != null) {
      return _plain.send(request);   // DoH 源等 IP 目标无需解析
    }
    if (DoH._sticky.contains(host) && (await DoH.enabled())) {
      return DoH._dohClient().send(request);
    }
    try {
      return await _plain.send(request);
    } on SocketException catch (e) {
      if (!DoH.dnsFailure(e)) rethrow;
      if (!(await DoH.enabled())) {
        AppLog.connError('DNS 解析失败（DoH 兜底已关闭）', e);
        rethrow;
      }
      DoH._sticky.add(host);
      AppLog.connError('系统 DNS 解析失败，DoH 兜底重试（$host）', e);
      return DoH._dohClient().send(request);
    }
  }

  @override
  void close() {
    _plain.close();
  }
}
