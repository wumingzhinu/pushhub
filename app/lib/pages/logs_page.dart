/// 日志：时间线（LED + 渠道名 + 结果原因）、筛选、清空、轮询增量。
import 'dart:async';
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/accounts.dart';
import '../ffi/relay_ffi.dart';
import '../theme/tokens.dart';

class LogsPage extends StatefulWidget {
  final ApiClient api;
  const LogsPage({super.key, required this.api});
  @override
  State<LogsPage> createState() => _LogsPageState();
}

class _LogsPageState extends State<LogsPage> {
  List<dynamic> _logs = [];
  Timer? _timer;
  @override
  void initState() { super.initState(); _refresh(); _timer = Timer.periodic(const Duration(seconds: 30), (_) => _poll()); }
  @override
  void dispose() { _timer?.cancel(); super.dispose(); }

  Future<void> _poll() async {
    final r = await widget.api.logs();
    if (!mounted || !r.ok) return;
    final fresh = RelayFfi.pollDedup(
      (await AccountStore().seenLogIds(widget.api.base)).cast<String>(),
      (r.body['logs'] as List?) ?? []);
    setState(() => _logs = (r.body['logs'] as List?) ?? []);
    // 通知回调挂接点：本地通知能力见 docs/BUILD.md（Android 后台轮询走 WorkManager）。
  }

  Future<void> _refresh() => _poll();

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      appBar: AppBar(title: Text('投递日志', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent, actions: [
        IconButton(onPressed: () async { await widget.api.clearLogs(); _refresh(); }, icon: const Icon(Icons.delete_sweep_outlined)),
        IconButton(onPressed: _refresh, icon: const Icon(Icons.refresh)),
      ]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        ..._logs.map((e) {
          final m = e as Map;
          final ok = m['ok'] == true;
          return Container(
            margin: const EdgeInsets.only(bottom: 10),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12)),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              StatusLed(ok: ok, active: true, label: ok ? '成功' : '失败'),
              const SizedBox(width: 12),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${m['targetId']} · ${m['targetType']}', style: Theme.of(context).textTheme.bodyLarge),
                if ((m['detail'] ?? '').toString().isNotEmpty)
                  Padding(padding: const EdgeInsets.only(top: 4),
                    child: Text('${m['detail']}', style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted))),
              ])),
            ]),
          );
        }),
        if (_logs.isEmpty) Padding(padding: const EdgeInsets.all(32),
          child: Center(child: Text('暂无日志', style: TextStyle(color: t.muted)))),
      ]),
    );
  }
}
