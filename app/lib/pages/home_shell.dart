/// 应用外壳：≤600dp 底部导航（状态/目标/空间/日志/我的），宽屏 NavigationRail。
/// 运行模式：云中心（远程 API）与本地中心（客户端内嵌 relay-server）。
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../core/applog.dart';
import '../core/local_hub.dart';
import '../core/local_hub_state.dart';
import '../core/notify.dart';
import '../theme/tokens.dart';
import 'login_page.dart';
import 'welcome_page.dart';
import 'targets_page.dart';
import 'logs_page.dart';
import 'messages_page.dart';
import 'send_page.dart';
import 'me_page.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  Account? _account;
  ApiClient? _api;
  String _mode = 'cloud';
  LocalHubState? _hub;
  String? _hubError;
  bool _hubBusy = false;
  int _index = 0;
  bool _loading = true;
  /// 首启引导完成（用户明确选过运行模式）；false 时先显示模式选择页
  bool _onboarded = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    NotifyCenter.requestPermission(); // Android 13+ 申请 POST_NOTIFICATIONS（已授权则无感）
    _restore();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) MsgPoller.pollNow(); // 回前台立即补拉
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    MsgPoller.stop();
    super.dispose();
  }

  /// 通知轮询跟随当前 API（账号 id 作记忆键；本地中心模式统一记 local）。
  void _retargetPoller() {
    MsgPoller.retarget(_api, _account?.id ?? 'local');
  }

  Future<void> _restore() async {
    final store = AccountStore();
    if (!await store.onboarded()) {
      if (!mounted) return;
      setState(() { _onboarded = false; _loading = false; });
      return;
    }
    final savedMode = await store.mode();
    AppLog.info(AppLogCat.mode, '启动恢复：运行模式=$savedMode');
    if (savedMode == 'local') {
      await _enterLocal(silent: true);
    }
    if (_account == null || _mode != 'local') {
      final id = await store.currentId();
      Account? a;
      if (id != null) {
        final all = await store.list();
        a = all.where((x) => x.id == id).firstOrNull;
      }
      if (!mounted) return;
      setState(() {
        if (_mode != 'local') {
          _account = a;
          _api = a == null ? null : ApiClient(base: a.base, key: a.key);
          _retargetPoller();
          _mode = 'cloud';
        }
        _loading = false;
      });
    }
  }

  /// 进入本地中心：启动内嵌服务并以本机地址构建 API 客户端。
  Future<void> _enterLocal({bool silent = false}) async {
    setState(() { _hubBusy = true; if (!silent) _hubError = null; });
    try {
      await LocalHub.notifyNativeForeground(true);
      final hub = await LocalHub.ensureStarted();
      if (!mounted) return;
      setState(() {
        _mode = 'local';
        _hub = hub;
        _hubError = null;
        _account = Account(id: 'local-hub', label: '本机中心', base: hub.address, key: hub.adminToken, username: 'admin');
        _api = ApiClient(base: hub.address, key: hub.adminToken);
        _retargetPoller();
        _index = 0;
      });
      await AccountStore().setMode('local');
      await AccountStore().setOnboarded();
      _onboarded = true;
      AppLog.info(AppLogCat.hub, '本地中心已启动：${hub.address}（driver=${hub.driver}, port=${hub.port}）');
      AppLog.info(AppLogCat.mode, '已切换到本地中心模式');
    } catch (e) {
      if (!mounted) return;
      setState(() { _hubError = '本地中心启动失败：$e'; });
      AppLog.error(AppLogCat.hub, '本地中心启动失败', detail: '$e');
      await AccountStore().setMode('cloud');
    } finally {
      if (mounted) setState(() => _hubBusy = false);
    }
  }

  /// 切回云中心：停掉本机服务，恢复云端账号。
  Future<void> _exitLocal() async {
    setState(() { _hubBusy = true; });
    try {
      await AccountStore().setMode('cloud');
      await LocalHub.notifyNativeForeground(false);
      await LocalHub.stop();
      AppLog.info(AppLogCat.hub, '本地中心已停止');
      AppLog.info(AppLogCat.mode, '已切换回云中心模式');
    } finally {
      final id = await AccountStore().currentId();
      Account? a;
      if (id != null) {
        final all = await AccountStore().list();
        a = all.where((x) => x.id == id).firstOrNull;
      }
      if (!mounted) return;
      setState(() {
        _mode = 'cloud';
        _hub = null;
        _account = a;
        _api = a == null ? null : ApiClient(base: a.base, key: a.key);
        _retargetPoller();
        _hubBusy = false;
      });
    }
  }

  Future<void> _switchAccount() async {
    final picked = await showModalBottomSheet<Account>(
      context: context,
      builder: (_) => _AccountSheet(current: _account),
    );
    if (picked != null) {
      AppLog.info(AppLogCat.mode, '切换账号 → ${picked.label.isEmpty ? picked.base : picked.label}（${picked.base}）');
      await AccountStore().setCurrent(picked.id);
      await AccountStore().setMode('cloud');
      setState(() {
        _mode = 'cloud';
        _account = picked;
        _api = ApiClient(base: picked.base, key: picked.key);
        _retargetPoller();
        _index = 0;
      });
    }
  }

  /// 首启模式选择：local=true 直接启动本地中心；否则进云端连接页（服务地址 + ADMIN_TOKEN）。
  Future<void> _onWelcomeSelected(bool local) async {
    AppLog.info(AppLogCat.mode, '首启模式选择：${local ? '本地服务' : '云端服务'}');
    if (local) {
      await _enterLocal();
      return;
    }
    final a = await Navigator.of(context).push<Account>(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
    if (a != null) {
      await AccountStore().setCurrent(a.id);
      await AccountStore().setMode('cloud');
      await AccountStore().setOnboarded();
      AppLog.info(AppLogCat.mode, '首启选择云端，已连接 ${a.base}');
      if (!mounted) return;
      setState(() {
        _onboarded = true;
        _mode = 'cloud';
        _account = a;
        _api = ApiClient(base: a.base, key: a.key);
        _retargetPoller();
      });
    }
  }

  void _goLogin() async {
    final a = await Navigator.of(context).push<Account>(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
    if (a != null) {
      await AccountStore().setCurrent(a.id);
      await AccountStore().setMode('cloud');
      setState(() { _mode = 'cloud'; _account = a; _api = ApiClient(base: a.base, key: a.key); });
    }
  }

  Future<void> _onModeChanged(bool toLocal) async {
    if (toLocal) {
      await _enterLocal();
    } else {
      await _exitLocal();
    }
  }

  Future<void> _hubStart() async {
    setState(() { _hubBusy = true; _hubError = null; });
    try {
      await LocalHub.notifyNativeForeground(true);
      final hub = await LocalHub.ensureStarted(forceRestart: true);
      if (!mounted) return;
      setState(() {
        _hub = hub;
        _account = Account(id: 'local-hub', label: '本机中心', base: hub.address, key: hub.adminToken, username: 'admin');
        _api = ApiClient(base: hub.address, key: hub.adminToken);
        _retargetPoller();
      });
      AppLog.info(AppLogCat.hub, '本地中心已（重）启动：${hub.address}（driver=${hub.driver}, port=${hub.port}）');
    } catch (e) {
      if (!mounted) return;
      setState(() { _hubError = '本地中心启动失败：$e'; });
      AppLog.error(AppLogCat.hub, '本地中心（重）启动失败', detail: '$e');
    } finally {
      if (mounted) setState(() => _hubBusy = false);
    }
  }

  Future<void> _hubStop() async {
    setState(() { _hubBusy = true; });
    try {
      await LocalHub.notifyNativeForeground(false);
      await LocalHub.stop();
      if (!mounted) return;
      setState(() { _hub = null; });
      AppLog.info(AppLogCat.hub, '本地中心已停止');
    } catch (e) {
      if (!mounted) return;
      setState(() { _hubError = '停止失败：$e'; });
      AppLog.error(AppLogCat.hub, '本地中心停止失败', detail: '$e');
    } finally {
      if (mounted) setState(() => _hubBusy = false);
    }
  }

  Future<void> _hubOp(Future<void> Function() op, {bool restartAfter = false}) async {
    setState(() { _hubBusy = true; _hubError = null; });
    try {
      await op();
      if (restartAfter) await _hubStart();
    } catch (e) {
      if (!mounted) return;
      setState(() { _hubError = '操作失败：$e'; });
    } finally {
      if (mounted) setState(() => _hubBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    if (!_onboarded) {
      return Scaffold(body: WelcomePage(onModeSelected: _onWelcomeSelected, busy: _hubBusy, error: _hubError));
    }
    if (_mode == 'local' && _api != null && _account != null) {
      return _shell(context, isLocal: true);
    }
    if (_api == null || _account == null) {
      return Scaffold(body: LoginPage(onDone: (a) async {
        await AccountStore().setCurrent(a.id);
        await AccountStore().setMode('cloud');
        AppLog.info(AppLogCat.conn, '已连接 ${a.base}');
        setState(() { _mode = 'cloud'; _account = a; _api = ApiClient(base: a.base, key: a.key); });
      }));
    }
    return _shell(context, isLocal: false);
  }

  Widget _shell(BuildContext context, {required bool isLocal}) {
    final pages = [
      MessagesPage(api: _api!),
      TargetsPage(api: _api!),
      SendPage(api: _api!),
      LogsPage(api: _api!),
      MePage(
        api: _api!, account: _account!,
        mode: _mode, hub: _hub, hubError: _hubError, hubBusy: _hubBusy,
        onModeChanged: _onModeChanged,
        onSwitch: _switchAccount,
        onLogout: () async {
          if (_mode == 'local') { await _exitLocal(); return; }
          await AccountStore().setCurrent(null);
          setState(() { _account = null; _api = null; });
        },
        onHubStart: _hubStart,
        onHubStop: _hubStop,
        onHubClearLogs: () => _hubOp(() async {
          await _api!.clearLogs();
        }),
        onHubClearTargets: () => _hubOp(() async {
          await _api!.clearTargets();
        }),
        onHubResetData: () => _hubOp(() async {
          await LocalHub.resetData();
        }, restartAfter: true),
        onHubSaveConfig: (port, host) => _hubOp(() async {
          await LocalHub.saveConfig(port: port, host: host);
        }, restartAfter: true),
      ),
    ];
    return LayoutBuilder(builder: (context, c) {
      final wide = c.maxWidth >= 840;
      final t = Theme.of(context).extension<AppTokens>()!;
      final dests = const [
        NavigationDestination(icon: Icon(Icons.chat_bubble_outline), selectedIcon: Icon(Icons.chat_bubble), label: '消息'),
        NavigationDestination(icon: Icon(Icons.device_hub_outlined), selectedIcon: Icon(Icons.device_hub), label: '目标'),
        NavigationDestination(icon: Icon(Icons.send_outlined), selectedIcon: Icon(Icons.send), label: '发送'),
        NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long), label: '日志'),
        NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: '我的'),
      ];
      if (wide) {
        return Scaffold(
          body: Row(children: [
            NavigationRail(
              selectedIndex: _index, onDestinationSelected: (i) => setState(() => _index = i),
              labelType: NavigationRailLabelType.all,
              destinations: dests.map((d) => NavigationRailDestination(
                icon: d.icon, selectedIcon: d.selectedIcon!, label: Text(d.label))).toList(),
            ),
            VerticalDivider(width: 1, color: t.line),
            Expanded(child: pages[_index]),
          ]),
        );
      }
      return Scaffold(
        body: pages[_index],
        bottomNavigationBar: NavigationBar(destinations: dests, selectedIndex: _index,
          onDestinationSelected: (i) => setState(() => _index = i)),
      );
    });
  }
}

class _AccountSheet extends StatelessWidget {
  final Account? current;
  const _AccountSheet({this.current});
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return SafeArea(child: FutureBuilder<List<Account>>(
      future: AccountStore().list(),
      builder: (context, snap) {
        final all = snap.data ?? [];
        return Column(mainAxisSize: MainAxisSize.min, children: [
          const Padding(padding: EdgeInsets.all(16), child: Align(alignment: Alignment.centerLeft,
            child: Text('切换账号', style: TextStyle(fontWeight: FontWeight.w600)))),
          ...all.map((a) => ListTile(
            leading: Icon(a.id == current?.id ? Icons.check_circle : Icons.radio_button_unchecked,
              color: a.id == current?.id ? t.ok : t.muted),
            title: Text(a.label.isEmpty ? a.base : a.base == a.label ? a.base : a.label),
            subtitle: Text(a.username.isEmpty ? a.base : '${a.username} · ${a.base}'),
            onTap: () => Navigator.pop(context, a),
          )),
          if (all.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('还没有保存的账号')),
          const SizedBox(height: 8),
        ]);
      },
    ));
  }
}

extension _FirstOrNull<T> on Iterable<T> {
  T? get firstOrNull => isEmpty ? null : first;
}
