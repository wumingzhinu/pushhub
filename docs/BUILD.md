# 构建指南（apk / ipa / exe / hap / deb）与沙箱验证记录

## 沙箱验证记录（2026-12-07）

- Rust 工具链：rustc/cargo 1.100.1（rustup minimal 装机）
- `cargo test --workspace`：**24 通过 / 0 失败**（relay-core 13、relay-server 8、relay-ffi 3）
- Flutter SDK：3.50.2 stable + Dart 3.14.2（官方 tarball 下载，SHA-256 校验一致）
- `flutter analyze` / `flutter test`：结果见下方「Flutter 客户端」节
- 沙箱无 Android SDK/NDK、无 Xcode/macOS、无 DevEco Studio，以下平台构建在沙箱内**未出包**，按文档可在标准环境构建。

## Android（apk）

```bash
# 前置：Android SDK + NDK r27+，JDK 17；Rust 目标 aarch64-linux-android
rustup target add aarch64-linux-android
cargo install cargo-ndk
cd rust && cargo ndk -t arm64-v8a -o ../app/android/app/src/main/jniLibs build --release -p relay-ffi
cd ../app && flutter create --platforms=android .   # 首次生成平台脚手架（若缺失）
flutter build apk --release
```
产物：`build/app/outputs/flutter-apk/app-release.apk`。未验证：沙箱无 SDK。

## iOS（ipa，未签名）

- **必须在 macOS + Xcode 上构建**（Flutter 官方不支持 Linux 交叉出 iOS 产物）。
```bash
cd app && flutter create --platforms=ios .
flutter build ios --release --no-codesign   # 未签名 .app
# 打包为 Payload/<App>.app → zip 改 .ipa（侧载/TrollStore/自签工具可装）
```
FFI 库需 `rustup target add aarch64-apple-ios` 后 `cargo build --release -p relay-ffi --target aarch64-apple-ios` 并链入 Xcode 工程。

## Windows（exe）

```bash
# Windows 10+ + Visual Studio Build Tools（C++ 工作负载）+ Rust MSVC
rustup target add x86_64-pc-windows-msvc
cargo build --release -p relay-ffi --target x86_64-pc-windows-msvc   # relay_core_ffi.dll
cd app && flutter create --platforms=windows . && flutter build windows --release
```
产物：`build/windows/x64/runner/Release/`（含 exe；将 relay_core_ffi.dll 放同目录）。

## Linux（deb）

```bash
sudo apt install clang cmake ninja-build libgtk-3-dev pkg-config
cargo build --release -p relay-ffi   # librelay_core_ffi.so
cd app && flutter create --platforms=linux . && flutter build linux --release
# 打 deb：deb/ 目录骨架（DEBIAN/control + usr/lib/pushhub/ 产物）→ dpkg-deb --build
```
仓库附 `packaging/deb/` 骨架与打包脚本。

## 鸿蒙（hap）

Flutter 官方不支持 OpenHarmony/HarmonyOS 产物。**2026-12-07 实时调研结论**（来源标注为仓库文件核实 / 官方文档 / 搜索自述）：

- 适配仓库已迁至 gitcode：`https://gitcode.com/openharmony-sig/flutter_flutter`（原 gitee 仓归档）。适配基线为 **3.7 / 3.22 / 3.35.7**，官方 stable 3.50.2 无对应 ohos 分支 —— 构建 hap 必须用适配版 SDK（3.22.0-ohos 配 Dart 3.4.0，本仓库 pubspec `sdk >=3.4.0` 兼容）。
- 工具链：无需 DevEco 图形版（其只有 Windows/macOS），华为官方 **Command Line Tools 提供 Linux x64 版**，内含 hvigor/ohpm/SDK 管理；但**下载中心需登录华为开发者账号**，无法匿名自动下载。
- CI（GitHub Actions）：已内置 `ohos` job（尽力而为、默认跳过）。在仓库 Settings → Secrets and variables → Actions → **Variables** 新增 `OPENHARMONY_TOOLS_URL`（指向一个无需登录的 command-line-tools zip 直链）后，push 会自动尝试出 hap 并上传 artifact。未找到 SIG 官方公开的 Actions workflow 先例（搜索自述）。
- 签名硬门槛（官方文档确认）：HarmonyOS NEXT 真机**只接受签名 hap**——调试证书需 AGC 账号申请并绑定设备 UDID；未签名 hap 仅模拟器可用。hvigor 用默认材料产出的"signed"包真机安装报 9568322 信任源校验失败（社区实测）。

