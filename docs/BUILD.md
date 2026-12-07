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

Flutter 官方不支持 OpenHarmony/HarmonyOS 产物。现实路径（已调研，未实测）：

1. **flutter_ohos**（OpenHarmony-SIG 社区维护的 Flutter 分支，gitee.com/openharmony-sig/flutter_flutter）：支持 Flutter → hap 构建，需 DevEco Studio + OpenHarmony SDK；成熟度落后官方稳定版若干版本，属社区适配。
2. **ArkTS 混编壳**：官方 Flutter 不参与，用 ArkTS 原生壳 + WebView 承载控制台页，或直接用 ArkTS 实现轻客户端（API 契约见 ARCHITECTURE.md §4，纯 HTTP + JSON，实现成本低）。

**建议**：hap 需求优先走路线 1 试用（-dev 版本），验证不满足再退路线 2。沙箱无 DevEco/鸿蒙 SDK，未实测任何路线，如实标注。

## Flutter 客户端（app/）

- 本仓库交付 `app/` 源码（lib/ + pubspec.yaml + 设计 token）。平台脚手架（android/、ios/、windows/、linux/）体积大且由 `flutter create` 生成，**首次构建时执行 `flutter create --platforms=android,windows,linux .` 即可再生**，不随仓库分发。
- 沙箱验证：`flutter pub get` + `flutter analyze`（结果见最终报告）。
