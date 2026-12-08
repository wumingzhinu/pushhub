/// 消息：全部推送记录（标题/内容/时间/投递结果）、搜索筛选、详情、手动重发、
/// 直接发送推送（标题+内容+可选目标）、AI 智能总结（今日/单条，走 Workers AI）。
import 'dart:async';

import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/applog.dart';
import '../theme/tokens.dart';
import 'logs_page.dart';

class MessagesPage extends StatefulWidget {
  final ApiClient api;
  const MessagesPage({super.key, required this.api});
  @override
  State<MessagesPage> createState() => _MessagesPageState();
}

class _MessagesPageState extends State<MessagesPage> {
  List<dynamic> _msgs = [];
  List<Map<String, dynamic>> _targets = [];
  String _filter = 'all';
  String _query = '';
  bool _busy = false;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _refresh();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final r = await widget.api.messages();
    if (!mounted || !r.ok) return;
    setState(() => _msgs = (r.body['messages'] as List?) ?? []);
  }

  Future<void> _refresh() async {
    await _load();
    final r = await widget.api.state();
    if (!mounted || !r.ok) return;
    final list = <Map<String, dynamic>>[];
    for (final e in ((r.body['targets'] as List?) ?? const [])) {
      final m = Map<String, dynamic>.from(e as Map);
      if (m['enabled'] == false) continue;
      list.add(m);
    }
    setState(() => _targets = list);
  }

  List<dynamic> get _filtered {
    final q = _query.trim().toLowerCase();
    return _msgs.where((e) {
      final m = Map<String, dynamic>.from(e as Map);
      if (q.isNotEmpty &&
          !(m['title'] ?? '').toString().toLowerCase().contains(q) &&
          !(m['content'] ?? '').toString().toLowerCase().contains(q)) {
        return false;
      }
      final rs = (m['results'] as List?) ?? const [];
      var okn = 0;
      for (final r in rs) {
        if ((r as Map)['ok'] == true) okn += 1;
      }
      if (_filter == 'ok' && okn < rs.length) return false;
      if (_filter == 'fail' && okn == rs.length) return false;
      return true;
    }).toList();
  }

  String _fmtTime(int ts) {
    final d = DateTime.fromMillisecondsSinceEpoch(ts);
    String p(int x) => x < 10 ? '0$x' : '$x';
    return '${d.month}月${d.day}日 ${p(d.hour)}:${p(d.minute)}';
  }

  Future<void> _send() async {
    final titleCtrl = TextEditingController();
    final contentCtrl = TextEditingController();
    final sel = <String>{for (final t in _targets) t['id'].toString()};
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding:
            EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom, left: 16, right: 16, top: 20),
        child: StatefulBuilder(builder: (ctx, setSheet) {
          return SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('发送推送', style: Theme.of(ctx).textTheme.titleLarge),
              const SizedBox(height: 12),
              TextField(controller: titleCtrl, decoration: const InputDecoration(labelText: '标题（可留空，默认「推送通知」）')),
              const SizedBox(height: 10),
              TextField(controller: contentCtrl, maxLines: 4, decoration: const InputDecoration(labelText: '内容 *')),
              const SizedBox(height: 8),
              if (_targets.isEmpty)
                const Text('当前没有启用的推送目标；发送会记录消息但不会投递。', style: TextStyle(fontSize: 13))
              else ...[
                const Text('投递目标（默认全部启用目标）：', style: TextStyle(fontSize: 13)),
                ..._targets.map((t) => CheckboxListTile(
                      dense: true,
                      value: sel.contains(t['id'].toString()),
                      onChanged: (v) => setSheet(() {
                        final id = t['id'].toString();
                        if (v == true) { sel.add(id); } else { sel.remove(id); }
                      }),
                      title: Text('${t['name'] ?? t['id']}（${t['type']}）'),
                    )),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, contentCtrl.text.trim().isNotEmpty),
                child: const Text('发送'),
              ),
              const SizedBox(height: 16),
            ]),
          );
        }),
      ),
    );
    titleCtrl.dispose();
    contentCtrl.dispose();
    if (ok != true) return;
    final r = await widget.api.sendMessage(titleCtrl.text.trim(), contentCtrl.text.trim(),
        sel.length == _targets.length ? null : sel.toList());
    if (!mounted) return;
    if (r.ok) {
      AppLog.info(AppLogCat.push, '消息页发送推送成功');
      await _load();
    } else {
      _toast('发送失败：${r.error ?? r.status}');
    }
  }

  Future<void> _resend(String id) async {
    setState(() => _busy = true);
    final r = await widget.api.resendMessage(id);
    if (!mounted) return;
    setState(() => _busy = false);
    if (r.ok) {
      _toast('已重发');
      await _load();
    } else {
      _toast('重发失败：${r.error ?? r.status}');
    }
  }

  Future<void> _summary(String scope, {String? id}) async {
    setState(() => _busy = true);
    final r = await widget.api.aiSummary(scope, id: id);
    if (!mounted) return;
    setState(() => _busy = false);
    final text = r.ok ? ((r.body['summary'] ?? '').toString()) : (r.error ?? 'HTTP ${r.status}');
    if (!mounted) return;
    await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
      title: Text(r.ok ? 'AI 总结' : '总结不可用'),
      content: SingleChildScrollView(child: Text(text.isEmpty ? '（空）' : text)),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('关闭'))],
    ));
    if (!r.ok) {
      AppLog.warn(AppLogCat.app, 'AI 总结失败', detail: text);
    }
  }

  void _toast(String s) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));
  }

  void _detail(Map<String, dynamic> m) {
    final rs = (m['results'] as List?) ?? const [];
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 16),
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text((m['title'] ?? '(无标题)').toString(), style: Theme.of(ctx).textTheme.titleLarge),
            const SizedBox(height: 6),
            Text(_fmtTime((m['ts'] ?? 0) as int), style: TextStyle(color: Theme.of(ctx).extension<AppTokens>()!.muted, fontSize: 13)),
            const SizedBox(height: 12),
            Text((m['content'] ?? '').toString()),
            const SizedBox(height: 12),
            if (rs.isEmpty)
              const Text('本次推送没有投递任何目标。', style: TextStyle(fontSize: 13))
            else
              ...rs.map((e) {
                final r = Map<String, dynamic>.from(e as Map);
                return Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(children: [
                    Icon(r['ok'] == true ? Icons.check_circle_outline : Icons.error_outline,
                        size: 16, color: r['ok'] == true ? Theme.of(ctx).extension<AppTokens>()!.ok : Theme.of(ctx).extension<AppTokens>()!.fail),
                    const SizedBox(width: 6),
                    Expanded(child: Text('${r['type']} · ${r['targetId'] ?? ''}${r['ok'] == true ? '' : '：${(r['detail'] ?? '').toString()}'}',
                        style: const TextStyle(fontSize: 13))),
                  ]),
                );
              }),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: OutlinedButton.icon(
                onPressed: _busy ? null : () { Navigator.pop(ctx); _resend(m['id'].toString()); },
                icon: const Icon(Icons.refresh), label: const Text('重发'))),
              const SizedBox(width: 10),
              Expanded(child: OutlinedButton.icon(
                onPressed: _busy ? null : () { Navigator.pop(ctx); _summary('single', id: m['id'].toString()); },
                icon: const Icon(Icons.auto_awesome), label: const Text('AI 总结'))),
            ]),
            const SizedBox(height: 16),
          ]),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final list = _filtered;
    return Scaffold(
      appBar: AppBar(
        title: Text('消息', style: Theme.of(context).textTheme.titleMedium),
        actions: [
          IconButton(icon: const Icon(Icons.auto_awesome), tooltip: '今日消息总结',
              onPressed: _busy ? null : () => _summary('today')),
          IconButton(icon: const Icon(Icons.receipt_long), tooltip: '投递日志',
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => LogsPage(api: widget.api)))),
          IconButton(icon: const Icon(Icons.refresh), tooltip: '刷新', onPressed: _refresh),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _send,
        icon: const Icon(Icons.send_outlined),
        label: const Text('发送推送'),
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
          child: Row(children: [
            Expanded(child: TextField(
              onChanged: (v) => setState(() => _query = v),
              decoration: const InputDecoration(isDense: true, hintText: '搜索标题/内容', prefixIcon: Icon(Icons.search)),
            )),
          ]),
        ),
        SizedBox(
          height: 44,
          child: Row(children: [
            const SizedBox(width: 12),
            ChoiceChip(label: const Text('全部'), selected: _filter == 'all', onSelected: (_) => setState(() => _filter = 'all')),
            const SizedBox(width: 8),
            ChoiceChip(label: const Text('全部成功'), selected: _filter == 'ok', onSelected: (_) => setState(() => _filter = 'ok')),
            const SizedBox(width: 8),
            ChoiceChip(label: const Text('有失败'), selected: _filter == 'fail', onSelected: (_) => setState(() => _filter = 'fail')),
          ]),
        ),
        Expanded(child: RefreshIndicator(
          onRefresh: _refresh,
          child: list.isEmpty
              ? ListView(children: const [SizedBox(height: 120), Center(child: Text('还没有消息记录\n点右下角「发送推送」，或等外部推送进来', textAlign: TextAlign.center))])
              : ListView.builder(
                  padding: const EdgeInsets.only(bottom: 88),
                  itemCount: list.length,
                  itemBuilder: (ctx, i) {
                    final m = Map<String, dynamic>.from(list[i] as Map);
                    final rs = (m['results'] as List?) ?? const [];
                    var okn = 0;
                    for (final r in rs) {
                      if ((r as Map)['ok'] == true) okn += 1;
                    }
                    final color = rs.isEmpty ? t.muted : (okn == rs.length ? t.ok : t.fail);
                    final status = rs.isEmpty ? '未投递' : '$okn/${rs.length} 成功';
                    return ListTile(
                      onTap: () => _detail(m),
                      leading: Icon(rs.isEmpty ? Icons.inbox_outlined : (okn == rs.length ? Icons.check_circle_outline : Icons.error_outline), color: color),
                      title: Text((m['title'] ?? '(无标题)').toString(), maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text('${_fmtTime((m['ts'] ?? 0) as int)} · ${(m['content'] ?? '').toString()}',
                          maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12)),
                      trailing: Text(status, style: TextStyle(color: color, fontSize: 12)),
                    );
                  },
                ),
        )),
      ]),
    );
  }
}