### 手工构建 hap（flutter_ohos 路线）

```bash
# 1) 华为开发者账号下载 Linux 版 Command Line Tools（commandline-tools-linux-x64），解压
export DEVECO_SDK_HOME=/path/command-line-tools/sdk
export PATH=$PATH:/path/command-line-tools/bin:/path/command-line-tools/tool/node/bin
# 2) flutter_ohos SDK（gitcode，3.22.0-ohos 分支）
git clone -b 3.22.0-ohos https://gitcode.com/openharmony-sig/flutter_flutter.git /opt/flutter_flutter
export PATH=/opt/flutter_flutter/bin:$PATH
export PUB_HOSTED_URL=https://pub.flutter-io.cn
export FLUTTER_STORAGE_BASE_URL=https://mirrors.tuna.tsinghua.edu.cn/flutter
# 3) 生成 ohos 壳工程（ArkTS shell 由适配 SDK 模板生成，勿手写）并出包
cd app
flutter doctor        # 需 Java 17 + OHOS SDK 识别成功
flutter create --platforms ohos --project-name pushhub_app .   # 生成 ohos/
flutter build hap --release
# 产物：build/default/outputs/default/*.hap（未签名，模拟器可装；真机需 AGC 调试证书）
```

**说明**：不随仓库分发手写的 ohos/ 壳工程源码——ArkTS 壳必须由 flutter_ohos 模板生成（含引擎 har 与 hvigor 配置），脱离适配工具链手写的壳无法运行 Flutter UI；上述命令即是完整的手工构建步骤，第 3 步在装有适配 SDK 的环境是自动的。CI 侧同类步骤见 `.github/workflows/build.yml` 的 `ohos` job。

## 本地服务中心（独立运行模式）

每个安装包都内嵌完整推送服务（relay-server，axum + SQLite），可脱离云中心独立运行：

- Rust：`relay-ffi` 暴露 `relay_hub_start / relay_hub_stop / relay_hub_status / relay_hub_reset`（仅监听 127.0.0.1，v1 兼容契约与 CF Worker / 自建形态一致），`cargo test --workspace` 已含启停/推送/重置测试。
- Flutter：设置页「我的 → 运行模式」切换云中心 / 本地中心；本地模式显示本机推送地址、运行 LED、端口、数据目录，支持清空日志 / 清空目标 / 重置本地数据。
- Android：前台服务保活（`packaging/android-overlay/`，CI 生成脚手架后由 `apply.sh` 注入）；Windows/Linux 为进程内线程。
- 降级：FFI 库缺失时自动退回纯 Dart 内存实现（`app/lib/core/local_hub_server.dart`，仅 ntfy / 通用 Webhook 投递、无持久化），UI 明示驱动类型。

## 应用图标

- 设计：候选 A「信标波纹」——深蓝灰底 `#0C111B` + 琥珀 LED `#F5A524` + 三道上行信号波（推送扇出意象），母版 `packaging/icons/pushhub-icon.svg` / `pushhub-icon-1024.png`。
- 落位：Android adaptive（前景/单色层 + `@color/ic_launcher_background`，安全区内缩 61%）+ 各密度 mipmap；Windows `pushhub.ico`（16–256）；Linux hicolor 7 尺寸 + `.desktop`；iOS AppIcon 全尺寸占位。
- CI：各平台 job 在 `flutter create` 之后执行 overlay（Android 走 `packaging/android-overlay/apply.sh`，其余直接拷贝）。

## 首启模式选择（2026-12-07 v2.1.0）

- 首次启动出现模式选择页：云端服务（填服务地址 + ADMIN_TOKEN）或本地服务（直接启动本地中心）。
- 选择结果持久化（SharedPreferences `pushhub.onboarded` / `pushhub.mode`），重启不再询问；设置页「我的 → 运行模式」保留随时切换入口。

## Flutter 客户端（app/）

