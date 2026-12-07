# PushHub —— 多平台消息推送中心

基于 push-relay 渠道聚合能力的多账号协同推送体系：**一中心（Cloudflare Workers / 自建 Docker / EdgeOne 三选一）+ 多端客户端（Android/iOS/Windows/Linux/鸿蒙，Flutter + Rust）**。

## 目录

```
docs/            ARCHITECTURE.md（架构+API 契约）· DESIGN.md（设计系统）· DEPLOY.md（三种部署）· BUILD.md（平台构建）
server-worker/   CF Worker 形态（worker-v1-ui.js 为 push-relay 兼容基座；多账号 v2 扩展见 DEPLOY.md A 节）
rust/            Rust 工作区：relay-core（领域模型/渠道适配器/配置导入导出）· relay-server（自建服务端 axum+SQLite）· relay-ffi（客户端核心 C ABI）
app/             Flutter 客户端源码（连接/多账号/扇出面板/目标/日志/设置）
packaging/       deb 打包骨架
```

## 快速开始

- **自建**：`cd rust && docker compose up -d --build`（详见 docs/DEPLOY.md B 节）
- **Cloudflare**：把 worker 粘进 CF（DEPLOY.md A 节）
- **客户端**：`cd app && flutter pub get && flutter create --platforms=android,windows,linux . && flutter run`（填中心地址+密钥即用）
- **测试**：`cd rust && cargo test --workspace`（24 项）

## 与 push-relay 的兼容

v1 的 `/push/{secret}`、`/admin/api/*` 契约与 targets 配置格式原样保留；原单密钥部署自动迁移为 admin 账号，老脚本零改动。多账号/协作空间为 v2 增量（ARCHITECTURE.md §2–§4）。
