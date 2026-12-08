/// 我的：运行模式切换（云中心 / 本地中心）、账号信息、导入导出、本地服务面板。
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../core/local_hub_state.dart';
import '../ffi/relay_ffi.dart';
import '../theme/tokens.dart';
import 'applog_page.dart';
import 'dashboard_page.dart';
import 'groups_page.dart';
import 'local_hub_page.dart';

class MePage extends StatelessWidget {
  final ApiClient api;
  final Account account;
  /// 当前运行模式：'cloud' 云中心 | 'local' 本地中心
  final String mode;
  final LocalHubState? hub;
  final String? hubError; // 持久错误：不自动消失
  final bool hubBusy;
  final ValueChanged<bool> onModeChanged; // true=切到本地中心
  final VoidCallback onSwitch;
  final VoidCallback onLogout;
  final VoidCallback onHubStart;
  final VoidCallback onHubStop;
  final VoidCallback onHubClearLogs;
  final VoidCallback onHubClearTargets;
  final VoidCallback onHubResetData;
  /// 保存本地中心监听配置（端口 / 绑定地址）并重启服务。
  final void Function(int port, String host) onHubSaveConfig;
  const MePage({
    super.key,
    required this.api,
    required this.account,
    required this.mode,
    required this.hub,
    required this.hubError,
    required this.hubBusy,
    required this.onModeChanged,
    required this.onSwitch,
    required this.onLogout,
    required this.onHubStart,
    required this.onHubStop,
    required this.onHubClearLogs,
    required this.onHubClearTargets,
    required this.onHubResetData,
    required this.onHubSaveConfig,
  });

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final isLocal = mode == 'local';
    return Scaffold(
      appBar: AppBar(title: Text('我的', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text('运行模式', style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted)),
        const SizedBox(height: 8),
        SegmentedButton<String>(
          segments: const [
            ButtonSegment(value: 'cloud', icon: Icon(Icons.cloud_outlined, size: 18), label: Text('云中心')),
            ButtonSegment(value: 'local', icon: Icon(Icons.memory, size: 18), label: Text('本地中心')),
          ],
          selected: {mode},
          onSelectionChanged: (s) { if (s.first != mode) onModeChanged(s.first == 'local'); },
          style: ButtonStyle(
            minimumSize: WidgetStateProperty.all(const Size(0, 44)),
            side: WidgetStateProperty.all(BorderSide(color: t.line)),
          ),
        ),
        const SizedBox(height: 6),
        Text(isLocal
            ? '本机即服务：推送接口由客户端内置服务提供，无需云中心。'
            : '推送经由你的云中心（CF Worker / 自建）转发。',
          style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
        const SizedBox(height: 16),
        if (isLocal) ...[
          LocalHubPanel(
            hub: hub, error: hubError, busy: hubBusy,
            onStart: onHubStart, onStop: onHubStop,
            onClearLogs: onHubClearLogs, onClearTargets: onHubClearTargets,
            onResetData: onHubResetData,
            onSaveConfig: onHubSaveConfig,
          ),
        ] else ...[
          if (hubError != null) ErrorBanner(message: hubError!, onRetry: () => onModeChanged(true)),
          Card(margin: EdgeInsets.zero, child: ListTile(
            leading: Icon(Icons.cell_tower, color: t.signal),
            title: Text(account.label.isEmpty ? account.base : account.label),
            subtitle: Text(account.base),
          )),
          const SizedBox(height: 12),
          ListTile(leading: const Icon(Icons.swap_horiz), title: const Text('切换账号'),
            subtitle: const Text('同一设备可保存多个服务端账号'), onTap: onSwitch),
          ListTile(leading: const Icon(Icons.dashboard_outlined), title: const Text('推送状态'),
            subtitle: const Text('推送地址 / 中心概览'), onTap: () => Navigator.push(context, MaterialPageRoute(
              builder: (_) => DashboardPage(api: api, account: account)))),
          ListTile(leading: const Icon(Icons.storefront_outlined), title: const Text('协作空间'),
            subtitle: const Text('按群组名定向推送'), onTap: () => Navigator.push(context, MaterialPageRoute(
              builder: (_) => GroupsPage(api: api, base: account.base)))),
          ListTile(leading: const Icon(Icons.logout), title: const Text('断开连接'), onTap: onLogout),
        ],
        const Divider(),
        ListTile(leading: const Icon(Icons.article_outlined), title: const Text('应用日志'),
          subtitle: const Text('连接 / 推送 / 本地中心 / 模式切换全量记录，可复制导出'),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.push(context, MaterialPageRoute(
            builder: (_) => AppLogPage(cloudBase: isLocal ? null : account.base)))),
        ListTile(leading: const Icon(Icons.memory), title: const Text('Rust 核心库'),
          subtitle: Text(RelayFfi.available
            ? '已加载（FFI 生效，本地中心为完整 axum + SQLite 服务）'
            : '未加载（纯 Dart 降级实现，本地中心为内存态子集）')),
        ListTile(leading: const Icon(Icons.cloud_sync_outlined), title: const Text('配置导入导出'),
          subtitle: const Text('push-relay targets 格式，详见 docs/BUILD.md')),
        const Divider(),
        Padding(padding: const EdgeInsets.all(8), child: Text('PushHub v2.7.0 · API 契约兼容 push-relay',
          style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted))),
      ]),
    );
  }
}
