/// 首次启动模式选择页：云端服务 or 本地服务。
/// 仅在从未选择过运行模式时出现（AccountStore.onboarded 未置位）；
/// 选择结果持久化，重启不再询问；后续可在「我的 → 运行模式」切换。
import 'package:flutter/material.dart';
import '../core/local_hub_state.dart';
import '../theme/tokens.dart';
import 'local_hub_page.dart';

class WelcomePage extends StatelessWidget {
  final ValueChanged<bool> onModeSelected; // true=本地服务
  final bool busy;
  final String? error; // 本地启动失败：持久横幅（ui-ux-pro-max 规则）
  const WelcomePage({
    super.key,
    required this.onModeSelected,
    required this.busy,
    required this.error,
  });

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Scaffold(
      backgroundColor: t.bg,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 32),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(child: Image.asset('assets/icon.png', width: 96, height: 96)),
                  const SizedBox(height: 16),
                  Center(child: Text('欢迎使用 PushHub',
                      style: Theme.of(context).textTheme.titleLarge?.copyWith(color: t.ink))),
                  const SizedBox(height: 6),
                  Center(child: Text('先选择推送服务的运行方式，之后可在「我的 → 运行模式」随时切换',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted))),
                  const SizedBox(height: 28),
                  if (error != null) ErrorBanner(message: error!, onRetry: () => onModeSelected(true)),
                  _ModeCard(
                    icon: Icons.cloud_outlined,
                    title: '云端服务',
                    desc: '连接你的云中心（CF Worker / 自建服务端）',
                    hint: '需要服务地址 + ADMIN_TOKEN',
                    color: t.signal,
                    onTap: busy ? null : () => onModeSelected(false),
                  ),
                  const SizedBox(height: 14),
                  _ModeCard(
                    icon: Icons.memory,
                    title: '本地服务',
                    desc: '在本机启动推送中心，无需云中心即可独立运行',
                    hint: '完整 axum + SQLite，仅监听本机',
                    color: t.ok,
                    onTap: busy ? null : () => onModeSelected(true),
                  ),
                  const SizedBox(height: 16),
                  if (busy)
                    const Center(child: SizedBox(
                      width: 22, height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2.5))),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ModeCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String desc;
  final String hint;
  final Color color;
  final VoidCallback? onTap;
  const _ModeCard({
    required this.icon,
    required this.title,
    required this.desc,
    required this.hint,
    required this.color,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).extension<AppTokens>()!;
    return Card(
      margin: EdgeInsets.zero,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          constraints: const BoxConstraints(minHeight: 92),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          child: Row(
            children: [
              Container(
                width: 48, height: 48,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(icon, color: color, size: 26),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(color: t.ink)),
                    const SizedBox(height: 3),
                    Text(desc, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: t.muted)),
                    const SizedBox(height: 3),
                    Text(hint, style: Theme.of(context).textTheme.labelMedium?.copyWith(color: color)),
                  ],
                ),
              ),
              Icon(Icons.chevron_right, color: t.muted),
            ],
          ),
        ),
      ),
    );
  }
}