- 本仓库交付 `app/` 源码（lib/ + pubspec.yaml + 设计 token）。平台脚手架（android/、ios/、windows/、linux/）体积大且由 `flutter create` 生成，**首次构建时执行 `flutter create --platforms=android,windows,linux .` 即可再生**，不随仓库分发。
- 沙箱验证：`flutter pub get` + `flutter analyze`（结果见最终报告）。

## 应用日志（AppLog，2026-12-08 v2.2.0）

- App 全量本地日志：连接尝试与结果（含 DNS 解析失败/TLS/超时，带 errno）、推送收发与渠道投递、本地中心启停与 FFI 降级、模式切换与账号切换。
- 存储：应用支持目录 `pushhub-logs.jsonl`（JSONL 追加写）；滚动上限 1000 条 / 7 天（超 1500 条自动压缩重写）。
- 查看：「我的 → 应用日志」：分类筛选（连接/推送/本地中心/模式/应用）、仅警告/错误过滤、复制全文、导出到文档目录、清空。云端模式顶部提示网页控制台推送日志入口（{服务地址}/app「推送记录」）。
- 连接页保存账号后会后台自检 `/health` 并记录（不阻塞、不改变连接流程），专门用于定位 Failed host lookup 这类设备侧 DNS 问题。

## Android 清单修复 + DoH 兜底（2026-12-08 v2.3.0）

- **根因级修复**：release APK 主清单缺 `android.permission.INTERNET`（flutter create 模板不含，overlay 也没加）——Android 无此权限时 getaddrinfo 直接失败（errno=7 Failed host lookup，任何域名、包括浏览器可开的域名），本地中心 bind 也报 EPERM（errno=1）。apply.sh 现已补 INTERNET 权限。另修正 usesCleartextTraffic 的 sed 锚点（模板 `<application` 后是换行，此前从未生效）。
- DoH 兜底（默认开启）：系统解析失败（errno=7/8）时自动改用加密 DNS JSON 源（223.5.5.5 → 120.53.53.53 → 1.1.1.1 → 8.8.8.8，全部 IP 直连免解析）查询 A 记录，缓存 10 分钟；随后按 IP 直连，SNI 与证书校验用原域名（`SecureSocket.secure(host:)`，不豁免校验）。解析路径（系统失败/DoH 命中源/返回 IP/直连失败）全量记录应用日志。
- 连接设置开关：登录页「连接设置」卡片（SharedPreferences `pushhub.doh`，默认开）。

## 统一 release 签名（2026-12-08 v2.3.1 起，长期生效）

- Android APK 使用固定 release 签名：签名材料经 GitHub Secrets 注入，**不提交进仓库**。
- Secrets（repo → Settings → Secrets and variables → Actions）：`KEYSTORE_BASE64`（PKCS12 keystore 的 base64）、`KEY_PASSWORD_STORE`（storePassword）、`KEY_ALIAS`（pushhub）、`KEY_PASSWORD`（keyPassword，与 storePassword 相同——openssl 生成的 PKCS12 密钥口令与库口令一致）。
- 流程：Android job 在 overlay 后解码 `KEYSTORE_BASE64` → `app/android/app/release-keystore.p12`，生成 `app/android/key.properties`；apply.sh 给 flutter create 生成的 `build.gradle.kts` 注入 `pushhubReleaseSigning` 感知逻辑：key.properties 存在 → 用 signingConfig pushhubRelease；缺失 → 回退 debug 签名（并打 warning）。
- **恢复说明（keystore 丢失时无法恢复同一签名，只能换新密钥重新发布——用户需卸载重装）**：keystore 文件 `release-keystore.p12` 与口令由用户保管（本轮已交付）；如需更换：生成新 PKCS12 → base64 → 更新上述 4 个 Secrets。
- 升级安装：同一签名密钥的 APK 可直接覆盖安装旧版；**签名不一致时 Android 拒绝覆盖，需卸载重装**。2026-12-08 前构建的 APK 均为一次性 debug 签名（每次 run 指纹不同），从 v2.3.1（含签名改造后的首个 run）起为固定签名——旧版覆盖安装会报「签名不一致」，请卸载后重装。
- iOS 仍为 unsigned（best effort），未纳入签名改造。
