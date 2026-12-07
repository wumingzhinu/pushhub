# PushHub 架构设计

> 多平台消息推送中心 · 基于 push-relay 渠道聚合能力的多账号协同演进版
> 版本 v2 草案定稿 · 2026-12-07 · 部署矩阵：Cloudflare Workers / 自建服务器(Docker) / 腾讯云 EdgeOne

## 1. 总览

PushHub 是一套「一中心 + 多端」的推送体系：

- **中心服务（Hub）**：接收推送请求 → 鉴权 → 按账号的渠道目标扇出（fanout）到 16 类渠道；提供账号体系、协作空间、日志、Web 控制台。
- **客户端（App）**：Flutter UI + Rust 核心（FFI），覆盖 Android(apk)/iOS(ipa)/Windows(exe)/Linux(deb)/鸿蒙(hap)。客户端连接中心服务：配置地址与凭据、管理渠道目标、接收推送（轮询增量日志 + 本地通知）、多账号切换、协作空间浏览与推送。

同一份 API 契约在三种部署形态上保持一致，客户端无需感知部署差异：

| 形态 | 运行时 | 存储 | 交付物 |
|---|---|---|---|
| Cloudflare Workers | JS Worker（`server-worker/worker.js`） | Workers KV | 单文件 worker.js / wrangler 部署 |
| 自建服务器 | Rust（axum，`rust/crates/relay-server`） | SQLite（单文件） | 二进制 / Docker 镜像 + docker-compose |
| 腾讯云 EdgeOne | Edge Functions（`server-worker/edgeone/`） | EdgeOne KV | edge-functions 目录 + edgeone.json |

存储层以「键值模型」为公共分母：三种形态都按 KV 语义访问（详见 §6 存储抽象）。

## 2. 与 push-relay 的关系（向下兼容）

PushHub 服务端是 push-relay（hu847266h/push-relay，MIT）的超集，v1 契约原样保留：

- 推送入口：`/push/{secret}`、`/notify/{secret}`、`/webhook/{secret}`，或 `?token=` / `?key=` / `X-Push-Secret` / `Authorization: Bearer`；secret 为 `PUSH_SECRET`。
- 管理 API：`/admin/api/{state,targets,settings,test,logs,cleartargets}`，鉴权 `?key=` 或 `X-Admin-Key`（env `ADMIN_TOKEN`）。
- 控制台：`GET /admin`；健康检查：`GET /health`；图片托管：`GET /i/{key}`。
- 目标（target）对象与 `ADAPTERS` 注册表结构（`{type, config, label, fields[], image}`）不变，**push-relay 原版 targets 配置可直接导入**。

**兼容策略（多账号引入后）**：

1. 部署时若只设置 `ADMIN_TOKEN`/`PUSH_SECRET` 而未启用账号体系，服务行为与 v1 完全一致（单密钥模式）。
2. 首次启用账号体系时执行迁移：v1 配置（targets/settings/logs）自动归属内置管理员账号 `admin`；`ADMIN_TOKEN` 成为该账号的 API 兼容密钥，`PUSH_SECRET` 成为该账号的推送密钥。旧脚本、旧控制台、旧客户端零改动继续可用。
3. 管理员可在控制台为账号创建/重置「API 兼容密钥」，使每个账号都能以 v1 形态被老工具调用（`/admin/api/*?key=<账号兼容密钥>`）。

## 3. 账号与权限模型

### 3.1 账号

- 字段：`id`、`username`（唯一）、`passwordHash`（PBKDF2-SHA256，100k 迭代 + 随机盐）、`role`（`admin` | `user`）、`status`（`active` | `disabled`）、`pushKey`（每账号独立推送密钥）、`apiCompatKey`（v1 兼容密钥，可空）、`createdAt`。
- 创建方式：控制台注册（`allowRegister` 开启时）或管理员创建。首个注册账号自动成为 `admin`。
- 隔离：targets / settings / logs / 推送密钥均按账号命名空间存储，跨账号不可见。

### 3.2 会话

