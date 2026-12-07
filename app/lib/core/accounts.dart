/// 多账号本地仓库：同一设备保存多个服务端账号（地址+凭据），切换即用。
import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';

class Account {
  final String id;        // 本地 id
  final String label;     // 显示名
  final String base;      // 服务地址
  final String key;       // 管理密钥（v1 兼容形态；账号 token 登录后也存这里）
  final String username;
  const Account({required this.id, required this.label, required this.base, required this.key, this.username = ''});

  Map<String, dynamic> toJson() => {'id': id, 'label': label, 'base': base, 'key': key, 'username': username};
  static Account fromJson(Map<String, dynamic> j) => Account(
    id: j['id'] as String? ?? '', label: j['label'] as String? ?? j['base'] ?? '',
    base: j['base'] as String? ?? '', key: j['key'] as String? ?? '', username: j['username'] as String? ?? '');
}

class AccountStore {
  static const _kAccounts = 'pushhub.accounts';
  static const _kCurrent = 'pushhub.accounts.current';
  static const _kSeenIds = 'pushhub.logs.seenIds';   // 轮询去重（按账号）
  static const _kMode = 'pushhub.mode';              // 运行模式
  static const _kOnboarded = 'pushhub.onboarded';    // 首启模式选择完成

  Future<List<Account>> list() async {
    final sp = await SharedPreferences.getInstance();
    final raw = sp.getString(_kAccounts);
    if (raw == null) return [];
    final arr = (jsonDecode(raw) as List).cast<Map<String, dynamic>>();
    return arr.map(Account.fromJson).toList();
  }

  Future<void> saveAll(List<Account> accounts) async {
    final sp = await SharedPreferences.getInstance();
    await sp.setString(_kAccounts, jsonEncode(accounts.map((a) => a.toJson()).toList()));
  }

  Future<void> upsert(Account a) async {
    final all = await list();
    final i = all.indexWhere((x) => x.id == a.id);
    if (i >= 0) { all[i] = a; } else { all.add(a); }
    await saveAll(all);
  }

  Future<void> remove(String id) async {
    final all = await list();
    await saveAll(all.where((x) => x.id != id).toList());
    final cur = await currentId();
    if (cur == id) await setCurrent(null);
  }

  /// 首启引导是否已完成（用户明确选过运行模式）
  Future<bool> onboarded() async => (await SharedPreferences.getInstance()).getBool(_kOnboarded) ?? false;
  Future<void> setOnboarded() async {
    (await SharedPreferences.getInstance()).setBool(_kOnboarded, true);
  }

  /// 运行模式：'cloud' 云中心 | 'local' 本地中心
  Future<String> mode() async => (await SharedPreferences.getInstance()).getString(_kMode) ?? 'cloud';
  Future<void> setMode(String m) async {
    final sp = await SharedPreferences.getInstance();
    m == 'local' ? await sp.setString(_kMode, m) : await sp.remove(_kMode);
  }

  Future<String?> currentId() async => (await SharedPreferences.getInstance()).getString(_kCurrent);
  Future<void> setCurrent(String? id) async {
    final sp = await SharedPreferences.getInstance();
    id == null ? await sp.remove(_kCurrent) : await sp.setString(_kCurrent, id);
  }

  Future<Set<String>> seenLogIds(String accountId) async {
    final sp = await SharedPreferences.getInstance();
    final raw = sp.getString('$_kSeenIds.$accountId');
    return raw == null ? {} : Set<String>.from((jsonDecode(raw) as List).cast<String>());
  }

  Future<void> setSeenLogIds(String accountId, Set<String> ids) async {
    final sp = await SharedPreferences.getInstance();
    await sp.setString('$_kSeenIds.$accountId', jsonEncode(ids.toList()));
  }
}
