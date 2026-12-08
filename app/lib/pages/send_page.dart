/// 发送：标题+内容+目标多选 → /admin/api/send（不选目标=全部启用目标）。
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/applog.dart';
import '../theme/tokens.dart';

class SendPage extends StatefulWidget {
  final ApiClient api;
  const SendPage({super.key, required this.api});
  @override
  State<SendPage> createState() => _SendPageState();
}

class _SendPageState extends State<SendPage> {
  final _title = TextEditingController();
  final _content = TextEditingController();
  List<Map<String, dynamic>> _targets = [];
  Set<String> _sel = {};
  bool _busy = false;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    final r = await widget.api.state();
    if (!mounted || !r.ok) return;
    final list = <Map<String, dynamic>>[];
    for (final e in ((r.body['targets'] as List?) ?? const [])) {
      final m = Map<String, dynamic>.from(e as Map);
      if (m['enabled'] == false) continue;
      list.add(m);
    }
    setState(() {
      _targets = list;
      _sel = {for (final t in list) t['id'].toString()};
    });
  }

  Future<void> _send() async {
    final content = _content.text.trim();
    if (content.isEmpty) { _toast('内容不能为空'); return; }
    setState(() => _busy = true);
    final r = await widget.api.sendMessage(_title.text.trim(), content,
        _sel.length == _targets.length ? null : _sel.toList());
    if (!mounted) return;
    setState(() => _busy = false);
    if (r.ok) {
      AppLog.info(AppLogCat.push, '发送页推送成功');
      _toast('已发送');
      _title.clear();
      _content.clear();
    } else {
      _toast('发送失败：${r.error ?? r.status}');
    }
  }

  void _toast(String s) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));
  }

  @override
  void dispose() { _title.dispose(); _content.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      appBar: AppBar(
        title: Text('发送推送', style: Theme.of(context).textTheme.titleMedium),
        centerTitle: true,
        backgroundColor: t.signal, foregroundColor: Colors.white, surfaceTintColor: Colors.transparent,
      ),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        TextField(controller: _title, decoration: const InputDecoration(labelText: '标题（可留空，默认「推送通知」）')),
        const SizedBox(height: 12),
        TextField(controller: _content, maxLines: 6, decoration: const InputDecoration(labelText: '内容 *')),
        const SizedBox(height: 16),
        Text('投递目标（默认全部启用目标）', style: Theme.of(context).textTheme.labelMedium?.copyWith(color: t.muted)),
        if (_targets.isEmpty)
          Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Text('当前没有启用的推送目标；发送会记录消息但不会投递。',
            style: TextStyle(fontSize: 13, color: t.muted)))
        else
          ..._targets.map((tg) => CheckboxListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                value: _sel.contains(tg['id'].toString()),
                onChanged: (v) => setState(() {
                  final id = tg['id'].toString();
                  if (v == true) { _sel.add(id); } else { _sel.remove(id); }
                }),
                title: Text('${tg['name'] ?? tg['id']}（${tg['type']}）'),
              )),
        const SizedBox(height: 12),
        FilledButton.icon(
          onPressed: _busy ? null : _send,
          icon: const Icon(Icons.send_outlined),
          label: const Text('发送'),
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
        ),
      ]),
    );
  }
}