- `POST /auth/login` → 返回 `token`（随机 256bit，服务端存哈希，TTL 默认 30 天，可吊销）。
- 客户端后续请求带 `Authorization: Bearer <token>`。KV 形态存 `session:{sha256(token)}` → `{userId, expiresAt}`。

### 3.3 协作空间（群组）

群组 = 共享推送目标的协作空间，成员可向组内频道推送：

| 角色 | 权限 |
|---|---|
| `owner`（属主） | 全部：增删成员、改成员权限、增删组内共享目标、推送、解散群组 |
| `member`（成员） | 查看共享目标、推送/测试（受 `canPush` 开关控制）、新增共享目标（受 `canManage` 开关控制） |
| `viewer`（只读） | 仅查看共享目标与组日志 |

- 成员字段：`{userId, role, canPush, canManage, addedAt}`。
- 群组共享目标与账号私有目标分开存储；推送时可指定 `group` 参数把消息扇出到群组目标（成员必须 `canPush=true`）。
- 邀请方式：owner/member 按用户名添加（本期）；后续计划支持邀请链接。

## 4. API 契约（v2）

所有响应 JSON：`{ok:true,...}` 或 `{error:"..."}`。CORS 全开（客户端直连）。

### 4.1 v1 兼容面（不变）

```
GET  /health
GET  /admin                      # 控制台
GET  /admin/api/state            # {targets, settings, types, logs, pushPath}
POST /admin/api/targets          # body {targets:[...]} 整表保存
POST /admin/api/settings         # body 合并进 settings
POST /admin/api/test             # body {id} 测试单个目标
GET  /admin/api/logs             # 日志数组
DELETE /admin/api/logs           # 清空日志
POST /admin/api/cleartargets     # 清空目标
GET|POST /push/{secret}|/notify/{secret}|/webhook/{secret}
```

### 4.2 认证（新增）

```
POST /auth/register   {username,password}            # allowRegister 时开放；首号自动 admin
POST /auth/login      {username,password}            # → {token,user:{id,username,role}}
POST /auth/logout                                    # 吊销当前 token
GET  /auth/me                                        # 当前账号 + 权限摘要
```

### 4.3 账号数据面（新增，Bearer 鉴权；形状与 v1 对应端点一致）

```
GET    /api/state            # 当前账号 {targets,settings,types,logs,pushPath}
POST   /api/targets          # 整表保存当前账号 targets
POST   /api/settings         # 合并 settings
POST   /api/test             # {id, group?}
GET    /api/logs             # 当前账号日志
DELETE /api/logs
POST   /api/cleartargets
```

### 4.4 推送入口（多账号）

```
GET|POST /push/{accountPushKey}   # v1 形态不变；每账号有独立 pushKey
POST /push?token={pushKey}&group={groupName}   # 扇出到群组共享目标（需 canPush）
```

推送参数沿用 push-relay：`title`、`content`（text/markdown）、`url`、`image`（URL 或 multipart 文件）、渠道覆盖参数等；多目标扇出逐目标返回结果。

### 4.5 管理员面（新增，role=admin）

```
GET   /api/admin/users              # 列表（不含密码哈希）
POST  /api/admin/users              # {username,password,role}
PATCH /api/admin/users/{id}        # {status?,role?,password?}
DELETE /api/admin/users/{id}       # 不可删除自己/最后一个 admin
GET   /api/admin/overview           # 全局概览（账号数/推送量）
```

### 4.6 协作空间（新增）

```
GET    /api/groups                              # 我创建的 + 我加入的
POST   /api/groups {name}
DELETE /api/groups/{id}                         # owner
POST   /api/groups/{id}/members {username,role,canPush,canManage}
PATCH  /api/groups/{id}/members/{userId}
DELETE /api/groups/{id}/members/{userId}
GET    /api/groups/{id}/targets                 # 共享目标（viewer 只读可见）
POST   /api/groups/{id}/targets                 # owner，或 member 且 canManage
POST   /api/groups/{id}/test {targetId}
```

