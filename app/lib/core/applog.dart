/// 应用本地日志：全面记录连接尝试与结果（含 DNS 解析失败等底层错误）、推送收发、
/// 本地中心启停、模式切换。本地持久化（JSONL），按条数 + 天数滚动，避免无限增长。
/// 设计约束：不引入新依赖（path_provider 复用现有）；日志内部异常静默，绝不影响业务。
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:path_provider/path_provider.dart';

enum AppLogLevel { info, warn, error }

/// 日志分类：conn 连接 | push 推送收发 | hub 本地中心 | mode 模式切换 | app 应用生命周期
class AppLogCat {
  static const conn = 'conn';
  static const push = 'push';
  static const hub = 'hub';
  static const mode = 'mode';
  static const app = 'app';
}

class AppLogEntry {
  final DateTime ts;
  final AppLogLevel level;
  final String cat;
  final String msg;
  final String? detail;
  AppLogEntry(this.ts, this.level, this.cat, this.msg, this.detail);

  Map<String, dynamic> toJson() => {
    'ts': ts.millisecondsSinceEpoch,
    'lv': level.name,
    'cat': cat,
    'msg': msg,
    if (detail != null && detail!.isNotEmpty) 'dt': detail,
  };
  static AppLogEntry fromJson(Map<String, dynamic> j) => AppLogEntry(
    DateTime.fromMillisecondsSinceEpoch((j['ts'] as num?)?.toInt() ?? 0),
    AppLogLevel.values.firstWhere((l) => l.name == j['lv'], orElse: () => AppLogLevel.info),
    j['cat']?.toString() ?? AppLogCat.app,
    j['msg']?.toString() ?? '',
    j['dt']?.toString(),
  );

  String format() {
    final lv = switch (level) { AppLogLevel.info => 'INFO', AppLogLevel.warn => 'WARN', AppLogLevel.error => 'ERROR' };
    final t = ts.toIso8601String().substring(0, 19);
    return '$t [$lv][$cat] $msg${detail == null || detail!.isEmpty ? '' : '\n    $detail'}';
  }
}

class AppLog {
  AppLog._();
  static const maxEntries = 1000;   // 条数上限（滚动）
  static const maxAgeDays = 7;      // 天数上限（滚动）
  static const _compactAt = 1500;   // 文件条数超过此值时压缩重写

  static final List<AppLogEntry> _entries = [];
  static File? _file;
  static int _fileCount = 0;
  static bool _loaded = false;

  /// 应用启动时调用；读取本地文件并做天数/条数滚动。
  static Future<void> init() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final dir = await getApplicationSupportDirectory();
      _file = File('${dir.path}${Platform.pathSeparator}pushhub-logs.jsonl');
      if (await _file!.exists()) {
        final lines = (await _file!.readAsLines()).where((l) => l.trim().isNotEmpty).toList();
        _fileCount = lines.length;
        for (final l in lines) {
          try {
            final e = AppLogEntry.fromJson(jsonDecode(l) as Map<String, dynamic>);
            if (DateTime.now().difference(e.ts).inDays <= maxAgeDays) _entries.add(e);
          } catch (_) {}
        }
      }
      _roll();
      await _persist();
    } catch (_) {
      // 存储不可用时保持内存态
    }
  }

  static void _roll() {
    final cutoff = DateTime.now().subtract(const Duration(days: maxAgeDays));
    _entries.removeWhere((e) => e.ts.isBefore(cutoff));
    while (_entries.length > maxEntries) {
      _entries.removeAt(0);
    }
  }

  static Future<void> _persist() async {
    try {
      final f = _file;
      if (f == null) return;
      final line = jsonEncode(_entries.last.toJson());
      final sink = f.openWrite(mode: FileMode.append);
      sink.write('$line\n');
      await sink.flush();
      await sink.close();
      _fileCount += 1;
      if (_fileCount > _compactAt) {
        // 滚动压缩：只保留当前内存中的最新条目
        final buf = StringBuffer();
        for (final e in _entries) {
          buf.write(jsonEncode(e.toJson()));
          buf.write('\n');
        }
        await f.writeAsString(buf.toString(), mode: FileMode.write);
        _fileCount = _entries.length;
      }
    } catch (_) {}
  }

  static void _add(AppLogLevel lv, String cat, String msg, String? detail) {
    final e = AppLogEntry(DateTime.now(), lv, cat, msg, detail);
    _entries.add(e);
    _roll();
    // ignore: discarded_futures
    _persist();
  }

  static void info(String cat, String msg, {String? detail}) => _add(AppLogLevel.info, cat, msg, detail);
  static void warn(String cat, String msg, {String? detail}) => _add(AppLogLevel.warn, cat, msg, detail);
  static void error(String cat, String msg, {String? detail}) => _add(AppLogLevel.error, cat, msg, detail);

  /// 连接层错误分类：DNS 解析失败 / 连接失败 / 超时 / TLS 握手失败，尽量带上底层错误码。
  static void connError(String msg, Object e, {String? detail}) {
    var kind = '连接失败';
    var code = '';
    final s = e.toString();
    if (e is SocketException) {
      final osErr = e.osError;
      if (s.contains('Failed host lookup')) {
        kind = 'DNS 解析失败（查无主机地址）';
        if (osErr != null) code = 'errno=${osErr.errorCode}';
      } else {
        kind = '网络连接失败';
        if (osErr != null) code = 'errno=${osErr.errorCode} ${osErr.message}';
      }
    } else if (s.contains('TimeoutException') || e is TimeoutException) {
      kind = '请求超时';
    } else if (s.contains('HandshakeException') || s.contains('CERTIFICATE')) {
      kind = 'TLS 握手失败';
    }
    final parts = [if (code.isNotEmpty) code, s];
    _add(AppLogLevel.error, AppLogCat.conn, '$msg：$kind',
        [detail, parts.join(' | ')].where((x) => x != null && x.isNotEmpty).join(' · '));
  }

  static List<AppLogEntry> recent() => List.unmodifiable(_entries.reversed);

  static String exportText() {
    final b = StringBuffer();
    b.writeln('PushHub 应用日志导出');
    b.writeln('时间：${DateTime.now().toIso8601String()} · 条数：${_entries.length}');
    b.writeln('=' * 48);
    for (final e in _entries) {
      b.writeln(e.format());
    }
    return b.toString();
  }

  static Future<void> clear() async {
    _entries.clear();
    try { await _file?.writeAsString('', mode: FileMode.write); } catch (_) {}
    _fileCount = 0;
  }
}
