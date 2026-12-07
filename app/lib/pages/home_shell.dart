/// 应用外壳：≤600dp 底部导航（状态/目标/空间/日志/我的），宽屏 NavigationRail。
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../theme/tokens.dart';
import 'login_page.dart';
import 'dashboard_page.dart';
import 'targets_page.dart';
import 'groups_page.dart';
import 'logs_page.dart';
import 'me_page.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  Account? _account;
  ApiClient? _api;
  int _index = 0;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _restore();
  }

  Future<void> _restore() async {
    final store = AccountStore();
    final id = await store.currentId();
    Account? a;
    if (id != null) {
      final all = await store.list();
      a = all.where((x) => x.id == id).firstOrNull;
    }
    setState(() {
      _account = a;
      _api = a == null ? null : ApiClient(base: a.base, key: a.key);
      _loading = false;
    });
  }

  Future<void> _switchAccount() async {
    final picked = await showModalBottomSheet<Account>(
      context: context,
      builder: (_) => _AccountSheet(current: _account),
    );
    if (picked != null) {
      await AccountStore().setCurrent(picked.id);
      setState(() {
        _account = picked;
        _api = ApiClient(base: picked.base, key: picked.key);
        _index = 0;
      });
    }
  }

  void _goLogin() async {
    final a = await Navigator.of(context).push<Account>(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
    if (a != null) {
      await AccountStore().setCurrent(a.id);
      setState(() { _account = a; _api = ApiClient(base: a.base, key: a.key); });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    if (_api == null || _account == null) {
      return Scaffold(body: LoginPage(onDone: (a) async {
        await AccountStore().setCurrent(a.id);
        setState(() { _account = a; _api = ApiClient(base: a.base, key: a.key); });
      }));
    }
    final pages = [
      DashboardPage(api: _api!, account: _account!),
      TargetsPage(api: _api!),
      GroupsPage(api: _api!, base: _account!.base),
      LogsPage(api: _api!),
      MePage(api: _api!, account: _account!, onSwitch: _switchAccount, onLogout: () async {
        await AccountStore().setCurrent(null);
        setState(() { _account = null; _api = null; });
      }),
    ];
    return LayoutBuilder(builder: (context, c) {
      final wide = c.maxWidth >= 840;
      final t = Theme.of(context).extension<AppTokens>()!;
      final dests = const [
        NavigationDestination(icon: Icon(Icons.podcasts_outlined), selectedIcon: Icon(Icons.podcasts), label: '状态'),
        NavigationDestination(icon: Icon(Icons.device_hub_outlined), selectedIcon: Icon(Icons.device_hub), label: '目标'),
        NavigationDestination(icon: Icon(Icons.groups_outlined), selectedIcon: Icon(Icons.groups), label: '空间'),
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
            title: Text(a.label.isEmpty ? a.base : a.label),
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
