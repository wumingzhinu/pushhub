# PushHub 部署指南（三种形态）

## A. Cloudflare Workers（CF 免费计划）

1. **Worker v2（多账号）已实现并通过冒烟测试**：`server-worker/worker-v2.js`（含 /auth/*、/api/*、/api/admin/users、/api/groups、/push/{pushKey}?group=、v1 兼容面全量；`worker-v2.test.mjs` 23 项冒烟测试：迁移/注册/登录/管理员 CRUD/停用/群组共享推送/权限全绿）。首次部署用 ADMIN_TOKEN 访问任意 v1 兼容端点即自动迁移 admin 账号（旧 targets 配置一并迁入，admin 初始密码 = ADMIN_TOKEN）；类型别名 `webhook`↔`custom` 使 Rust 导出配置可直接导入。
2. 部署：`wrangler kv namespace create KV` → 填 wrangler.toml → `wrangler secret put ADMIN_TOKEN` → `wrangler deploy`；或控制台粘贴 worker-v2.js 全文 + 绑定 KV + 设变量。
3. `worker-v1-ui.js` 保留为单密钥最小形态（原 push-relay 兼容基座）。
2. 最简部署：CF 控制台新建 Worker → 粘贴 worker.js 全文 → 绑定 KV 命名空间（变量名 `KV`）→ 设置变量 `ADMIN_TOKEN`（管理密钥）与 `PUSH_SECRET`（推送密钥）。
3. wrangler 方式：`cd server-worker && wrangler kv namespace create KV && wrangler deploy`（wrangler.toml 内替换 namespace id）。
4. 多账号：控制台 `/admin` 用 ADMIN_TOKEN 进入后，在「账号管理」创建账号；原单密钥自动归属 admin 账号（向下兼容，详见 ARCHITECTURE.md §2）。

## B. 自建服务器（Docker / 二进制）

```bash
# Docker Compose（推荐）
export PUSHHUB_ADMIN_TOKEN=$(openssl rand -hex 24)
docker compose up -d --build
# 服务在 http://<host>:8080，数据落 ./data/pushhub.db（SQLite，volume 持久化）
```

- 二进制：`cargo build --release -p relay-server && ./target/release/pushhub-server --port 8080 --db ./pushhub.db --allow-register`
- 反代建议：Nginx/Caddy 终止 TLS 后转发 8080；compose 内附 Caddy 注释示例。
- API 契约与 CF 形态完全一致（ARCHITECTURE.md §4），客户端两种部署混用无感。

## C. 腾讯云 EdgeOne Pages（边缘函数）

以下事实经腾讯云官方文档/社区文档核实（2026-12-07，来源见文中链接）：

- EdgeOne Pages 支持 **Edge Functions**（`/edge-functions` 目录，基于文件路由，支持 `[[default]].js` catch-all），函数签名与 Cloudflare Pages Functions 一致（`onRequest(context)` 返回 `Response`），官方迁移文档表述「两个平台在语法和使用方式上基本保持一致」（https://pages.edgeone.ai/zh/document/edge-functions 、https://edgeone.ai/document/165487713806458880）。
- V8 运行时支持 Fetch API、Web Crypto（`crypto.subtle`，可用于 PBKDF2）、Headers/Request/Response（https://blog.gitcode.com/fd04b9925b79105605dcc295cf4cf29b.html）；**不提供 node:crypto 等 Node 内置模块与 npm 包**。
- **EdgeOne KV**：最终一致（60s 内全球同步）、账户 1GB、10 个命名空间、key 仅数字/字母/下划线（我们的 `user:{id}` 冒号键需改写为下划线，适配层已做）、**KV 功能为 Beta，需在控制台申请开通**（https://edgeone.cloud.tencent.com/pages/document/162936897742577664 、https://edgeone.ai/document/178154085540548608）。
- **限制（如实标注）**：单次调用 CPU 限制有两处口径（200ms：边缘函数官方口径；50ms：社区非官方口径），PBKDF2 迭代需降至 ~10k 以内并登记为已知折衷；单代码包 5MB、请求体 1MB。
- **无内置 SQL（无 D1 对应物）**；官方建议接第三方数据库（MySQL/PostgreSQL/Supabase）——自建形态需要 SQLite 级持久化时，EdgeOne 上建议直接用 KV 键设计或外接数据库。
- 部署：`npm i -g edgeone` → `edgeone login` → `edgeone pages init` → KV 需先 `edgeone pages link` → `edgeone pages deploy`；配置文件 `edgeone.json`（https://edgeone.ai/document/162228053883678720）。

适配交付：`server-worker/edgeone/`（edgeone.json + 边缘函数入口说明）。适配方式：worker.js 的 `fetch(request, env)` 主处理保持不变，入口改为 `onRequest(context)`；`env.KV` 语义对齐；键名冒号替换；日志环形写入沿用单键 JSON。**未在 EdgeOne 实际部署验证**（沙箱无腾讯云凭据），标注为「理论可行 + 待实测」。

## D. 后续计划（本期不实现）

- **Podman 兼容**：compose 文件按标准 Docker Compose 规范书写（无 daemon-socket 依赖、端口用高位非特权端口、volume 用相对路径），满足 rootless Podman `podman compose up` 的基本兼容；cgroups v2 已是现代发行版默认。后续可补 quadlet（systemd 单元生成）文档。
- **kiri**：评估结论为仅适合本机开发环境（非部署目标），不作为依赖引入。

## Web Push（浏览器订阅，2026-12-07 v2.1.0 上线）

- 控制台「浏览器订阅（Web Push）」卡片：开启通知 → 注册 `/sw.js`（由 Worker 提供）→ `pushManager.subscribe` → 订阅上报 `/api/webpush/subscribe`。订阅的浏览器成为一个推送目标：网页关闭后也能收到系统通知。
- 实现（CF 免费计划友好，全部 Web Crypto）：VAPID 密钥对（ES256/P-256）首次使用时生成并存 KV `wpush_vapid`，长期复用；载荷加密按 RFC 8291 `aes128gcm`（ECDH + HKDF + AES-GCM 单记录）；授权按 RFC 8292 VAPID（JWT `t=…,k=…`，aud=订阅 endpoint origin）。
- 推送扇出：`fanOutAccount` 在渠道投递后向该用户全部浏览器订阅投递，结果与渠道一致记入推送日志（`targetType: webpush`），日志页实时可见；订阅上限 10 个/用户，失效订阅可在控制台「取消订阅」。
- iOS：Safari 需先把站点「添加到主屏幕」才能订阅 Web Push（16.4+）；桌面 Chrome/Firefox/Edge 直接可用。
- 测试通道说明：Worker 对同 zone 域名 / 自身 workers.dev 的 fetch 不会触发 Worker 路由（递归防护，表现为 522/1042），无法用自身做回环测试；曾用临时 service binding + `pushhub-sink` 辅助 Worker 做端到端验证（解密+VAPID 验签均通过），该测试通道与辅助资源已在验证后删除，正式部署不含。

## 兼容密钥（ADMIN_TOKEN）后台管理（2026-12-08 v2.1.1）

- 控制台「账号」卡片新增「兼容密钥（ADMIN_TOKEN）」管理（仅管理员可见）：当前值默认脱敏可点击显示/复制；「重新生成」需两次确认。
- 重新生成流程：先经 CF API（PUT /accounts/{aid}/workers/scripts/{script}/secrets）同步环境变量 ADMIN_TOKEN，成功后才更新 KV（admin.compatKey + uck 索引，旧索引删除）并写兼容面日志；环境变量同步失败时整体中止不做任何更改。旧密钥立即失效（v1 兼容面鉴权先查 KV uck 索引，env 回退仅在 KV 未命中时生效）。
- 部署凭据存 KV `cfdeploy`（{token, account, script}），Worker 据此调用 CF API；该 KV 键含部署令牌，请勿公开分享控制台地址与账号。
- 线上实测（2026-12-08）：轮换后新密钥 /admin 与 /admin/api/state 200，旧密钥（header 与 query 两种方式）均 401，错误密钥 401。
