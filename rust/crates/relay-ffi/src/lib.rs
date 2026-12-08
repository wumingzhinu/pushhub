//! PushHub 客户端核心 C ABI —— 供 Flutter (dart:ffi) 加载。
//! 约定：所有返回 char* 的函数返回 UTF-8 JSON 字符串，调用方必须用 relay_free_string 释放；
//! 失败不返回 null，而是 {"ok":false,"error":"..."}。
use relay_core::config;
use relay_core::models::PushTarget;
use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};
use std::sync::Mutex;

struct Client {
    base: String,
    key: String,
    agent: ureq::Agent,
}

static CLIENTS: std::sync::Mutex<Option<Vec<(i64, Mutex<Client>)>>> = std::sync::Mutex::new(None);
static NEXT_ID: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1);

fn jstr(v: Value) -> *mut c_char {
    match CString::new(v.to_string()) {
        Ok(s) => s.into_raw(),
        Err(_) => CString::new("{\"ok\":false,\"error\":\"nul in string\"}").unwrap().into_raw(),
    }
}

fn cstr<'a>(p: *const c_char) -> &'a str {
    if p.is_null() { return ""; }
    unsafe { CStr::from_ptr(p) }.to_str().unwrap_or("")
}

fn err_json(msg: &str) -> Value { json!({ "ok": false, "error": msg }) }

fn with_client<T>(h: i64, f: impl FnOnce(&Client) -> Result<T, String>) -> Result<T, String> {
    let guard = CLIENTS.lock().unwrap();
    let list = guard.as_ref().ok_or("ffi not initialized")?;
    let c = list.iter().find(|(id, _)| *id == h).map(|(_, c)| c).ok_or("bad client handle")?;
    let c = c.lock().unwrap();
    f(&c)
}

fn req_json(c: &Client, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    let url = format!("{}{}", c.base.trim_end_matches('/'), path);
    let keyq = if path.contains('?') { "&key=" } else { "?key=" };
    let url = format!("{url}{keyq}{}", urlencode(&c.key));
    let mut r = match method {
        "GET" => c.agent.get(&url),
        "POST" => c.agent.post(&url),
        "DELETE" => c.agent.delete(&url),
        _ => return Err(format!("bad method {method}")),
    };
    r = r.set("X-Admin-Key", &c.key);
    let resp = match body {
        Some(b) => r.send_json(b),
        None => r.call(),
    };
    match resp {
        Ok(o) => o.into_json().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(code, o)) => {
            let d = o.into_string().unwrap_or_default();
            Ok(serde_json::from_str(&d).unwrap_or(json!({ "error": d, "status": code })))
        }
        Err(e) => Err(e.to_string()),
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// ---------------- 生命周期 ----------------

/// 创建客户端句柄。base 如 https://hub.example.com，key 为管理密钥。
#[no_mangle]
pub extern "C" fn relay_client_new(base: *const c_char, key: *const c_char) -> i64 {
    let c = Client {
        base: cstr(base).to_string(),
        key: cstr(key).to_string(),
        agent: ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(20)).build(),
    };
    let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut guard = CLIENTS.lock().unwrap();
    guard.get_or_insert_with(Vec::new).push((id, Mutex::new(c)));
    id
}

#[no_mangle]
pub extern "C" fn relay_client_free(h: i64) {
    let mut guard = CLIENTS.lock().unwrap();
    if let Some(list) = guard.as_mut() {
        list.retain(|(id, _)| *id != h);
    }
}

/// 释放任意本库返回的字符串。
#[no_mangle]
pub extern "C" fn relay_free_string(p: *mut c_char) {
    if !p.is_null() { unsafe { drop(CString::from_raw(p)); } }
}

#[no_mangle]
pub extern "C" fn relay_version() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr() as *const c_char
}

/// ---------------- 服务端交互 ----------------

/// 拉取 /admin/api/state 全量状态。
#[no_mangle]
pub extern "C" fn relay_client_state(h: i64) -> *mut c_char {
    match with_client(h, |c| req_json(c, "GET", "/admin/api/state", None)) {
        Ok(v) => jstr(v),
        Err(e) => jstr(err_json(&e)),
    }
}

/// 整表保存 targets（JSON：{"targets":[...]}，push-relay 格式）。
#[no_mangle]
pub extern "C" fn relay_client_targets_save(h: i64, targets_json: *const c_char) -> *mut c_char {
    let v: Value = serde_json::from_str(cstr(targets_json)).unwrap_or(Value::Null);
    let body = if v.is_array() { json!({ "targets": v }) } else { v };
    match with_client(h, |c| req_json(c, "POST", "/admin/api/targets", Some(body))) {
        Ok(v) => jstr(v),
        Err(e) => jstr(err_json(&e)),
    }
}

