/// 目标管理：列表（LED 行）+ 增删改 + 单目标测试 + 清空。
import 'dart:convert';

import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../theme/tokens.dart';

class TargetsPage extends StatefulWidget {
  final ApiClient api;
  const TargetsPage({super.key, required this.api});
  @override
  State<TargetsPage> createState() => _TargetsPageState();
}

class _TargetsPageState extends State<TargetsPage> {
  List<dynamic> _targets = [];
  Map<String, dynamic> _types = {};
  String? _error;
  bool _testing = false;

  @override
  void initState() { super.initState(); _refresh(); }

  Future<void> _refresh() async {
    final r = await widget.api.state();
    if (!mounted) return;
    setState(() {
      if (r.ok) {
        _targets = (r.body['targets'] as List?) ?? [];
        _types = ((r.body['types'] as Map?) ?? {}).cast<String, dynamic>();
        _error = null;
      } else { _error = r.error; }
    });
  }

  Future<void> _testOne(String id) async {
    setState(() => _testing = true);
    final r = await widget.api.testTarget(id);
    if (!mounted) return;
    setState(() => _testing = false);
    final t = Theme.of(context).extension<AppTokens>()!;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      duration: const Duration(seconds: 4),
      backgroundColor: (r.body['ok'] == true) ? t.ok : t.fail,
      content: Text(r.body['ok'] == true ? '测试通过' : '测试失败：${r.body['detail'] ?? r.error ?? ''}'),
    ));
    _refresh();
  }

  Future<void> _save(List<Map<String, dynamic>> list) async {
    final r = await widget.api.targets(list);
    if (!mounted) return;
    final t = Theme.of(context).extension<AppTokens>()!;
    if (!r.ok) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        duration: const Duration(seconds: 8),
        backgroundColor: t.fail,
        content: Text('保存失败：${r.error ?? r.status}\n（必填字段缺失时不会自动消失，修改后重新保存）'),
        action: SnackBarAction(label: '知道了', onPressed: () {}),
      ));
    }
    _refresh();
  }

  Future<void> _showEditor({Map<String, dynamic>? existing}) async {
    final typeCtrl = TextEditingController(text: existing?['type']?.toString() ?? '');
    final idCtrl = TextEditingController(text: existing?['id']?.toString() ?? '');
    final cfgCtrl = TextEditingController(text: const JsonEncoder.withIndent('  ').convert(existing?['config'] ?? {}));
    await showModalBottomSheet<void>(context: context, isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom, left: 16, right: 16, top: 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(existing == null ? '新增目标' : '编辑目标', style: Theme.of(ctx).textTheme.titleLarge),
          const SizedBox(height: 12),
          TextField(controller: typeCtrl, decoration: InputDecoration(
            labelText: '渠道类型', hintText: '如 telegram / bark / dingtalk / ntfy / webhook',
            helperText: '可选: ${_types.keys.take(6).join(' / ')} ...')),
          const SizedBox(height: 10),
          TextField(controller: idCtrl, decoration: const InputDecoration(labelText: '目标 ID')),
          const SizedBox(height: 10),
          TextField(controller: cfgCtrl, maxLines: 6, decoration: const InputDecoration(
            labelText: '配置（JSON）', hintText: '{"token":"..."}')),
          const SizedBox(height: 16),
          FilledButton(onPressed: () async {
            Map<String, dynamic> cfg = {};
            try { cfg = Map<String, dynamic>.from(JsonDecoder().convert(cfgCtrl.text)); } catch (_) {}
            final entry = {
              'id': idCtrl.text.trim(), 'type': typeCtrl.text.trim(),
              'config': cfg, 'enabled': true,
            };
            final list = _targets.map((e) => Map<String, dynamic>.from(e as Map)).toList();
            list.removeWhere((x) => x['id'] == entry['id']);
            list.add(entry);
            Navigator.pop(ctx);
            await _save(list);
          }, child: const Text('保存')),
          const SizedBox(height: 16),
        ]),
      ));
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      appBar: AppBar(title: Text('推送目标', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent, actions: [
        IconButton(tooltip: '清空全部', onPressed: () async {
          final sure = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
            title: const Text('清空全部目标？'), actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('清空'))]));
          if (sure == true) { await widget.api.clearTargets(); _refresh(); }
        }, icon: const Icon(Icons.delete_sweep_outlined)),
        IconButton(onPressed: _refresh, icon: const Icon(Icons.refresh)),
      ]),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _showEditor(),
        icon: const Icon(Icons.add), label: const Text('新增')),
      body: _error != null
        ? Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: TextStyle(color: t.fail)))
        : ListView(padding: const EdgeInsets.all(16), children: [
          ..._targets.map((e) {
            final m = Map<String, dynamic>.from(e as Map);
            return Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10),
              decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12)),
              child: Row(children: [
                const SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${m['id']}', style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 4),
                  StatusLed(ok: true, active: m['enabled'] == true, label: '${m['type']}'),
                ])),
                TextButton(onPressed: _testing ? null : () => _testOne('${m['id']}'), child: const Text('测试')),
                IconButton(onPressed: () => _showEditor(existing: m), icon: const Icon(Icons.edit_outlined, size: 20)),
                const SizedBox(width: 8),
              ]),
            );
          }),
          if (_targets.isEmpty)
            Padding(padding: const EdgeInsets.all(32), child: Center(child: Column(children: [
              Icon(Icons.add_circle_outline, size: 40, color: t.idle),
              const SizedBox(height: 12),
              const Text('新增第一个推送目标'),
            ]))),
        ]),
    );
  }
}
