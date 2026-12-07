/// 协作空间：群组列表 → 成员/共享目标/推送（权限视图见 ARCHITECTURE.md §3.3）。
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';
import '../core/api_client.dart';
import '../theme/tokens.dart';

class GroupsPage extends StatefulWidget {
  final ApiClient api;
  final String base;
  const GroupsPage({super.key, required this.api, required this.base});
  @override
  State<GroupsPage> createState() => _GroupsPageState();
}

class _GroupsPageState extends State<GroupsPage> {
  List<dynamic> _groups = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() { super.initState(); _refresh(); }

  Future<void> _refresh() async {
    try {
      final r = await http.get(Uri.parse('${widget.base}/api/groups'),
        headers: {'Authorization': 'Bearer ${widget.api.key}'}).timeout(const Duration(seconds: 15));
      final body = jsonDecode(r.body);
      if (!mounted) return;
      setState(() {
        _loading = false;
        _groups = (body['groups'] as List?) ?? [];
        _error = body['error']?.toString();
      });
    } catch (e) {
      if (!mounted) return;
      setState(() { _loading = false; _error = '连接失败: $e'; });
    }
  }

  Future<void> _create() async {
    final ctrl = TextEditingController();
    await showModalBottomSheet<void>(context: context, builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom, left: 16, right: 16, top: 16),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(controller: ctrl, decoration: const InputDecoration(labelText: '群组名称')),
        const SizedBox(height: 16),
        FilledButton(onPressed: () async {
          await http.post(Uri.parse('${widget.base}/api/groups'),
            headers: {'Authorization': 'Bearer ${widget.api.key}', 'Content-Type': 'application/json'},
            body: jsonEncode({'name': ctrl.text.trim()}));
          if (ctx.mounted) Navigator.pop(ctx);
          _refresh();
        }, child: const Text('创建')),
        const SizedBox(height: 16),
      ])));
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      appBar: AppBar(title: Text('协作空间', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent),
      floatingActionButton: FloatingActionButton.extended(onPressed: _create,
        icon: const Icon(Icons.add), label: const Text('建群')),
      body: _loading ? const Center(child: CircularProgressIndicator())
        : _error != null
          ? Padding(padding: const EdgeInsets.all(16),
              child: Text('$_error\n（群组功能要求服务端启用账号体系）',
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)))
          : ListView(padding: const EdgeInsets.all(16), children: _groups.map<Widget>((g) {
              final m = g as Map;
              return Container(
                margin: const EdgeInsets.only(bottom: 10), padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12)),
                child: Row(children: [
                  Icon(Icons.groups, color: t.signal),
                  const SizedBox(width: 12),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${m['name']}', style: Theme.of(context).textTheme.titleMedium),
                    Text('我的角色：${m['myRole']}${m['canPush'] == true ? ' · 可推送' : ''}',
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
                  ])),
                ]),
              );
            }).toList()..add(const SizedBox(height: 80))),
    );
  }
}
