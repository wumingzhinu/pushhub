// 冒烟测试：登录页渲染 + 纯 Dart 导入/去重逻辑与 Rust 语义一致。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pushhub_app/core/api_client.dart';
import 'package:pushhub_app/ffi/relay_ffi.dart';
import 'package:pushhub_app/pages/login_page.dart';
import 'package:pushhub_app/theme/tokens.dart';

void main() {
  test('dart configImport 与 Rust 语义一致（缺 id 自动编号、缺 type 跳过）', () {
    final r = RelayFfi.dartConfigImport(
        '[{"id":"","type":"bark","config":{"key":"k"}},{"id":"x","type":""}]');
    expect(r['ok'], true);
    final targets = r['targets'] as List;
    expect(targets.length, 1);
    expect(targets[0]['id'], 'imported-1');
    expect((r['warnings'] as List).length, 1);
  });

  test('pollDedup 只返回未见过的日志', () {
    final logs = [
      {'id': 'l1', 'ok': true},
      {'id': 'l2', 'ok': false},
    ];
    final fresh = RelayFfi.pollDedup({'l1'}, logs);
    expect(fresh.length, 1);
    expect(fresh[0]['id'], 'l2');
  });

  test('ApiResult 语义', () {
    final r = ApiResult(200, {'ok': true, 'targets': []});
    expect(r.ok, true);
    final e = ApiResult(401, {'error': 'unauthorized'});
    expect(e.ok, false);
    expect(e.error, 'unauthorized');
  });

  testWidgets('登录页可渲染', (tester) async {
    await tester.pumpWidget(const _Wrap());
    expect(find.text('连接 PushHub'), findsOneWidget);
    expect(find.text('服务地址'), findsOneWidget);
  });
}

class _Wrap extends StatelessWidget {
  const _Wrap();
  @override
  Widget build(BuildContext context) => MaterialApp(theme: pushhubTheme(Brightness.dark), home: LoginPage());
}
