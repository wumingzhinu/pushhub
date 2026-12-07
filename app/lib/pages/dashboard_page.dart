/// 状态页：扇出面板（签名元素）+ 目标 LED 总览。
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../theme/tokens.dart';

class DashboardPage extends StatefulWidget {
  final ApiClient api;
  final Account account;
  const DashboardPage({super.key, required this.api, required this.account});
  @override
  State<DashboardPage> createState() => _DashboardPageState();
}

class _DashboardPageState extends State<DashboardPage> {
  Map<String, dynamic>? _state;
  String? _error;
  bool _loading = true;

  @override
  void initState() { super.initState(); _refresh(); }

  Future<void> _refresh() async {
    setState(() { _loading = true; });
    final r = await widget.api.state();
    if (!mounted) return;
    setState(() {
      _loading = false;
      if (r.ok) { _state = r.body; _error = null; } else { _error = r.error ?? '状态码 ${r.status}'; }
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final targets = (_state?['targets'] as List?) ?? [];
    final enabled = targets.where((x) => (x as Map)['enabled'] == true).length;
    return Scaffold(
      appBar: AppBar(title: Text('状态 · ${widget.account.label}', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent, actions: [
          IconButton(onPressed: _refresh, icon: const Icon(Icons.refresh)),
        ]),
      body: _loading
        ? const Center(child: CircularProgressIndicator())
        : _error != null
          ? _ErrorBanner(message: _error!, onRetry: _refresh)
          : RefreshIndicator(onRefresh: _refresh, child: ListView(
              padding: const EdgeInsets.all(16), children: [
              SignalBar(
                address: '${widget.account.base}/push/${widget.account.key}',
                onCopy: () {
                  Clipboard.setData(ClipboardData(text: '${widget.account.base}/push/${widget.account.key}'));
                  ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('已复制'), duration: Duration(seconds: 2)));
                }),
              const SizedBox(height: 16),
              Row(children: [
                StatusLed(ok: true, active: enabled > 0, label: '$enabled/${targets.length} 个目标启用'),
                const Spacer(),
                Text('渠道类型 ${((_state?['types'] as Map?) ?? {}).length} 种',
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
              ]),
              const SizedBox(height: 12),
              ...targets.map((x) {
                final m = x as Map;
                return Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12),
                    border: Border(left: BorderSide(
                      color: m['enabled'] == true ? t.ok : t.idle, width: 3))),
                  child: Row(children: [
                    Expanded(child: Text('${m['id']}', style: Theme.of(context).textTheme.titleMedium)),
                    Text('${m['type']}', style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
                  ]),
                );
              }),
              if (targets.isEmpty)
                Padding(padding: const EdgeInsets.all(32), child: Center(child: Column(children: [
                  Icon(Icons.device_hub_outlined, size: 40, color: t.idle),
                  const SizedBox(height: 12),
                  const Text('还没有配置推送目标'),
                  const SizedBox(height: 12),
                  Text('到「目标」页添加 Telegram、Bark、企微、ntfy 等渠道',
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
                ]))),
            ])),
    );
  }
}

class _ErrorBanner extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const _ErrorBanner({required this.message, required this.onRetry});
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Container(
      margin: const EdgeInsets.all(16), padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12),
        border: Border(left: BorderSide(color: t.fail, width: 4))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [Icon(Icons.error_outline, color: t.fail), const SizedBox(width: 8),
          Text('连接失败', style: Theme.of(context).textTheme.titleMedium)]),
        const SizedBox(height: 8),
        Text(message, style: Theme.of(context).textTheme.bodyMedium),
        const SizedBox(height: 12),
        OutlinedButton(onPressed: onRetry, child: const Text('重试')),
      ]),
    );
  }
}
