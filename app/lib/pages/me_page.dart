/// 我的：运行模式切换（云中心 / 本地中心）、账号信息、导入导出、本地服务面板。
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/api_client.dart';
import '../core/applog.dart';
import '../core/accounts.dart';
import '../core/local_hub_state.dart';
import '../core/notify.dart';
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
        const _NotifyCard(),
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
        Padding(padding: const EdgeInsets.all(8), child: Text('PushHub v2.9.0 · API 契约兼容 push-relay',
          style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted))),
      ]),
    );
  }
}

/// 通知接收设置卡（v2.8.0 App 作为推送目标）：
/// 软开关 + 系统权限状态检测 + 未授权引导跳系统设置 + 厂商省电排查说明。
class _NotifyCard extends StatefulWidget {
  const _NotifyCard();

  @override
  State<_NotifyCard> createState() => _NotifyCardState();
}

class _NotifyCardState extends State<_NotifyCard> {
  static const _method = MethodChannel('pushhub/notify');
  bool _on = true;      // 软开关（App 内接收开关）
  bool _sysOn = true;   // 系统通知可用（权限/开关）
  bool _checking = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final sp = await SharedPreferences.getInstance();
    final sys = await NotifyCenter.enabled;
    if (!mounted) return;
    setState(() {
      _on = sp.getBool('pushhub.notify_enabled') ?? true;
      _sysOn = sys;
      _checking = false;
    });
  }

  Future<void> _toggle(bool v) async {
    final sp = await SharedPreferences.getInstance();
    await sp.setBool('pushhub.notify_enabled', v);
    setState(() => _on = v);
    AppLog.info(AppLogCat.app, '接收推送通知开关: ${v ? '开' : '关'}');
    if (v && !_sysOn) {
      // 重新走一次系统权限申请（Android 13+），失败引导去系统设置
      final ok = await NotifyCenter.requestPermission();
      if (!mounted) return;
      setState(() => _sysOn = ok);
    }
  }

  Future<void> _openSystemSettings() async {
    try {
      await _method.invokeMethod('openNotificationSettings');
    } catch (_) {
      // 非 Android（桌面/iOS 降级）：提示手动去系统设置
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('请在系统设置 → 应用 → PushHub → 通知 中开启'), duration: Duration(seconds: 3)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Card(margin: EdgeInsets.zero, child: Column(children: [
      SwitchListTile(
        secondary: Icon(Icons.notifications_active_outlined, color: t.signal),
        title: const Text('接收推送通知'),
        subtitle: const Text('App 运行期间每 30 秒检查新消息并弹系统通知，点击通知回到消息页'),
        value: _on,
        onChanged: _checking ? null : _toggle,
      ),
      if (!_sysOn) ...[
        Divider(height: 1, color: t.line),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(Icons.notifications_off_outlined, size: 18, color: t.fail),
              const SizedBox(width: 8),
              Expanded(child: Text('系统通知已被关闭，收不到任何推送',
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.fail))),
            ]),
            const SizedBox(height: 10),
            SizedBox(width: double.infinity, child: FilledButton.tonalIcon(
              onPressed: _openSystemSettings,
              icon: const Icon(Icons.open_in_new, size: 16),
              label: const Text('去开启系统通知'),
              style: FilledButton.styleFrom(minimumSize: const Size(48, 44)))),
          ]),
        ),
      ],
      Divider(height: 1, color: t.line),
      ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: 16),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
        leading: Icon(Icons.battery_saver_outlined, color: t.muted),
        title: const Text('通知不弹？省电策略排查'),
        subtitle: const Text('厂商 ROM 冻结后台的应对步骤'),
        children: [
          Text('收不到通知时按以下顺序检查（App 运行期间才能接收；进程被系统冻结或杀掉后无法接收，'
              '这是无厂商推送通道方案的固有限制）：',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
          const SizedBox(height: 8),
          _step(context, '1. 系统通知开关', '系统设置 → 应用 → PushHub → 通知：允许通知（上面「去开启系统通知」按钮直达）'),
          _step(context, '2. 电池 / 省电策略', '系统设置 → 应用 → PushHub → 电池：改为「不受限制 / 允许后台运行」'),
          _step(context, '3. 一加 / ColorOS', '「电池」→「更多设置」→「应用速冻」关闭 PushHub；并加入「睡眠待机优化」白名单'),
          _step(context, '4. 小米 MIUI', '「省电策略」改为「无限制」；多任务页下拉 PushHub 卡片加锁；自启动权限打开'),
          _step(context, '5. 华为 / 荣耀', '「启动管理」→ 手动管理：允许自启动 / 关联启动 / 后台活动'),
          _step(context, '6. vivo / iQOO', '「后台耗电管理」→ 允许后台高耗电；电池白名单加入'),
          _step(context, '7. 本地中心模式', '本地服务依赖前台常驻通知（系统设置中开启 PushHub 的「常驻通知」），杀掉常驻通知会同时停掉本地接收'),
        ],
      ),
    ]));
  }

  static Widget _step(BuildContext context, String k, String v) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Padding(padding: const EdgeInsets.only(bottom: 6), child: Row(
      crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(k, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.signal)),
        const SizedBox(width: 8),
        Expanded(child: Text(v, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted))),
      ]));
  }
}
