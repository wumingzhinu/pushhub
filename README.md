# PushHub —— 多平台消息推送中心

基于 push-relay 渠道聚合能力的多账号协同推送服务：**一个中心（Cloudflare Workers / 自建服务器+Docker / 腾讯云 EdgeOne 三选一）+ 多端客户端（Android / iOS / Windows / Linux，Flutter UI + Rust 核心）**。老 push-relay 用户零改动升级：单密钥部署首次访问自动迁移为 admin 账号，`/push/{secret}` 与 `/admin/api/*` 契约原样保留。

## 功能

- **15+ 推送渠道**：Telegram、Bark、钉钉、企微、飞书、ntfy、Gotify、Server酱、PushPlus、PushDeer、WxPusher、Discord、QQ 机器人、SMTP 邮件、通用 webhook
- **多账号协同**：账号体系与数据隔离、管理员增删改停、协作空间群组（owner / member / viewer，共享推送目标、按组扇出）
- **多形态中心**：Cloudflare Workers（KV）/ 自建 Rust+SQLite（Docker Compose 一键）/ EdgeOne，三形态同一 API 契约，客户端混用无感
- **跨平台客户端**：Flutter UI + Rust 核心（FFI，加载失败自动降级纯 Dart 等价实现），配置兼容 push-relay targets 格式导入导出

## 架构简述

```
┌────────────── 客户端（Flutter + Rust FFI）──────────────┐
│  Android apk · iOS ipa(未签名) · Windows exe · Linux deb  │
└──────────────────────────┬───────────────────────────────┘
                           │  /auth/* /api/* /push/{key}（同一契约）
┌──────────────────────────┴───────────────────────────────┐
│ 中心服务三选一                                            │
│  A. Cloudflare Workers（server-worker/worker-v2.js + KV） │
│  B. 自建 Rust relay-server（axum + SQLite，Docker）        │
│  C. 腾讯云 EdgeOne Pages Functions（见 DEPLOY.md C 节）    │
└──────────────────────────┬───────────────────────────────┘
                           │ 扇出到 15+ 渠道
        Telegram / Bark / 钉钉 / 企微 / 飞书 / ntfy / webhook / SMTP …
```

模块划分、API 契约与权限模型详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；UI 设计系统见 [docs/DESIGN.md](docs/DESIGN.md)。

## 部署中心服务

### A. Cloudflare Workers（推荐，免费计划）

```bash
cd server-worker
wrangler kv namespace create KV          # 1. 创建 KV，把返回的 id 填进 wrangler.toml
wrangler secret put ADMIN_TOKEN          # 2. 设置管理密钥（迁移后 admin 初始密码 = ADMIN_TOKEN，尽快改密）
wrangler deploy                          # 3. 部署
```

或控制台手动：新建 Worker → 粘贴 `worker-v2.js` 全文 → 绑定 KV（变量名 `KV`）→ 设置 `ADMIN_TOKEN` 变量。首次用 ADMIN_TOKEN 访问任意端点即自动完成旧数据迁移。

### B. 自建服务器 / Docker

```bash
export PUSHHUB_ADMIN_TOKEN=$(openssl rand -hex 24)
cd rust && docker compose up -d --build
# 服务在 http://<host>:8080，SQLite 落 ./data/pushhub.db
```

二进制直跑：`cargo build --release -p relay-server && ./target/release/pushhub-server --port 8080 --db ./pushhub.db --allow-register`。

### C. 腾讯云 EdgeOne

适配要点（Functions 语法、KV 最终一致、PBKDF2 折衷）见 [docs/DEPLOY.md](docs/DEPLOY.md) C 节。

## 客户端出包（GitHub Actions）

本仓库内置 `.github/workflows/build.yml`：push 或手动 `workflow_dispatch` 即自动构建，产物两条下载路径——

1. **Actions 运行页**（每次运行）：[Actions](../../actions) → 选一次运行 → Artifacts 区下载：

   | Artifact | 内容 |
   |---|---|
   | `pushhub-android-apk` | `app-release.apk`（含 Rust FFI arm64，失败时自动纯 Dart 降级） |
   | `pushhub-windows-exe` | `pushhub-windows-x64.zip`（含 exe + relay_core_ffi.dll） |
   | `pushhub-linux-deb` | `pushhub_2.0.0_amd64.deb` |
   | `pushhub-linux-tar` | `pushhub-linux-x64.tar.gz`（免安装目录版） |
   | `pushhub-ios-unsigned` | 未签名 ipa 包（--no-codesign，尽力而为，需自签后安装） |

2. **Rolling Release**：主三项（Android/Windows/Linux）全绿后自动发布/覆盖 [Releases · build-latest](../../releases)，直接下载最新产物。

> 鸿蒙 hap：官方 Flutter 不直接支持，需 DevEco/flutter_ohos 混编，见 docs/BUILD.md「鸿蒙」节，本 Actions 不出 hap。

本地手动构建与各平台前置（Android SDK/NDK、Xcode、VS Build Tools、cargo-ndk）见 [docs/BUILD.md](docs/BUILD.md)。

## 服务端验证状态

- Rust `cargo test --workspace`：24 项全绿（渠道 payload / HMAC 加签 / 配置导入导出 / 认证流 / 群组权限 / 管理员约束）
- CF Worker v2：23 项冒烟测试全绿（迁移 / 会话 / 管理员 / 群组共享推送 / v1 兼容面）
- 客户端各平台产物由 GitHub Actions 实际构建出包

## 文档

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构、模块划分、API 契约、多账号权限模型 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | CF Workers / 自建 Docker / EdgeOne 三形态部署 |
| [docs/BUILD.md](docs/BUILD.md) | 各平台客户端本地构建与出包步骤 |
| [docs/DESIGN.md](docs/DESIGN.md) | 设计 token 与页面清单 |

## 与 push-relay 的兼容

v1 的 `/push/{secret}`、`/admin/api/{state,targets,settings,test,logs,cleartargets}`（鉴权 `key` query 或 `X-Admin-Key`）与 targets 配置格式原样保留；原单密钥部署自动迁移为 admin 账号，老脚本零改动。多账号 / 协作空间为 v2 增量（ARCHITECTURE.md §2–§4）。
