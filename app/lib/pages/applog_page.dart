/// 应用日志页：本地全量事件（连接/推送/本地中心/模式）查看、筛选、复制、导出、清空。
/// 云端模式下顶部提供网页控制台推送日志入口提示（云端投递记录在服务端，应用日志只记本机事件）。
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import '../core/applog.dart';
import '../theme/tokens.dart';

class AppLogPage extends StatefulWidget {
  /// 云端模式下的服务地址（用于提示网页控制台日志入口）；本地中心为 null。
  final String? cloudBase;
  const AppLogPage({super.key, this.cloudBase});
  @override
  State<AppLogPage> createState() => _AppLogPageState();
}

class _AppLogPageState extends State<AppLogPage> {
  String _cat = 'all';
  bool _onlyIssues = false;
  List<AppLogEntry> _entries = const [];

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  void _refresh() {
    setState(() {
      _entries = AppLog.recent().where((e) {
        if (_cat != 'all' && e.cat != _cat) return false;
        if (_onlyIssues && e.level == AppLogLevel.info) return false;
        return true;
      }).toList();
    });
  }

  Future<void> _copyAll() async {
    final text = AppLog.exportText();
    await Clipboard.setData(ClipboardData(text: text));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('日志全文已复制到剪贴板')));
  }

  Future<void> _export() async {
    try {
      final docs = await getApplicationDocumentsDirectory();
      final ts = DateTime.now().toIso8601String().replaceAll(RegExp(r'[:\-]'), '').substring(0, 15);
      final f = File('${docs.path}${Platform.pathSeparator}pushhub-log-$ts.txt');
      await f.writeAsString(AppLog.exportText());
      await Clipboard.setData(ClipboardData(text: f.path));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text('已导出：${f.path}\n（路径已复制到剪贴板）'),
        duration: const Duration(seconds: 5)));
    } catch (e) {
      await _copyAll();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('导出失败，已改为复制全文（$e）')));
    }
  }

  Future<void> _clear() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('清空应用日志？'),
        content: const Text('本地日志将全部删除，不可恢复。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('清空')),
        ],
      ),
    );
    if (ok == true) {
      await AppLog.clear();
      _refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    final cats = const <MapEntry<String, String>>[
      MapEntry('all', '全部'), MapEntry(AppLogCat.conn, '连接'), MapEntry(AppLogCat.push, '推送'),
      MapEntry(AppLogCat.hub, '本地中心'), MapEntry(AppLogCat.mode, '模式'), MapEntry(AppLogCat.app, '应用'),
    ];
    return Scaffold(
      appBar: AppBar(
        title: Text('应用日志', style: Theme.of(context).textTheme.titleMedium),
        backgroundColor: t.bg, surfaceTintColor: Colors.transparent,
        actions: [
          IconButton(onPressed: _copyAll, tooltip: '复制全文', icon: const Icon(Icons.copy_all_outlined)),
          IconButton(onPressed: _export, tooltip: '导出到文件', icon: const Icon(Icons.ios_share)),
          IconButton(onPressed: _clear, tooltip: '清空', icon: const Icon(Icons.delete_sweep_outlined)),
          IconButton(onPressed: _refresh, tooltip: '刷新', icon: const Icon(Icons.refresh)),
        ],
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: Wrap(spacing: 8, runSpacing: 4, children: [
            for (final e in cats)
              FilterChip(
                label: Text(e.value),
                selected: _cat == e.key,
                onSelected: (_) { setState(() => _cat = e.key); _refresh(); },
                visualDensity: VisualDensity.compact,
              ),
            FilterChip(
              label: const Text('仅警告/错误'),
              selected: _onlyIssues,
              onSelected: (v) { setState(() => _onlyIssues = v); _refresh(); },
              visualDensity: VisualDensity.compact,
            ),
          ]),
        ),
        if (widget.cloudBase != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
            child: Card(margin: EdgeInsets.zero, child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(children: [
                Icon(Icons.cloud_outlined, size: 18, color: t.signal),
                const SizedBox(width: 10),
                Expanded(child: Text(
                  '云端投递记录（推送记录）在网页控制台：${widget.cloudBase}/app 的「推送记录」页',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(color: t.muted))),
                IconButton(icon: const Icon(Icons.copy, size: 18), tooltip: '复制控制台地址',
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: '${widget.cloudBase}/app'));
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('控制台地址已复制')));
                    }
                  }),
              ]))),
          ),
        Expanded(child: _entries.isEmpty
          ? Center(child: Text('暂无日志', style: TextStyle(color: t.muted)))
          : ListView.builder(
              padding: const EdgeInsets.all(16),
              itemCount: _entries.length,
              itemBuilder: (context, i) {
                final e = _entries[i];
                final color = switch (e.level) {
                  AppLogLevel.info => t.ok,
                  AppLogLevel.warn => t.signal,
                  AppLogLevel.error => t.fail,
                };
                final icon = switch (e.cat) {
                  AppLogCat.conn => Icons.lan_outlined,
                  AppLogCat.push => Icons.notifications_outlined,
                  AppLogCat.hub => Icons.memory,
                  AppLogCat.mode => Icons.swap_horiz,
                  _ => Icons.info_outline,
                };
                return Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(color: t.surface, borderRadius: BorderRadius.circular(12)),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Icon(icon, size: 18, color: color),
                    const SizedBox(width: 10),
                    Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(e.msg, style: Theme.of(context).textTheme.bodyLarge),
                      const SizedBox(height: 2),
                      Text('${_fmt(e.ts)} · ${e.cat} · ${e.level.name.toUpperCase()}',
                        style: Theme.of(context).textTheme.labelSmall?.copyWith(color: t.muted)),
                      if (e.detail != null && e.detail!.isNotEmpty)
                        Padding(padding: const EdgeInsets.only(top: 4),
                          child: SelectableText(e.detail!,
                            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: t.muted))),
                    ])),
                  ]),
                );
              })),
      ]),
    );
  }

  String _fmt(DateTime t) =>
      '${t.month.toString().padLeft(2, '0')}-${t.day.toString().padLeft(2, '0')} '
      '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}:${t.second.toString().padLeft(2, '0')}';
}
