/// 连接/登录：服务地址 + 管理密钥直连（v1 形态）；账号登录后续在「我的」页扩展。
import 'package:flutter/material.dart';
import '../core/accounts.dart';
import '../core/applog.dart';
import '../core/api_client.dart';
import '../core/doh.dart';
import '../theme/tokens.dart';
import 'dart:math';

class LoginPage extends StatefulWidget {
  final void Function(Account account)? onDone;
  const LoginPage({super.key, this.onDone});
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _base = TextEditingController();
  final _key = TextEditingController();
  final _label = TextEditingController();
  String? _error;
  bool _busy = false;
  bool _doh = true;   // 连接设置：DNS 失败自动 DoH 兜底（默认开）

  @override
  void initState() {
    super.initState();
    DoH.enabled().then((v) { if (mounted) setState(() => _doh = v); });
  }

  @override
  void dispose() { _base.dispose(); _key.dispose(); _label.dispose(); super.dispose(); }

  Future<void> _connect() async {
    setState(() { _busy = true; _error = null; });
    final base = _base.text.trim().replaceAll(RegExp(r'/+$'), '');
    final key = _key.text.trim();
    if (!base.startsWith('http') || key.isEmpty) {
      AppLog.warn(AppLogCat.conn, '连接表单校验未通过（地址或密钥为空）');
      setState(() { _busy = false; _error = '请填写服务地址（https://...）与访问密钥'; });
      return;
    }
    AppLog.info(AppLogCat.conn, '发起连接：$base（${base.contains('wuyua') ? '备用域名' : '主域名'}），密钥 ${ApiClient.maskKey(key)}');
    // 后台自检 /health（只记日志，不阻塞连接流程；帮助定位 DNS 解析等底层问题）
    ApiClient.probeHealth(base);
    // 真实鉴权校验：密钥被服务器拒绝时立刻提示并留在连接页（不保存错误账号）
    final check = await ApiClient(base: base, key: key).state();
    if (check.status != 200) {
      final hint = check.status == 401
          ? '服务器拒绝密钥（HTTP 401）。请打开网页控制台 →「账号」卡片，完整复制兼容密钥（ADMIN_TOKEN）后重新粘贴'
          : '服务器响应异常（HTTP ${check.status}）';
      AppLog.warn(AppLogCat.conn, '密钥校验未通过：HTTP ${check.status}', detail: check.error);
      setState(() { _busy = false; _error = hint; });
      return;
    }
    AppLog.info(AppLogCat.conn, '密钥校验通过（HTTP 200）');
    final a = Account(
      id: 'acct-${DateTime.now().millisecondsSinceEpoch}-${Random().nextInt(9999)}',
      label: _label.text.trim().isEmpty ? base : _label.text.trim(),
      base: base, key: key,
    );
    await AccountStore().upsert(a);
    AppLog.info(AppLogCat.conn, '连接已保存：${a.label.isEmpty ? a.base : a.label}（${a.base}）');
    if (!mounted) return;
    setState(() => _busy = false);
    if (widget.onDone != null) {
      widget.onDone!(a);
    } else {
      // 首启模式选择 / 我的页跳转路径（Navigator.push<Account>）：连接成功后必须带结果返回，
      // 否则页面停在登录页且无任何反馈（v2.2.0 「点连接没反应」的根因）。
      AppLog.info(AppLogCat.conn, '连接成功，返回主界面');
      Navigator.of(context).pop(a);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Center(child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 420), child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Icon(Icons.cell_tower, color: t.signal, size: 28),
            const SizedBox(width: 10),
            Text('连接 PushHub', style: Theme.of(context).textTheme.headlineSmall),
          ]),
          const SizedBox(height: 8),
          Text('填写中心服务地址与访问密钥。支持 Cloudflare Workers、自建服务器与 EdgeOne 部署。',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
          const SizedBox(height: 24),
          TextField(controller: _base, keyboardType: TextInputType.url,
            decoration: const InputDecoration(labelText: '服务地址', hintText: 'https://push.example.com')),
          const SizedBox(height: 12),
          TextField(controller: _key, obscureText: true,
            decoration: const InputDecoration(labelText: '访问密钥 (ADMIN_TOKEN)')),
          const SizedBox(height: 12),
          TextField(controller: _label,
            decoration: const InputDecoration(labelText: '备注名（可选）')),
          const SizedBox(height: 8),
          Card(margin: EdgeInsets.zero, child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: SwitchListTile(
              value: _doh,
              onChanged: (v) async {
                await DoH.setEnabled(v);
                if (mounted) setState(() => _doh = v);
                AppLog.info(AppLogCat.conn, '连接设置更新：DoH 兜底 ${v ? '开启' : '关闭'}');
              },
              title: const Text('系统 DNS 失败时自动用 DoH 兜底'),
              subtitle: Text('系统解析失败时改用加密 DNS（阿里/腾讯/Cloudflare/Google）查询并按 IP 直连，TLS 证书仍按域名校验',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(color: t.muted)),
              visualDensity: VisualDensity.compact,
            ))),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(_error!, style: TextStyle(color: t.fail)),
          ],
          const SizedBox(height: 24),
          FilledButton(
            onPressed: _busy ? null : _connect,
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: _busy ? const SizedBox(width: 18, height: 18,
                child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('连接'),
          ),
        ]),
      )),
    );
  }
}