/// 测试单个目标：{"id":"t1"}。
#[no_mangle]
pub extern "C" fn relay_client_test(h: i64, body_json: *const c_char) -> *mut c_char {
    let v: Value = serde_json::from_str(cstr(body_json)).unwrap_or(Value::Null);
    match with_client(h, |c| req_json(c, "POST", "/admin/api/test", Some(v))) {
        Ok(v) => jstr(v),
        Err(e) => jstr(err_json(&e)),
    }
}

/// 拉取日志。
#[no_mangle]
pub extern "C" fn relay_client_logs(h: i64) -> *mut c_char {
    match with_client(h, |c| req_json(c, "GET", "/admin/api/logs", None)) {
        Ok(v) => jstr(v),
        Err(e) => jstr(err_json(&e)),
    }
}

/// 发送推送：body 为 push-relay 推送参数 {"title":..,"content":..}。
#[no_mangle]
pub extern "C" fn relay_client_push(h: i64, body_json: *const c_char) -> *mut c_char {
    let v: Value = serde_json::from_str(cstr(body_json)).unwrap_or(Value::Null);
    let r = with_client(h, |c| {
        // 推送走 pushKey：用 state 拿不到明文，约定客户端另存 pushKey；此处用 key 参数直推
        let url = format!("{}/push?token={}", c.base.trim_end_matches('/'), urlencode(&c.key));
        c.agent.post(&url).send_json(v).map_err(|e| e.to_string())?
            .into_json().map_err(|e| e.to_string())
    });
    match r {
        Ok(v) => jstr(v),
        Err(e) => jstr(err_json(&e)),
    }
}

/// ---------------- 纯本地核心逻辑 ----------------

/// push-relay targets 配置导入：入参任意 targets JSON，返回 {"ok":true,"targets":[..],"warnings":[..]}。
#[no_mangle]
pub extern "C" fn relay_config_import(json_in: *const c_char) -> *mut c_char {
    match config::import_push_relay(cstr(json_in)) {
        Ok((targets, warnings)) => jstr(json!({
            "ok": true,
            "targets": targets.iter().map(|t| serde_json::to_value(t).unwrap()).collect::<Vec<_>>(),
            "warnings": warnings,
        })),
        Err(e) => jstr(err_json(&e)),
    }
}

/// 导出为 push-relay 兼容格式。
#[no_mangle]
pub extern "C" fn relay_config_export(targets_json: *const c_char) -> *mut c_char {
    let v: Value = serde_json::from_str(cstr(targets_json)).unwrap_or(Value::Null);
    let list: Vec<PushTarget> = match v {
        Value::Array(a) => a.iter().filter_map(|x| serde_json::from_value(x.clone()).ok()).collect(),
        Value::Object(_) => serde_json::from_value(v).unwrap_or_default(),
        _ => Vec::new(),
    };
    match CString::new(config::export_push_relay(&list)) {
        Ok(s) => s.into_raw(),
        Err(_) => jstr(err_json("nul in export")),
    }
}

/// 校验目标配置：返回 {"ok":bool,"problems":[[id,[missing..]]..]}。
#[no_mangle]
pub extern "C" fn relay_config_validate(targets_json: *const c_char) -> *mut c_char {
    let v: Value = serde_json::from_str(cstr(targets_json)).unwrap_or(Value::Null);
    let list: Vec<PushTarget> = match v {
        Value::Array(a) => a.iter().filter_map(|x| serde_json::from_value(x.clone()).ok()).collect(),
        Value::Object(_) => serde_json::from_value(v).unwrap_or_default(),
        _ => Vec::new(),
    };
    let problems = config::validate_targets(&list);
    jstr(json!({ "ok": problems.is_empty(), "problems": problems }))
}

/// 轮询去重：给定上次已见日志 id 数组与本轮日志数组，返回新增日志。
/// prev_ids_json: ["l1","l2"]；logs_json: state.logs 或 {"logs":[..]}。
#[no_mangle]
pub extern "C" fn relay_poll_dedup(prev_ids_json: *const c_char, logs_json: *const c_char) -> *mut c_char {
    let prev: Vec<String> = serde_json::from_str(cstr(prev_ids_json)).unwrap_or_default();
    let logs_v: Value = serde_json::from_str(cstr(logs_json)).unwrap_or(Value::Null);
    let logs = match &logs_v {
        Value::Array(_) => logs_v.as_array().unwrap().clone(),
        Value::Object(o) => o.get("logs").and_then(|l| l.as_array()).cloned().unwrap_or_default(),
        _ => Vec::new(),
    };
    let fresh: Vec<Value> = logs.iter().filter(|l| {
        l.get("id").and_then(|i| i.as_str()).map(|i| !prev.contains(&i.to_string())).unwrap_or(false)
    }).cloned().collect();
    jstr(json!({ "ok": true, "fresh": fresh, "ids": logs.iter().filter_map(|l| l.get("id").and_then(|i| i.as_str())).collect::<Vec<_>>() }))
}

