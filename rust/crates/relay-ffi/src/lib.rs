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
}