## 5. 客户端架构（Flutter + Rust）

### 5.1 选型：Rust 核心 + FFI（非 HTTP 服务模式）

Rust 核心以 **静态/动态库 + C ABI FFI** 形式进入 Flutter，而不是「本地起 HTTP 服务」：

- **理由 1：单进程、零端口**。手机上起本地 HTTP 服务涉及端口占用、防火墙/后台限制，FFI 进程内调用无这些平台问题。
- **理由 2：包体与启动**。FFI 把核心编进 App，无二次进程冷启动。
- **理由 3：逻辑一致性**。服务端扇出适配器与客户端配置校验/导入导出共用同一 crate，行为不会漂移。
- **为何不用 flutter_rust_bridge 代码生成**：codegen 链路重（需要 Dart 侧生成器与构建钩子），本项目的 FFI 面很小（十几个函数），手写 C ABI + Dart `dart:ffi` 绑定更可审计、构建链更简单。客户端 HTTP 直连中心服务用 Dart `package:http`（平台原生 TLS/代理/证书体验更好）；FFI 承担「核心逻辑」：目标校验、push-relay targets 导入导出、渠道 payload 构造、轮询去重判定。
- FFI 库加载失败时，Dart 侧降级为纯 Dart 等价实现（同逻辑双实现，测试保证一致），保证任意平台可用。

### 5.2 模块划分

```
rust/crates/
  relay-core      # 领域模型(serde)、渠道适配器(ureq 同步 HTTP)、targets 导入导出、校验
  relay-server    # axum 自建服务端：同 API 契约、SQLite 存储实现、多账号/群组/管理员
  relay-ffi       # cdylib：C ABI 客户端核心(连接、状态、目标增删、测试、日志、配置导入导出)
app/lib/
  ffi/            # dart:ffi 绑定 + 加载器(缺失时降级)
  core/           # ApiClient(Dart http)、账号仓库(多账号本地存储)、轮询引擎、本地通知
  pages/          # 连接/登录/注册/仪表盘/目标/测试/日志/设置/协作空间/账号管理/账号切换
  theme/          # 设计 token(见 DESIGN.md)
```

### 5.3 推送接收方案

中心服务（三种形态）都是被动 HTTP 服务，不能长连客户端，客户端接收采用：

1. **轮询增量（主路径）**：客户端按可配置间隔（默认 30s，前台）拉 `/api/logs` 或 `/api/state`，按日志 id 去重，新日志弹本地通知（`flutter_local_notifications`）。轮询去重判定在 Rust FFI 内实现（`relay_poll_dedup`），与 Dart 实现一致。
2. **实时通道（可选增强）**：在中心服务里给本机添加 Bark/ntfy/Gotify 目标即可获得系统级推送（这三类渠道的官方 App 走各自长连通道）。文档给出推荐组合。
3. **后台轮询（Android）**：交付 WorkManager 桥接的设计说明与 TODO 桩（前台轮询本期完成；后台常驻受各平台限制，如实标注）。

### 5.4 多账号（客户端）

- 本地安全存储多账号配置（地址+token/密钥），`core/accounts.dart` 仓库管理；切换账号 = 切换 ApiClient 实例与轮询上下文。
- 登录页支持用户名密码登录 / v1 兼容密钥直连（单密钥部署形态）两种方式。

## 6. 存储抽象

Rust 服务端以 `trait Store` 抽象（`relay-core/src/store.rs`），v2 交付 `SqliteStore`：

```rust
trait Store {
    users / sessions / targets / settings / logs / groups / group_members / group_targets
    的 CRUD；账号命名空间隔离；日志环形上限(maxLogs)
}
```

- **CF Workers 形态**：KV 键设计 `user:{id}`、`userByName:{username}`、`config:{userId}`、`log:{userId}`（单键 JSON 环形数组）、`session:{tokenHash}`、`group:{id}`、`group:{id}:targets`、`groupIdx`（群组索引）、`meta`（迁移标记）。
- **自建 SQLite**：同名概念的表结构；日志表带 `(userId,id)` 索引；单文件库，docker volume 持久化。
- **EdgeOne KV**：与 CF KV 键设计相同；差异见 §7。