use std::sync::Arc;

/// ---------------- 本地服务中心（独立运行模式） ----------------
/// 在客户端进程内启动 relay-server（axum + SQLite），默认监听 127.0.0.1（cfg.host 可改），
/// 提供与 CF Worker / 自建形态相同的 API 契约（docs/ARCHITECTURE.md §4）。
/// 进程内同一时刻最多一个本地中心；重启进程后 Dart 侧凭持久化的
/// admin_password/admin_token 重新调用 start 即可复用同一本地账号。

struct HubHandle {
    port: u16,
    address: String,
    admin_password: String,
    admin_token: String,
    db_path: String,
    shutdown: tokio::sync::watch::Sender<bool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

static HUB: std::sync::Mutex<Option<HubHandle>> = std::sync::Mutex::new(None);

fn hub_lock() -> std::sync::MutexGuard<'static, Option<HubHandle>> {
    HUB.lock().unwrap_or_else(|e| e.into_inner())
}

fn hub_shutdown_locked(slot: &mut Option<HubHandle>) -> bool {
    match slot.take() {
        Some(h) => {
            let _ = h.shutdown.send(true);
            if let Some(t) = h.thread { let _ = t.join(); }
            true
        }
        None => false,
    }
}

/// 校验/创建本地 admin 账号。返回 (created, Result<(),String>)。
fn hub_bootstrap(db: &relay_server::store::Db, password: &str, token: &str) -> Result<bool, String> {
    if let Some(u) = db.user_by_name("admin") {
        if relay_server::auth::verify_password(password, &u.salt, &u.pass_hash) {
            if u.compat_key.as_deref() != Some(token) {
                // token 由调用方提供（持久化复用），不一致视为凭据错误
                if u.compat_key.is_some() { return Err("本地管理员已存在，admin_token 不匹配".into()); }
            }
            return Ok(false);
        }
        return Err("本地管理员已存在，admin_password 不匹配（可调用 relay_hub_reset 重置本地数据）".into());
    }
    if db.user_by_compat_key(token).is_some() {
        return Err("admin_token 已被其他账号占用".into());
    }
    let salt = relay_server::auth::new_salt();
    // push_key 与 compat_key 同为 token：本地单密钥形态，管理 API 与 /push 共用
    let mut u = relay_server::auth::new_user_row(
        "admin", &relay_server::auth::hash_password(password, &salt), &salt,
        "admin", &relay_server::auth::new_id("u"), &token);
    u.compat_key = Some(token.to_string());
    db.user_insert(&u);
    Ok(true)
}

