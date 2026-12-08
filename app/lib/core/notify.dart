/// App 自身作为推送目标（对标 WxPusher：装了 App 就能在系统通知栏收到推送）。
/// 方案（2026-12-08 v2.8.0）：
/// 1. 轮询接收：MsgPoller 在应用运行期间每 30 秒拉一次消息（回前台立即补拉一次），
///    发现新消息 → flutter_local_notifications 弹系统通知（点击打开 App）。
///    云中心与本地中心统一走 ApiClient（本地中心 relay-server 暂无 messages 端点时静默跳过）。
/// 2. 权限引导：Android 13+ 首次运行申请 POST_NOTIFICATIONS；被拒后在「我的」页提供
///    去系统设置入口与省电排查说明（见 me_page _NotifyCard）。
/// 如实边界：无厂商通道/FCM，进程被系统冻结或杀掉时收不到通知——这是轮询方案的固有限制，
/// 「我的」页引导用户做电池白名单（ColorOS/MIUI/一加等）缓解。
import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api_client.dart';
import 'applog.dart';

/// 系统通知封装：初始化、权限申请、弹通知。
class NotifyCenter {
  static final FlutterLocalNotificationsPlugin _p = FlutterLocalNotificationsPlugin();
  static bool _inited = false;
  static const _channelId = 'pushhub_push';

  static Future<void> init() async {
    if (_inited) return;
    const settings = InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'));
    await _p.initialize(settings, onDidReceiveNotificationResponse: (_) {});
    _inited = true;
    AppLog.info(AppLogCat.app, '通知组件初始化完成');
  }

  /// 系统通知是否可用（Android 13+ 未授权 / 用户在系统设置关闭 → false）。
  /// areNotificationsEnabled 在 Android 平台实现上（fln 18 API）；其余平台由插件按能力处理。
  static Future<bool> get enabled async {
    await init();
    try {
      final a = _p
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      if (a != null) return await a.areNotificationsEnabled() ?? false;
    } catch (e) {
      AppLog.warn(AppLogCat.app, '通知可用性查询失败', detail: '$e');
    }
    return true;
  }

  /// 申请 POST_NOTIFICATIONS（Android 13+ 弹系统对话框，已授权则无感）；返回最新可用状态。
  /// 走原生 MethodChannel（MainActivity），不依赖 flutter_local_notifications 的权限 API（各版本差异大）。
  static const MethodChannel _sys = MethodChannel('pushhub/notify');

  static Future<bool> requestPermission() async {
    await init();
    try {
      final granted = await _sys.invokeMethod<bool>('requestNotificationPermission');
      if (granted != null) {
        AppLog.info(AppLogCat.app, 'POST_NOTIFICATIONS 原生申请结果: $granted');
        return granted;
      }
    } catch (e) {
      AppLog.warn(AppLogCat.app, '通知权限原生申请失败（非 Android 或通道未实现）', detail: '$e');
    }
    final ok = await enabled;
    AppLog.info(AppLogCat.app, '系统通知可用性: $ok');
    return ok;
  }

  static Future<void> notify(String title, String body) async {
    if (!await enabled) {
      AppLog.warn(AppLogCat.app, '系统通知不可用，跳过弹通知', detail: title);
      return;
    }
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId, 'PushHub 推送',
        channelDescription: 'PushHub 新消息通知',
        importance: Importance.high,
        priority: Priority.high,
        category: AndroidNotificationCategory.message,
      ),
    );
    await _p.show(
        DateTime.now().millisecondsSinceEpoch.remainder(100000),
        title.isEmpty ? '推送通知' : title,
        body.isEmpty ? '（无内容）' : body,
        details);
  }
}

/// 新消息轮询器：应用运行期间每 30 秒拉 messages，新条目弹系统通知。
/// 记忆键按账号隔离；首次绑定只记录不轰炸；本地中心无 messages 端点时静默跳过。
class MsgPoller {
  static Timer? _t;
  static ApiClient? _api;
  static String? _acct;
  static bool _firstLoad = true;
  static int _failStreak = 0;
  static const _period = Duration(seconds: 30);
  static const _enabledKey = 'pushhub.notify_enabled';

  /// 绑定当前 API（云中心 / 本地中心统一入口）。api=null 表示无源（停止）。
  static void retarget(ApiClient? api, String accountKey) {
    if (accountKey != _acct) {
      _t?.cancel();
      _t = null;
      _acct = accountKey;
      _firstLoad = true;
      _failStreak = 0;
    }
    _api = api;
    _kick();
  }

  static void stop() {
    _t?.cancel();
    _t = null;
    _api = null;
  }

  static void _kick() {
    _t?.cancel();
    if (_api == null) return;
    _t = Timer.periodic(_period, (_) => pollNow());
    // ignore: discarded_futures
    pollNow();
  }

  /// 立即拉一次（回前台补拉用）。
  static Future<void> pollNow() async {
    final api = _api;
    final acct = _acct;
    if (api == null || acct == null) return;
    try {
      final sp = await SharedPreferences.getInstance();
      if (sp.getBool(_enabledKey) ?? true) {
        final r = await api.messages();
        if (r.ok) {
          await _handle(sp, acct, (r.body['messages'] as List?) ?? const []);
        } else {
          throw StateError('messages ${r.status}');
        }
      }
      _failStreak = 0;
    } catch (e) {
      _failStreak += 1;
      // 失败限频记日志（本地中心无 messages 端点属预期，不刷屏）
      if (_failStreak == 1 || _failStreak % 10 == 0) {
        AppLog.warn(AppLogCat.app, '通知轮询未成功（第 $_failStreak 次，继续重试）', detail: '$e');
      }
    }
  }

  static Future<void> _handle(SharedPreferences sp, String acct, List<dynamic> list) async {
    if (list.isEmpty) return;
    final memKey = 'pushhub.seen.$acct';
    final latestId = ((list.first as Map)['id'] ?? '').toString();
    final seen = sp.getString(memKey);
    await sp.setString(memKey, latestId);
    if (_firstLoad || seen == null || seen == latestId) {
      _firstLoad = false;
      return;
    }
    // 服务端新→旧排序；收集 seen 之后的新条，单轮最多 3 条防轰炸
    final fresh = <Map<String, dynamic>>[];
    for (final raw in list) {
      final m = Map<String, dynamic>.from(raw as Map);
      if ((m['id'] ?? '').toString() == seen) break;
      fresh.add(m);
      if (fresh.length >= 3) break;
    }
    _firstLoad = false;
    for (final m in fresh.reversed) {
      final title = (m['title'] ?? '推送通知').toString();
      var body = (m['content'] ?? '').toString();
      if (body.length > 60) body = '${body.substring(0, 60)}…';
      await NotifyCenter.notify(title, body);
    }
    if (fresh.isNotEmpty) {
      AppLog.info(AppLogCat.app, '弹出新消息通知 ${fresh.length} 条');
    }
  }
}
