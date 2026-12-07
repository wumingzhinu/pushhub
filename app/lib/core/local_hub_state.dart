/// 本地服务中心运行态（Rust FFI 与纯 Dart 降级共用）。
class LocalHubState {
  final bool running;
  final int port;
  final String address;
  final String adminToken;
  final String adminPassword;
  final String dbDir;
  /// 'rust-ffi'：内嵌 relay-server（axum + SQLite，全渠道投递）
  /// 'dart-fallback'：纯 Dart 内存实现（无持久化，渠道子集）
  final String driver;
  const LocalHubState({
    required this.running,
    required this.port,
    required this.address,
    required this.adminToken,
    required this.adminPassword,
    required this.dbDir,
    required this.driver,
  });

  Map<String, dynamic> toJson() => {
    'running': running, 'port': port, 'address': address,
    'adminToken': adminToken, 'adminPassword': adminPassword,
    'dbDir': dbDir, 'driver': driver,
  };

  static LocalHubState fromJson(Map<String, dynamic> j) => LocalHubState(
    running: j['running'] == true,
    port: (j['port'] ?? 0) is int ? j['port'] as int : int.tryParse('${j['port']}') ?? 0,
    address: j['address']?.toString() ?? '',
    adminToken: j['adminToken']?.toString() ?? '',
    adminPassword: j['adminPassword']?.toString() ?? '',
    dbDir: j['dbDir']?.toString() ?? '',
    driver: j['driver']?.toString() ?? 'rust-ffi',
  );
}