/// 启动本地服务中心。cfg JSON：
/// {"port":8787（0=自动选端口）, "host":"127.0.0.1"（可 0.0.0.0 / 局域网 IP）, "db_dir":"/path/dir", "admin_password":"...", "admin_token":"..."}
/// 返回 {"ok":true,"port","address","username","admin_password","admin_token","db","created_admin","driver"}。
#[no_mangle]
pub extern "C" fn relay_hub_start(cfg_json: *const c_char) -> *mut c_char {
    let cfg: Value = serde_json::from_str(cstr(cfg_json)).unwrap_or(Value::Null);
    let obj = cfg.as_object().cloned().unwrap_or_default();
    let want_port: u16 = obj.get("port").and_then(|v| v.as_u64()).map(|v| v as u16).unwrap_or(8787);
    let password = obj.get("admin_password").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let token = obj.get("admin_token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if password.is_empty() || token.is_empty() {
        return jstr(err_json("缺少 admin_password 或 admin_token"));
    }
    let host = {
        let raw = obj.get("host").and_then(|v| v.as_str()).unwrap_or("127.0.0.1").to_string();
        match raw.parse::<std::net::Ipv4Addr>() {
            Ok(_) => raw,
            Err(_) => return jstr(err_json(&format!("无效监听地址 {raw}（仅支持 IPv4：127.0.0.1 / 0.0.0.0 / 局域网 IP）"))),
        }
    };

    let db_dir = {
        let raw = obj.get("db_dir").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if raw.is_empty() { std::env::temp_dir().join("pushhub-local") } else { std::path::PathBuf::from(raw) }
    };
    if let Err(e) = std::fs::create_dir_all(&db_dir) {
        return jstr(err_json(&format!("无法创建本地数据目录 {}: {e}", db_dir.display())));
    }
    let db_path = db_dir.join("pushhub.db");
    let db = match relay_server::store::Db::open(&db_path) {
        Ok(d) => d,
        Err(e) => return jstr(err_json(&format!("打开本地数据库失败: {e}"))),
    };
    let created = match hub_bootstrap(&db, &password, &token) {
        Ok(c) => c,
        Err(e) => return jstr(err_json(&e)),
    };

    let mut guard = hub_lock();
    if guard.is_some() {
        hub_shutdown_locked(&mut guard); // 已有实例：先停旧的（配置可能变化）
    }

    // 按 cfg.host 绑定（默认 127.0.0.1）；端口被占则顺延（最多 +50），want_port=0 由系统分配。
    let mut port = want_port;
    let listener = loop {
        match std::net::TcpListener::bind((host.as_str(), port)) {
            Ok(l) => break l,
            Err(_) if want_port != 0 && port < want_port.saturating_add(50) => port += 1,
            Err(e) => return jstr(err_json(&format!("绑定 {host}:{port} 失败: {e}"))),
        }
    };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    let _ = listener.set_nonblocking(true);

    let app = Arc::new(relay_server::api::App { db: Mutex::new(db), allow_register: false });
    let (tx, rx) = tokio::sync::watch::channel(false);
    let thread = std::thread::Builder::new().name("pushhub-local-hub".into()).spawn(move || {
        let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
            Ok(rt) => rt,
            Err(_) => return,
        };
        rt.block_on(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else { return };
            let mut shutdown = rx;
            axum::serve(listener, relay_server::api::router().with_state(app))
                .with_graceful_shutdown(async move { let _ = shutdown.changed().await; })
                .await.ok();
        });
    });
    let thread = match thread {
        Ok(t) => t,
        Err(e) => return jstr(err_json(&format!("启动本地服务线程失败: {e}"))),
    };
    let address = format!("http://{}:{}", host, port);
    *guard = Some(HubHandle {
        port,
        address: address.clone(),
        admin_password: password.clone(),
        admin_token: token.clone(),
        db_path: db_path.to_string_lossy().to_string(),
        shutdown: tx,
        thread: Some(thread),
    });
    drop(guard);

    jstr(serde_json::json!({
        "ok": true,
        "port": port,
        "address": address,
        "username": "admin",
        "admin_password": password,
        "admin_token": token,
        "db": db_path.to_string_lossy(),
        "created_admin": created,
        "driver": "axum+sqlite (relay-server 内嵌)",
    }))
}

/// 停止本地服务中心。返回 {"ok":true,"wasRunning":bool}。
#[no_mangle]
pub extern "C" fn relay_hub_stop() -> *mut c_char {
    let mut guard = hub_lock();
    let was = hub_shutdown_locked(&mut guard);
    drop(guard);
    jstr(json!({ "ok": true, "wasRunning": was }))
}

