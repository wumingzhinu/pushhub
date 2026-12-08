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
    final entry = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
        child: _TargetEditorSheet(types: _types, targets: _targets, existing: existing),
      ),
    );
    if (entry == null) return;
    final list = _targets.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    list.removeWhere((x) => x['id'] == entry['id']);
    list.add(entry);
    await _save(list);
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

/// 新增/编辑目标的动态表单：
/// - 渠道类型下拉（数据来自 /admin/api/state 的 types 注册表，服务端支持什么就显示什么）
/// - 选中类型后按 fields 定义动态生成输入项（label/required/placeholder/默认值）
/// - 目标 ID 默认「我的手机」（冲突自动加后缀），可改
/// - 必填内联校验；「高级模式」可手写 JSON 兼容自定义配置/未知类型
class _TargetEditorSheet extends StatefulWidget {
  final Map<String, dynamic> types;
  final List<dynamic> targets;
  final Map<String, dynamic>? existing;
  const _TargetEditorSheet({required this.types, required this.targets, this.existing});
  @override
  State<_TargetEditorSheet> createState() => _TargetEditorSheetState();
}

class _TargetEditorSheetState extends State<_TargetEditorSheet> {
  String _type = '';
  bool _advanced = false;
  bool _typeFreeText = false;
  final TextEditingController _idCtrl = TextEditingController();
  final TextEditingController _cfgCtrl = TextEditingController();
  final TextEditingController _freeTypeCtrl = TextEditingController();
  final TextEditingController _groupCtrl = TextEditingController();
  final Map<String, TextEditingController> _fields = {};
  final Map<String, String> _errs = {};
  String? _global;
  Map<String, dynamic> _exCfg = {};

  bool get _isEdit => widget.existing != null;

  @override
  void initState() {
    super.initState();
    final ex = widget.existing;
    final exType = (ex?['type'] ?? '').toString();
    _exCfg = Map<String, dynamic>.from((ex?['config'] as Map?) ?? const {});
    _typeFreeText = widget.types.isEmpty;
    _type = widget.types.containsKey(exType)
        ? exType
        : (widget.types.keys.isNotEmpty ? widget.types.keys.first : '');
    _advanced = exType.isNotEmpty && !widget.types.containsKey(exType) && !_typeFreeText;
    final exId = (ex?['id'] ?? '').toString();
    _idCtrl.text = exId.isNotEmpty ? exId : _defaultId();
    _groupCtrl.text = (ex?['group'] ?? '').toString();
    _freeTypeCtrl.text = exType;
    if (_advanced) {
      _cfgCtrl.text = const JsonEncoder.withIndent('  ').convert(_exCfg);
    } else if (!_typeFreeText) {
      _buildFields();
    }
  }

  @override
  void dispose() {
    _idCtrl.dispose();
    _cfgCtrl.dispose();
    _groupCtrl.dispose();
    _freeTypeCtrl.dispose();
    _fields.values.forEach((c) => c.dispose());
    super.dispose();
  }

  String _defaultId() {
    final used = <String>{};
    for (final e in widget.targets) {
      used.add(Map<String, dynamic>.from(e as Map)['id']?.toString() ?? '');
    }
    var id = '我的手机';
    var i = 1;
    while (used.contains(id)) {
      i += 1;
      id = '我的手机-$i';
    }
    return id;
  }

  Map<String, dynamic>? get _typeDef {
    if (_type.isEmpty) return null;
    final raw = widget.types[_type];
    if (raw == null) return null;
    return Map<String, dynamic>.from(raw as Map);
  }

  void _buildFields() {
    _fields.clear();
    _errs.clear();
    final def = _typeDef;
    if (def == null) return;
    final fs = (def['fields'] as List?) ?? const [];
    for (final f in fs) {
      final m = Map<String, dynamic>.from(f as Map);
      final key = m['key']?.toString() ?? '';
      final defVal = m['def']?.toString() ?? '';
      final pre = _exCfg[key]?.toString() ?? defVal;
      _fields[key] = TextEditingController(text: pre);
    }
    if (mounted) setState(() {});
  }

  void _onTypeChanged(String t) {
    setState(() {
      _type = t;
      _global = null;
    });
    _buildFields();
  }

  void _toggleAdvanced(bool v) {
    setState(() {
      _advanced = v;
      _global = null;
      _errs.clear();
    });
    if (v) {
      final cfg = <String, dynamic>{};
      _exCfg.forEach((k, val) {
        cfg[k] = val;
      });
      _fields.forEach((k, c) {
        final s = c.text.trim();
        if (s.isNotEmpty) cfg[k] = s;
      });
      _cfgCtrl.text = const JsonEncoder.withIndent('  ').convert(cfg);
    } else {
      try {
        final p = jsonDecode(_cfgCtrl.text.trim().isEmpty ? '{}' : _cfgCtrl.text.trim());
        if (p is Map) _exCfg = Map<String, dynamic>.from(p);
      } catch (_) {}
      _buildFields();
    }
  }

