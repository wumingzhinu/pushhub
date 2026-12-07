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
typedef _StrFnCC = Pointer<Void> Function(Pointer<Utf8>);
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
}
