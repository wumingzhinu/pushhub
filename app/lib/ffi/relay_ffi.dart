/// Rust 核心 FFI 绑定（docs/ARCHITECTURE.md §5.1）。
/// 库加载失败时自动降级为纯 Dart 等价实现（同逻辑，测试保证一致）。
import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'package:ffi/ffi.dart';

typedef _FreeFn = Void Function(Pointer<Void>);
typedef _FreeDart = void Function(Pointer<Void>);
typedef _StrFn = Pointer<Void> Function();
typedef _StrFnI64 = Pointer<Void> Function(Int64);
typedef _StrFn0 = Pointer<Utf8> Function();
typedef _StrFn0Dart = Pointer<Utf8> Function();
typedef _StrFnCC = Pointer<Utf8> Function(Pointer<Utf8>);
typedef _StrFnCCDart = Pointer<Utf8> Function(Pointer<Utf8>);
typedef _StrFnI64CC = Pointer<Void> Function(Int64, Pointer<Utf8>);
typedef _StrFnI64CCDart = Pointer<Utf8> Function(Int64, Pointer<Utf8>);
typedef _NewFn = Int64 Function(Pointer<Utf8>, Pointer<Utf8>);
typedef _NewDart = int Function(Pointer<Utf8>, Pointer<Utf8>);

class RelayFfi {
  static DynamicLibrary? _lib;
  static bool get available => _lib != null;

  static bool tryLoad() {
    try {
      if (Platform.isWindows) {
        _lib = DynamicLibrary.open('relay_core_ffi.dll');
      } else if (Platform.isAndroid) {
        _lib = DynamicLibrary.open('librelay_core_ffi.so'); // System.loadLibrary 之后可 process 解析
      } else {
        _lib = DynamicLibrary.process();
      }
      return true;
    } catch (_) {
      try {
        _lib = DynamicLibrary.open('librelay_core_ffi.so');
        return true;
      } catch (_) {
        _lib = null;
        return false;
      }
    }
  }

  static Pointer<Utf8> _callStr(Pointer<NativeFunction<_StrFnCC>> f, String arg) {
    final p = arg.toNativeUtf8();
    final fn = f.asFunction<_StrFnCCDart>();
    final out = fn(p);
    malloc.free(p);
    return out;
  }

  // ---- 纯本地逻辑（FFI 可用时走 Rust，否则 Dart 等价实现）----

  /// push-relay targets 导入：返回 {'ok','targets','warnings'}
  static Map<String, dynamic> configImport(String jsonText) {
    if (_lib != null) {
      try {
        final f = _lib!.lookup<NativeFunction<_StrFnCC>>('relay_config_import');
        final out = _callStr(f, jsonText);
        final s = out.toDartString();
        final free = _lib!.lookup<NativeFunction<_FreeFn>>('relay_free_string');
        free.asFunction<_FreeDart>()(out.cast<Void>());
        return jsonDecode(s) as Map<String, dynamic>;
      } catch (_) {/* 降级 */}
    }
    return dartConfigImport(jsonText);
  }

  static Map<String, dynamic> dartConfigImport(String jsonText) {
    try {
      final v = jsonDecode(jsonText);
      final List arr = v is List ? v : (v is Map ? (v['targets'] as List? ?? []) : []);
      final targets = <Map<String, dynamic>>[];
      final warnings = <String>[];
      for (var i = 0; i < arr.length; i++) {
        final e = Map<String, dynamic>.from(arr[i] as Map);
        if ((e['type'] ?? '').toString().isEmpty) { warnings.add('第 ${i + 1} 项缺少 type，已跳过'); continue; }
        e['id'] = (e['id'] ?? '').toString().isEmpty ? 'imported-${i + 1}' : e['id'];
        e['config'] = Map<String, dynamic>.from(e['config'] ?? {});
        targets.add(e);
      }
      return {'ok': true, 'targets': targets, 'warnings': warnings};
    } catch (e) {
      return {'ok': false, 'error': 'JSON 解析失败: $e'};
    }
  }

  /// 轮询去重：返回本轮新增日志列表。
  static List<dynamic> pollDedup(Set<String> seenIds, List<dynamic> logs) {
    return logs.where((l) => l is Map && !seenIds.contains((l)['id']?.toString())).toList();
  }

  // ---- 本地服务中心（独立运行模式）----
  // relay_hub_start(cfg) / relay_hub_stop() / relay_hub_status() / relay_hub_reset(cfg)。
  // 符号缺失（旧 .so 或纯 Dart 构建产物）时 hubAvailable=false，上层降级。
  static bool _hubLookupDone = false;
  static Pointer<NativeFunction<_StrFnCC>>? _hubStartFn;
  static Pointer<NativeFunction<_StrFn0>>? _hubStopFn;
  static Pointer<NativeFunction<_StrFn0>>? _hubStatusFn;
  static Pointer<NativeFunction<_StrFnCC>>? _hubResetFn;

  static void _lookupHub() {
    if (_hubLookupDone || !available) return;
    _hubLookupDone = true;
    try { _hubStartFn = _lib!.lookup<NativeFunction<_StrFnCC>>('relay_hub_start'); } catch (_) {}
    try { _hubStopFn = _lib!.lookup<NativeFunction<_StrFn0>>('relay_hub_stop'); } catch (_) {}
    try { _hubStatusFn = _lib!.lookup<NativeFunction<_StrFn0>>('relay_hub_status'); } catch (_) {}
    try { _hubResetFn = _lib!.lookup<NativeFunction<_StrFnCC>>('relay_hub_reset'); } catch (_) {}
  }

  static bool get hubAvailable {
    _lookupHub();
    return _hubStartFn != null && _hubStopFn != null;
  }

  static Map<String, dynamic> _call0(Pointer<NativeFunction<_StrFn0>>? f) {
    if (f == null) return {'ok': false, 'error': 'FFI 本地服务入口不可用'};
    try {
      final out = f.asFunction<_StrFn0Dart>()();
      final s = out.toDartString();
      _lib!.lookup<NativeFunction<_FreeFn>>('relay_free_string').asFunction<_FreeDart>()(out.cast<Void>());
      final v = jsonDecode(s);
      return v is Map<String, dynamic> ? v : {'ok': false, 'error': s};
    } catch (e) {
      return {'ok': false, 'error': 'FFI 调用失败: $e'};
    }
  }

  static Map<String, dynamic> _call1(Pointer<NativeFunction<_StrFnCC>>? f, String arg) {
    if (f == null) return {'ok': false, 'error': 'FFI 本地服务入口不可用'};
    try {
      final out = _callStr(f, arg);
      final s = out.toDartString();
      _lib!.lookup<NativeFunction<_FreeFn>>('relay_free_string').asFunction<_FreeDart>()(out.cast<Void>());
      final v = jsonDecode(s);
      return v is Map<String, dynamic> ? v : {'ok': false, 'error': s};
    } catch (e) {
      return {'ok': false, 'error': 'FFI 调用失败: $e'};
    }
  }

  /// 启动本地服务中心。cfg: {'port','db_dir','admin_password','admin_token'}
  static Map<String, dynamic> hubStart(String cfgJson) => _call1(_hubStartFn, cfgJson);

  /// 停止本地服务中心。
  static Map<String, dynamic> hubStop() => _call0(_hubStopFn);

  /// 本地服务中心状态。
  static Map<String, dynamic> hubStatus() => _call0(_hubStatusFn);

  /// 重置本地中心数据。cfg: {'db_dir'}
  static Map<String, dynamic> hubReset(String cfgJson) => _call1(_hubResetFn, cfgJson);
}
