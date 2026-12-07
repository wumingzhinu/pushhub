/// 我的：账号信息、切换账号、退出、设置入口（轮询/通知/导入导出说明）。
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../ffi/relay_ffi.dart';
import '../theme/tokens.dart';

class MePage extends StatelessWidget {
  final ApiClient api;
  final Account account;
  final VoidCallback onSwitch;
  final VoidCallback onLogout;
  const MePage({super.key, required this.api, required this.account, required this.onSwitch, required this.onLogout});

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      appBar: AppBar(title: Text('我的', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Card(margin: EdgeInsets.zero, child: ListTile(
          leading: Icon(Icons.cell_tower, color: t.signal),
          title: Text(account.label.isEmpty ? account.base : account.label),
          subtitle: Text(account.base),
        )),
        const SizedBox(height: 12),
        ListTile(leading: const Icon(Icons.swap_horiz), title: const Text('切换账号'),
          subtitle: const Text('同一设备可保存多个服务端账号'), onTap: onSwitch),
        ListTile(leading: const Icon(Icons.logout), title: const Text('断开连接'), onTap: onLogout),
        const Divider(),
        ListTile(leading: const Icon(Icons.memory), title: const Text('Rust 核心库'),
          subtitle: Text(RelayFfi.available ? '已加载（FFI 生效）' : '未加载（纯 Dart 降级实现）')),
        ListTile(leading: const Icon(Icons.cloud_sync_outlined), title: const Text('配置导入导出'),
          subtitle: const Text('push-relay targets 格式，详见 docs/BUILD.md')),
        const Divider(),
        Padding(padding: const EdgeInsets.all(8), child: Text('PushHub v2.0.0 · API 契约兼容 push-relay',
          style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted))),
      ]),
    );
  }
}
