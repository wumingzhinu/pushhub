/// 设计 token（docs/DESIGN.md）——唯一颜色来源，禁止散落 Color(0xFF...)。
import 'package:flutter/material.dart';

class AppTokens extends ThemeExtension<AppTokens> {
  final Color bg, surface, line, ink, muted, signal, ok, fail, idle, info;
  const AppTokens({
    required this.bg, required this.surface, required this.line,
    required this.ink, required this.muted, required this.signal,
    required this.ok, required this.fail, required this.idle, required this.info,
  });

  static const dark = AppTokens(
    bg: Color(0xFF0C111B), surface: Color(0xFF131B29), line: Color(0xFF22304A),
    ink: Color(0xFFE6EAF2), muted: Color(0xFF8B95A7), signal: Color(0xFF3B82F6),
    ok: Color(0xFF34D399), fail: Color(0xFFF87171), idle: Color(0xFF5A6B85), info: Color(0xFF60A5FA),
  );
  static const light = AppTokens(
    bg: Color(0xFFF4F6FA), surface: Color(0xFFFFFFFF), line: Color(0xFFD8DFEA),
    ink: Color(0xFF17202E), muted: Color(0xFF5D6B80), signal: Color(0xFF1677FF),
    ok: Color(0xFF0F9D6A), fail: Color(0xFFD64545), idle: Color(0xFF9AA7B8), info: Color(0xFF2563EB),
  );

  @override
  AppTokens lerp(AppTokens? other, double t) => other == null ? this : AppTokens(
    bg: Color.lerp(bg, other.bg, t)!, surface: Color.lerp(surface, other.surface, t)!,
    line: Color.lerp(line, other.line, t)!, ink: Color.lerp(ink, other.ink, t)!,
    muted: Color.lerp(muted, other.muted, t)!, signal: Color.lerp(signal, other.signal, t)!,
    ok: Color.lerp(ok, other.ok, t)!, fail: Color.lerp(fail, other.fail, t)!,
    idle: Color.lerp(idle, other.idle, t)!, info: Color.lerp(info, other.info, t)!,
  );
  @override
  AppTokens copyWith({Color? bg, Color? surface, Color? line, Color? ink, Color? muted,
      Color? signal, Color? ok, Color? fail, Color? idle, Color? info}) => AppTokens(
    bg: bg ?? this.bg, surface: surface ?? this.surface, line: line ?? this.line,
    ink: ink ?? this.ink, muted: muted ?? this.muted, signal: signal ?? this.signal,
    ok: ok ?? this.ok, fail: fail ?? this.fail, idle: idle ?? this.idle, info: info ?? this.info,
  );
}

/// 扇出面板：签名元素（琥珀信号柱 + 等宽地址 + 一键复制）。
class SignalBar extends StatelessWidget {
  final String address;
  final VoidCallback onCopy;
  const SignalBar({super.key, required this.address, required this.onCopy});

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: t.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border(left: BorderSide(color: t.signal, width: 4)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.cell_tower, size: 16, color: t.signal),
          const SizedBox(width: 8),
          Text('推送接口', style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted)),
        ]),
        const SizedBox(height: 8),
        SelectableText(address, style: const TextStyle(fontFamily: 'monospace', fontSize: 15, height: 1.4)),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: onCopy,
          icon: const Icon(Icons.copy, size: 16),
          label: const Text('复制地址'),
          style: OutlinedButton.styleFrom(minimumSize: const Size(48, 44)),
        ),
      ]),
    );
  }
}

/// LED 状态点：状态永远「颜色 + 图标/文字」双编码（无障碍要求）。
class StatusLed extends StatelessWidget {
  final bool ok; final bool active; final String label;
  const StatusLed({super.key, required this.ok, required this.active, required this.label});
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final c = !active ? t.idle : (ok ? t.ok : t.fail);
    final icon = !active ? Icons.pause_circle_outline : (ok ? Icons.check_circle_outline : Icons.error_outline);
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 10, height: 10, decoration: BoxDecoration(color: c, shape: BoxShape.circle)),
      const SizedBox(width: 6),
      Icon(icon, size: 14, color: c),
      const SizedBox(width: 6),
      Text(label, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: c)),
    ]);
  }
}

ThemeData pushhubTheme(Brightness b) {
  final t = b == Brightness.dark ? AppTokens.dark : AppTokens.light;
  return ThemeData(
    useMaterial3: true,
    brightness: b,
    scaffoldBackgroundColor: t.bg,
    colorScheme: ColorScheme.fromSeed(seedColor: t.signal, brightness: b).copyWith(
      surface: t.surface, primary: t.signal, error: t.fail,
    ),
    extensions: [t],
    textTheme: const TextTheme(
      headlineSmall: TextStyle(fontSize: 28, height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -0.5),
      titleLarge: TextStyle(fontSize: 22, height: 1.25, fontWeight: FontWeight.w600),
      titleMedium: TextStyle(fontSize: 17, height: 1.3, fontWeight: FontWeight.w600),
      bodyLarge: TextStyle(fontSize: 15, height: 1.45),
      bodyMedium: TextStyle(fontSize: 13, height: 1.45),
      labelMedium: TextStyle(fontSize: 11, height: 1.3),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true, fillColor: t.surface,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: t.line)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
    ),
    cardTheme: CardThemeData(color: t.surface, elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: t.line))),
  );
}
