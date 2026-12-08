import 'package:flutter/material.dart';
import 'core/applog.dart';
import 'theme/tokens.dart';
import 'pages/home_shell.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  // ignore: discarded_futures
  AppLog.init().then((_) {
    AppLog.info(AppLogCat.app, '应用启动（PushHub）');
  });
  runApp(const PushHubApp());
}

class PushHubApp extends StatelessWidget {
  const PushHubApp({super.key});
  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PushHub',
      debugShowCheckedModeBanner: false,
      theme: pushhubTheme(Brightness.light),
      darkTheme: pushhubTheme(Brightness.dark),
      themeMode: ThemeMode.system, // 尊重系统主题（ui-ux-pro-max flutter 条目）
      home: const HomeShell(),
    );
  }
}