  Map<String, dynamic>? _collect() {
    final errs = <String, String>{};
    String? global;
    final id = _idCtrl.text.trim();
    if (id.isEmpty) global = '目标 ID 不能为空';
    String type = '';
    Map<String, dynamic> cfg = {};
    if (!_typeFreeText && !_advanced) {
      type = _type;
      final def = _typeDef;
      final fs = (def?['fields'] as List?) ?? const [];
      final missing = <String>[];
      for (final f in fs) {
        final m = Map<String, dynamic>.from(f as Map);
        final key = m['key']?.toString() ?? '';
        final label = m['label']?.toString() ?? key;
        final v = (_fields[key]?.text ?? '').trim();
        if (m['required'] == true && v.isEmpty) {
          errs[key] = '必填';
          missing.add(label);
          continue;
        }
        if (key == 'headers' && v.isNotEmpty) {
          try {
            jsonDecode(v);
          } catch (_) {
            errs[key] = 'JSON 格式错误';
            missing.add(label);
            continue;
          }
        }
        if (v.isNotEmpty) cfg[key] = v;
      }
      if (missing.isNotEmpty && global == null) global = '请填写必填项：${missing.join('、')}';
    } else {
      type = _typeFreeText ? _freeTypeCtrl.text.trim() : _type;
      if (type.isEmpty && global == null) global = '请填写渠道类型';
      try {
        final raw = _cfgCtrl.text.trim().isEmpty ? '{}' : _cfgCtrl.text.trim();
        final p = jsonDecode(raw);
        if (p is! Map) {
          global = global ?? '配置必须是 JSON 对象（如 {"token":"..."}）';
        } else {
          cfg = Map<String, dynamic>.from(p);
        }
      } catch (e) {
        global = global ?? 'JSON 解析失败，请检查格式';
      }
    }
    setState(() {
      _errs..clear()..addAll(errs);
      _global = global;
    });
    if (global != null || id.isEmpty) return null;
    return {
      'id': id, 'type': type, 'config': cfg, 'enabled': true,
      if (_groupCtrl.text.trim().isNotEmpty) 'group': _groupCtrl.text.trim(),
    };
  }

  Widget _fieldTile(String key) {
    final def = _typeDef;
    final fs = (def?['fields'] as List?) ?? const [];
    Map<String, dynamic>? m;
    for (final f in fs) {
      final mm = Map<String, dynamic>.from(f as Map);
      if (mm['key']?.toString() == key) {
        m = mm;
        break;
      }
    }
    if (m == null) return const SizedBox.shrink();
    final label = m['label']?.toString() ?? key;
    final required = m['required'] == true;
    final ph = m['ph']?.toString() ?? '';
    final long = key == 'headers' || key == 'body' || key == 'url' || key == 'webhook';
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: TextField(
        controller: _fields[key],
        maxLines: long ? 3 : 1,
        keyboardType: long ? TextInputType.multiline : TextInputType.text,
        decoration: InputDecoration(
          labelText: required ? '$label *' : label,
          hintText: ph,
          errorText: _errs[key],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Container(
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.88),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 16),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isEdit ? '编辑目标' : '新增目标', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 12),
              if (_typeFreeText)
                TextField(controller: _freeTypeCtrl, decoration: const InputDecoration(labelText: '渠道类型', hintText: '如 telegram / bark / ntfy / webhook'))
              else
                DropdownButtonFormField<String>(
                  value: _type.isEmpty ? null : _type,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: '渠道类型', helperText: '选中后自动生成对应配置项'),
                  items: widget.types.keys.map((k) {
                    final label = ((widget.types[k] as Map?)?['label'] ?? k).toString();
                    return DropdownMenuItem<String>(
                      value: k,
                      child: Text('$label（$k）', overflow: TextOverflow.ellipsis),
                    );
                  }).toList(),
                  onChanged: (v) {
                    if (v != null) _onTypeChanged(v);
                  },
                ),
              const SizedBox(height: 10),
              TextField(
                controller: _groupCtrl,
                decoration: const InputDecoration(
                  labelText: '分组 / 标签（可选）',
                  hintText: '如：家人、工作；发送时可按组定向推送',
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _idCtrl,
                decoration: const InputDecoration(labelText: '目标 ID', helperText: '默认已生成「我的手机」，可修改'),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('高级模式（手写 JSON 配置）'),
                subtitle: const Text('默认按类型生成表单；开启后直接编辑 JSON'),
                value: _advanced || _typeFreeText,
                onChanged: _typeFreeText ? null : (v) => _toggleAdvanced(v),
              ),
              if (_advanced || _typeFreeText)
                TextField(
                  controller: _cfgCtrl,
                  maxLines: 8,
                  keyboardType: TextInputType.multiline,
                  decoration: const InputDecoration(labelText: '配置（JSON）', hintText: '{"token":"..."}'),
                )
              else ...[
                const SizedBox(height: 4),
                ..._fields.keys.map(_fieldTile),
              ],
              if (_global != null)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(_global!, style: TextStyle(color: t.fail)),
                ),
              const SizedBox(height: 16),
              FilledButton(
                onPressed: () {
                  final entry = _collect();
                  if (entry != null) Navigator.pop(context, entry);
                },
                child: const Text('保存'),
              ),
              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
  }
}