/// 本地服务中心状态。返回 {"ok":true,"running":bool,"port","address","version"}。
#[no_mangle]
pub extern "C" fn relay_hub_status() -> *mut c_char {
    let guard = hub_lock();
    let (running, port, address) = match guard.as_ref() {
        Some(h) => (true, h.port, h.address.clone()),
        None => (false, 0, String::new()),
    };
    drop(guard);
    jstr(json!({
        "ok": true, "running": running, "port": port, "address": address,
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

/// 重置本地中心：停止服务并删除本地数据库（数据不可恢复）。
/// cfg JSON：{"db_dir":"..."}；缺省用系统临时目录 pushhub-local。
#[no_mangle]
pub extern "C" fn relay_hub_reset(cfg_json: *const c_char) -> *mut c_char {
    let cfg: Value = serde_json::from_str(cstr(cfg_json)).unwrap_or(Value::Null);
    let db_dir = {
        let raw = cfg.get("db_dir").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if raw.is_empty() { std::env::temp_dir().join("pushhub-local") } else { std::path::PathBuf::from(raw) }
    };
    let mut guard = hub_lock();
    let was = hub_shutdown_locked(&mut guard);
    drop(guard);
    let mut removed = false;
    for suffix in ["", "-wal", "-shm"] {
        let p = std::path::PathBuf::from(format!("{}{}", db_dir.join("pushhub.db").display(), suffix));
        if std::fs::remove_file(&p).is_ok() { removed = true; }
    }
    jstr(json!({ "ok": true, "wasRunning": was, "removed": removed }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    #[test]
    fn dedup_returns_fresh_only() {
        let prev = CString::new(r#"["l1"]"#).unwrap();
        let logs = CString::new(r#"[{"id":"l1","ok":true},{"id":"l2","ok":false}]"#).unwrap();
        let p = relay_poll_dedup(prev.as_ptr(), logs.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        let v: Value = serde_json::from_str(&s).unwrap();
        let fresh = v["fresh"].as_array().unwrap();
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0]["id"], "l2");
    }

    #[test]
    fn import_via_ffi() {
        let input = CString::new(r#"[{"id":"a","type":"bark","config":{"key":"k"}}]"#).unwrap();
        let p = relay_config_import(input.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["targets"][0]["type"], "bark");
    }

    #[test]
    fn client_lifecycle() {
        let base = CString::new("http://127.0.0.1:1").unwrap();
        let key = CString::new("k").unwrap();
        let h = relay_client_new(base.as_ptr(), key.as_ptr());
        assert!(h > 0);
        relay_client_free(h);
        relay_client_free(h); // 双释放安全
    }
    /// 单例 HUB 不允许并行测试互踩，串行执行
    static HUB_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn hub_start_push_stop() {
        use std::ffi::CString;
        let _serial = HUB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("pushhub-ffi-hub-{}", std::process::id()));
        let cfg = serde_json::json!({
            "port": 0,
            "db_dir": dir.to_string_lossy(),
            "admin_password": "pw-test-123",
            "admin_token": "tok-test-123",
        }).to_string();
        let cs = CString::new(cfg).unwrap();
        let p = relay_hub_start(cs.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["ok"], true, "hub start failed: {s}");
        let port = v["port"].as_u64().unwrap();
        assert!(port > 0);

        // /health 无需鉴权（轮询等服务就绪，避免启动竞态）
        let mut health: Option<Value> = None;
        for _ in 0..40 {
            if let Ok(r) = ureq::get(&format!("http://127.0.0.1:{port}/health")).timeout(std::time::Duration::from_millis(500)).call() {
                if let Ok(v) = r.into_json::<Value>() { health = Some(v); break; }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let health = health.expect("hub /health 未就绪");
        assert_eq!(health["ok"], true);
        assert_eq!(health["service"], "pushhub");

        // v1 兼容契约：state / push / logs
        let st = ureq::get(&format!("http://127.0.0.1:{port}/admin/api/state?key=tok-test-123"))
            .call().unwrap().into_json::<Value>().unwrap();
        assert_eq!(st["ok"], true);
        assert!(st["targets"].is_array());

        let push = ureq::post(&format!("http://127.0.0.1:{port}/push?token=tok-test-123"))
            .send_json(serde_json::json!({"title":"t","content":"c"})).unwrap()
            .into_json::<Value>().unwrap();
        assert_eq!(push["ok"], true, "push failed: {push}");

        // 未授权 key 应 401
        let bad = ureq::get(&format!("http://127.0.0.1:{port}/admin/api/state?key=wrong")).call();
        assert!(bad.is_err());

        // 停止后再次以同一凭据启动（持久化复用）
        let p = relay_hub_stop();
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        assert!(s.contains("\"wasRunning\":true"), "{s}");
        let p = relay_hub_start(cs.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["ok"], true, "restart failed: {s}");
        assert_eq!(v["created_admin"], false);
        let p = relay_hub_stop();
        relay_free_string(p);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hub_rejects_wrong_password() {
        use std::ffi::CString;
        let _serial = HUB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("pushhub-ffi-hub-wrong-{}", std::process::id()));
        let cfg = serde_json::json!({
            "port": 0, "db_dir": dir.to_string_lossy(),
            "admin_password": "pw-a", "admin_token": "tok-a",
        }).to_string();
        let cs = CString::new(cfg).unwrap();
        let p = relay_hub_start(cs.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        assert!(s.contains("\"ok\":true"), "{s}");
        let _ = relay_hub_stop();
        // 凭据丢失/错误时给出明确错误
        let cfg2 = serde_json::json!({
            "port": 0, "db_dir": dir.to_string_lossy(),
            "admin_password": "nope", "admin_token": "tok-a",
        }).to_string();
        let cs2 = CString::new(cfg2).unwrap();
        let p = relay_hub_start(cs2.as_ptr());
        let s = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        relay_free_string(p);
        assert!(s.contains("admin_password 不匹配"), "{s}");
        let p = relay_hub_stop();
        relay_free_string(p);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

