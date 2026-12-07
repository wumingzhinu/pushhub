/// 本地服务中心面板（独立运行模式）。
/// 设计规范沿用 docs/DESIGN.md：琥珀信号竖条 + 等宽地址、LED 状态点、
/// 失败类错误用持久横幅（不自动消失）、触控目标 ≥44px、无外部字体。
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/local_hub_state.dart';
import '../theme/tokens.dart';

/// 持久错误横幅：失败类错误不得自动消失（ui-ux-pro-max 规则），用户处理后消失。
class ErrorBanner extends StatelessWidget {
  final String message;
  final VoidCallback? onRetry;
  const ErrorBanner({super.key, required this.message, this.onRetry});

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: t.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border(left: BorderSide(color: t.fail, width: 4)),
      ),
      child: Semantics(
        liveRegion: true,
        child: Row(children: [
          Icon(Icons.error_outline, size: 18, color: t.fail),
          const SizedBox(width: 10),
          Expanded(child: Text(message,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.ink))),
          if (onRetry != null)
            TextButton(onPressed: onRetry, child: const Text('重试')),
        ]),
      ),
    );
  }
}

class LocalHubPanel extends StatelessWidget {
  final LocalHubState? hub;
  final String? error; // 持久错误：启动/操作失败后保留，直到用户重试成功
  final bool busy;
  final VoidCallback onStart;
  final VoidCallback onStop;
  final VoidCallback onClearLogs;
  final VoidCallback onClearTargets;
  final VoidCallback onResetData;
  const LocalHubPanel({
    super.key,
    required this.hub,
    required this.error,
    required this.busy,
    required this.onStart,
    required this.onStop,
    required this.onClearLogs,
    required this.onClearTargets,
    required this.onResetData,
  });

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final running = hub?.running == true;
    final mono = const TextStyle(fontFamily: 'monospace', fontSize: 12.5, height: 1.45);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (error != null) ErrorBanner(message: error!, onRetry: onStart),
      Card(margin: EdgeInsets.zero, child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            StatusLed(ok: true, active: running, label: running ? '运行中' : '已停止'),
            const Spacer(),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: t.bg, borderRadius: BorderRadius.circular(8),
                border: Border.all(color: t.line)),
              child: Text(hub?.driver == 'dart-fallback' ? '降级 · 纯 Dart 内存态' : 'Rust · axum + SQLite',
                style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted)),
            ),
          ]),
          const SizedBox(height: 12),
          SignalBar(
            address: hub == null || hub!.address.isEmpty
                ? 'http://127.0.0.1:8787（启动后生效）'
                : '${hub!.address}/push/${hub!.adminToken}',
            onCopy: () {
              final text = hub == null ? '' : '${hub!.address}/push/${hub!.adminToken}';
              Clipboard.setData(ClipboardData(text: text));
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('已复制本机推送地址'), duration: Duration(seconds: 2)));
            },
          ),
          const SizedBox(height: 12),
          _kv(context, '端口', hub?.port.toString() ?? '—', mono),
          _kv(context, '监听地址', hub?.address ?? '—', mono),
          _kv(context, '数据目录', hub?.dbDir ?? '—', mono),
          if (hub?.driver == 'dart-fallback')
            Padding(padding: const EdgeInsets.only(top: 8),
              child: Text('降级说明：Rust 核心未加载，本机中心为纯 Dart 内存实现，'
                  '重启客户端数据即清空；渠道投递仅支持 ntfy / 通用 Webhook。',
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.signal))),
        ]),
      )),
      const SizedBox(height: 12),
      Wrap(spacing: 10, runSpacing: 10, children: [
        FilledButton.icon(
          onPressed: busy ? null : onStart,
          icon: const Icon(Icons.play_arrow, size: 18),
          label: Text(running ? '重启服务' : '启动服务'),
          style: FilledButton.styleFrom(minimumSize: const Size(48, 44)),
        ),
        OutlinedButton.icon(
          onPressed: busy || !running ? null : onStop,
          icon: const Icon(Icons.stop, size: 18),
          label: const Text('停止服务'),
          style: OutlinedButton.styleFrom(minimumSize: const Size(48, 44)),
        ),
      ]),
      const SizedBox(height: 12),
      Card(margin: EdgeInsets.zero, child: Column(children: [
        ListTile(
          leading: Icon(Icons.receipt_long_outlined, color: t.muted),
          title: const Text('清空投递日志'),
          subtitle: const Text('删除本机中心记录的全部投递日志'),
          onTap: busy ? null : onClearLogs,
        ),
        Divider(height: 1, color: t.line),
        ListTile(
          leading: Icon(Icons.device_hub_outlined, color: t.muted),
          title: const Text('清空推送目标'),
          subtitle: const Text('删除本机中心的全部渠道配置（不删除云中心数据）'),
          onTap: busy ? null : onClearTargets,
        ),
        Divider(height: 1, color: t.line),
        ListTile(
          leading: Icon(Icons.restart_alt, color: t.fail),
          title: Text('重置本地中心数据', style: TextStyle(color: t.fail)),
          subtitle: const Text('停止服务并删除本地数据库，下次启动重建管理员账号'),
          onTap: busy ? null : onResetData,
        ),
      ])),
      const SizedBox(height: 8),
      Text('本机中心随客户端进程运行，仅监听 127.0.0.1，不对外网开放；'
            '如需局域网 / 外网推送，请切换到云中心或部署自建服务端。',
        style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
    ]);
  }

  static Widget _kv(BuildContext context, String k, String v, TextStyle mono) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(width: 76, child: Text(k,
          style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted))),
        Expanded(child: SelectableText(v, style: mono)),
      ]));
  }
}