**一致性边界（如实说明）**：CF/EdgeOne KV 均为最终一致（CF 通常秒级，EdgeOne 官方口径 60s 全球同步）；会话/配置类读改写存在极小概率覆盖，服务端写入采用「读-改-写 + 最后写胜出」并接受该边界；强一致需求（如并发管理员改同一账号）属管理面低频操作，风险可接受。SQLite 形态无此问题。

## 7. 三种部署形态的差异

| 维度 | Cloudflare Workers | 自建 Rust/Docker | EdgeOne Pages |
|---|---|---|---|
| 运行时 | V8 isolate，JS | 原生二进制 | V8 边缘函数（JS，ES2023+，无 npm/node 内置模块） |
| 存储 | Workers KV | SQLite | EdgeOne KV（**需申请开通（Beta）**，1GB/账户、10 命名空间、最终一致 60s） |
| CPU/资源 | 免费计划 10ms CPU/次 | 自有硬件 | 边缘函数单次 CPU 50–200ms（两处官方/社区口径不一，见 docs/DEPLOY.md 核实注） |
| 密码哈希 | Web Crypto PBKDF2（迭代次数调低至 ~10k 以内规避 CPU 限制，登记为已知折衷） | pbkdf2 crate 100k 迭代 | 同 CF（Web Crypto 可用；同样调低迭代） |
| 部署 | wrangler / 控制台粘贴 | `docker compose up` | `edgeone pages deploy` / Git CI |
| 不支持项 | — | — | 无 D1 类内置 SQL；KV 仅边缘函数内可用；KV put 的 key 仅数字/字母/下划线（我们的键含 `:` 与 `@` 需改写为 `_`，适配层已处理） |

## 8. 渠道能力矩阵（服务端扇出，与 push-relay 对齐）

企微机器人 / 企微应用 / QQ 机器人(官方API) / 钉钉机器人 / 飞书机器人 / Telegram / Discord / Bark / Server酱Turbo / Server酱³ / PushPlus / PushDeer / Gotify / ntfy / WxPusher / 通用 Webhook 转发。Rust 端 `relay-core/channels/` 按 `ChannelAdapter` trait 实现主要渠道（Telegram、Bark、钉钉、企微机器人、飞书、Discord、ntfy、Gotify、Webhook、SMTP 邮件），payload 构造有单元测试覆盖；QQ 官方 API、Server酱³、WxPusher 等其余渠道复用 push-relay 原版 JS 适配器（Worker 形态全量支持，Rust 形态按矩阵覆盖并在 docs/BUILD.md 分列）。

## 9. 安全设计

- 传输：全链路 HTTPS（自建形态由反代/证书负责，compose 附 caddy 示例）。
- 凭据：密码 PBKDF2+盐；token 服务端只存 SHA-256；pushKey/apiCompatKey 仅下发一次完整值，控制台只显示尾四位。
- 越权防护：所有 `/api/*` 按会话账号过滤；群组操作校验成员关系与角色；管理员操作校验 role 且禁止自删/删最后一个 admin。
- 客户端：token 存于平台安全存储（Android Keystore / iOS Keychain / libsecret，经 `flutter_secure_storage`），不落明文共享存储。

## 10. 分阶段实现与验证（本仓库交付口径）

1. 架构/设计文档定稿（本文 + DESIGN.md）✅
2. Rust 核心 + 自建服务端 + FFI：`cargo test` 全绿 ✅（见 docs/BUILD.md 记录）
3. CF Worker 多账号版 worker.js：语法校验 + v1 契约测试通过
4. Flutter 客户端：`flutter analyze` + `flutter test` 通过
5. 平台构建：apk/exe/deb/hap/ipa 可行性与步骤见 docs/BUILD.md（沙箱内无 Android SDK/macOS，未出包的如实标注）
