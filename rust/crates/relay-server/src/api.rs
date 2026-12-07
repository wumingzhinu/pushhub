//! HTTP API：与 CF Worker 形态同一契约（docs/ARCHITECTURE.md §4）。
use crate::auth;
use crate::store::{Db, UserRow};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use relay_core::channels::{registry, Message};
use relay_core::models::{LogEntry, PushTarget};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub struct App {
    pub db: Mutex<Db>,
    pub allow_register: bool,
}

type S = State<Arc<App>>;

const MAX_LOGS: i64 = 50;

fn ok(mut v: Value) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    match v.as_object_mut() {
        Some(o) => { o.insert("ok".into(), json!(true)); }
        None => { v = json!({ "ok": true }); }
    }
    Ok((StatusCode::OK, Json(v)))
}
fn err(status: StatusCode, msg: &str) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": msg })))
}

fn types_registry() -> Value {
    let mut m = serde_json::Map::new();
    for t in relay_core::channels::ALL_TYPES {
        let ad = registry(t).unwrap();
        m.insert(t.to_string(), json!({ "label": ad.label() }));
    }
    Value::Object(m)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    let h = headers.get("Authorization")?.to_str().ok()?;
    h.strip_prefix("Bearer ").map(|s| s.trim().to_string())
}

fn auth_user(state: &App, headers: &HeaderMap) -> Result<UserRow, (StatusCode, Json<Value>)> {
    let token = bearer(headers)
        .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "missing token"))?;
    let th = auth::sha256_hex(&token);
    let db = state.db.lock().unwrap();
    let sess = db.session_get(&th).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "invalid token"))?;
    if sess.expires_at < now() {
        return Err(err(StatusCode::UNAUTHORIZED, "token expired"));
    }
    db.user_by_id(&sess.user_id)
        .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "user gone"))
}

fn require_admin(u: &UserRow) -> Result<(), (StatusCode, Json<Value>)> {
    if u.role != "admin" { Err(err(StatusCode::FORBIDDEN, "admin only")) } else { Ok(()) }
}

fn require_active(u: &UserRow) -> Result<(), (StatusCode, Json<Value>)> {
    if u.status != "active" { Err(err(StatusCode::FORBIDDEN, "account disabled")) } else { Ok(()) }
}

fn push_targets_of(db: &Db, user_id: &str) -> Vec<PushTarget> {
    db.targets_list(user_id)
}

fn append_log(db: &Db, user_id: &str, t: &PushTarget, ok_: bool, detail: &str) {
    let e = LogEntry {
        id: auth::new_id("l"),
        ts: now(),
        target_id: t.id.clone(),
        target_type: t.kind.clone(),
        ok: ok_,
        detail: detail.chars().take(300).collect(),
    };
    db.log_insert(user_id, &e);
    db.logs_trim(user_id, MAX_LOGS);
}

async fn fanout(targets: Vec<PushTarget>, msg: Message) -> Vec<Value> {
    tokio::task::spawn_blocking(move || {
        targets
            .iter()
            .map(|t| {
                let o = match registry(&t.kind) {
                    Some(ad) => ad.send(&t.config, &msg),
                    None => relay_core::channels::SendOutcome { ok: false, detail: format!("未知渠道类型 {}", t.kind) },
                };
                json!({ "targetId": t.id, "type": t.kind, "ok": o.ok, "detail": o.detail })
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

// ---------- 认证 ----------

async fn register(s: S, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    if !s.allow_register {
        return Err(err(StatusCode::FORBIDDEN, "registration disabled"));
    }
    let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    if username.len() < 2 || password.len() < 6 {
        return Err(err(StatusCode::BAD_REQUEST, "username ≥2 字符，password ≥6 字符"));
    }
    let mut db = s.db.lock().unwrap();
    if db.user_by_name(&username).is_some() {
        return Err(err(StatusCode::CONFLICT, "username taken"));
    }
    let is_first = db.users_count() == 0;
    let salt = auth::new_salt();
    let u = auth::new_user_row(&username, &auth::hash_password(password, &salt), &salt,
        if is_first { "admin" } else { "user" }, &auth::new_id("u"), &auth::new_token());
    db.user_insert(&u);
    ok(json!({ "user": { "id": u.id, "username": u.username, "role": u.role } }))
}

async fn login(s: S, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("");
    let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    let db = s.db.lock().unwrap();
    let u = db.user_by_name(username).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "bad credentials"))?;
    if !auth::verify_password(password, &u.salt, &u.pass_hash) {
        return Err(err(StatusCode::UNAUTHORIZED, "bad credentials"));
    }
    if u.status != "active" {
        return Err(err(StatusCode::FORBIDDEN, "account disabled"));
    }
    let token = auth::new_token();
    db.session_insert(&auth::sha256_hex(&token), &u.id, now() + 30 * 86400);
    ok(json!({ "token": token, "user": { "id": u.id, "username": u.username, "role": u.role } }))
}

async fn logout(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    if let Some(t) = bearer(&headers) {
        s.db.lock().unwrap().session_delete(&auth::sha256_hex(&t));
    }
    ok(json!({}))
}

async fn me(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    ok(json!({ "user": { "id": u.id, "username": u.username, "role": u.role, "status": u.status } }))
}

// ---------- 账号数据面 ----------

async fn api_state(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_active(&u)?;
    let db = s.db.lock().unwrap();
    ok(json!({
        "targets": push_targets_of(&db, &u.id),
        "settings": db.settings_get(&u.id),
        "types": types_registry(),
        "logs": db.logs_list(&u.id, MAX_LOGS),
        "pushPath": format!("/push/{}", mask(&u.push_key)),
    }))
}

fn mask(k: &str) -> String {
    if k.len() <= 8 { "****".into() } else { format!("{}…{}", &k[..4], &k[k.len() - 4..]) }
}

async fn api_targets_save(s: S, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_active(&u)?;
    let list: Vec<PushTarget> = serde_json::from_value(body.get("targets").cloned().unwrap_or(Value::Null))
        .map_err(|e| err(StatusCode::BAD_REQUEST, &format!("targets 格式错误: {e}")))?;
    let problems = relay_core::config::validate_targets(&list);
    if !problems.is_empty() {
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY,
            &format!("校验失败: {}", problems.iter().map(|(id, m)| format!("{id}: {}", m.join(","))).collect::<Vec<_>>().join("; "))));
    }
    let db = s.db.lock().unwrap();
    db.targets_replace(&u.id, &list);
    ok(json!({ "targets": push_targets_of(&db, &u.id) }))
}

async fn api_settings(s: S, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_active(&u)?;
    let mut db = s.db.lock().unwrap();
    let mut st = db.settings_get(&u.id);
    if let (Some(o), Some(obj)) = (st.as_object_mut(), body.as_object()) {
        for (k, v) in obj { o.insert(k.clone(), v.clone()); }
    }
    db.settings_set(&u.id, &st);
    ok(json!({ "settings": st }))
}

async fn api_test(s: S, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_active(&u)?;
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let t = {
        let db = s.db.lock().unwrap();
        push_targets_of(&db, &u.id).into_iter().find(|t| t.id == id)
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "target not found"))?
    };
    let msg = Message { title: "PushHub 测试".into(), content: "这是一条测试消息".into(), url: None };
    let results = fanout(vec![t.clone()], msg).await;
    let r = &results[0];
    let okv = r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let detail = r.get("detail").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let db = s.db.lock().unwrap();
    append_log(&db, &u.id, &t, okv, &detail);
    ok(json!({ "ok": okv, "detail": detail }))
}

async fn api_logs(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    ok(json!({ "logs": db.logs_list(&u.id, MAX_LOGS) }))
}

async fn api_logs_clear(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    s.db.lock().unwrap().logs_clear(&u.id);
    ok(json!({}))
}

async fn api_cleartargets(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    s.db.lock().unwrap().targets_replace(&u.id, &[]);
    ok(json!({}))
}

// ---------- 推送入口 ----------

async fn push_key_entry(
    s: S,
    headers: HeaderMap,
    Path(key): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    push_impl(s.0, headers, Some(key), q, body).await
}

async fn push_root_entry(
    s: S,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    push_impl(s.0, headers, None, q, body).await
}

async fn push_impl(
    s: Arc<App>,
    headers: HeaderMap,
    path_key: Option<String>,
    q: HashMap<String, String>,
    body: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let key = path_key.or_else(|| q.get("token").cloned()).or_else(|| q.get("key").cloned())
        .or_else(|| headers.get("X-Push-Secret").and_then(|v| v.to_str().ok()).map(|s| s.to_string()))
        .unwrap_or_default();
    if key.is_empty() {
        return Err(err(StatusCode::FORBIDDEN, "forbidden: bad or missing secret"));
    }
    let group = q.get("group").cloned().unwrap_or_default();
    let u = {
        let db = s.db.lock().unwrap();
        let u2 = db.user_by_push_key(&key).ok_or_else(|| err(StatusCode::FORBIDDEN, "forbidden: bad or missing secret"))?;
        if u2.status != "active" { return Err(err(StatusCode::FORBIDDEN, "account disabled")); }
        u2
    };
    let targets: Vec<PushTarget> = {
        let db = s.db.lock().unwrap();
        if group.is_empty() {
            push_targets_of(&db, &u.id)
        } else {
            let g = db.groups_of(&u.id).into_iter()
                .find(|g| g["name"].as_str() == Some(group.as_str()))
                .ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
            let gid = g["id"].as_str().unwrap().to_string();
            let m = db.member(&gid, &u.id).ok_or_else(|| err(StatusCode::FORBIDDEN, "not a member"))?;
            if !m.can_push { return Err(err(StatusCode::FORBIDDEN, "canPush=false")); }
            db.group_targets_list(&gid).into_iter()
                .filter_map(|v| serde_json::from_value(v).ok())
                .collect()
        }
    };
    let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let title = parsed.get("title").and_then(|v| v.as_str()).map(|s| s.to_string())
        .or_else(|| q.get("title").cloned()).unwrap_or_else(|| "推送通知".into());
    let content = parsed.get("content").and_then(|v| v.as_str()).map(|s| s.to_string())
        .or_else(|| q.get("content").cloned()).unwrap_or_default();
    let url = parsed.get("url").and_then(|v| v.as_str()).map(|s| s.to_string())
        .or_else(|| q.get("url").cloned());
    let msg = Message { title, content, url };
    let results = fanout(targets, msg).await;
    {
        let db = s.db.lock().unwrap();
        for r in &results {
            if let Some(t) = push_targets_of(&db, &u.id).into_iter().find(|t| t.id == r["targetId"]) {
                append_log(&db, &u.id, &t, r["ok"].as_bool().unwrap_or(false),
                    r["detail"].as_str().unwrap_or(""));
            }
        }
    }
    ok(json!({ "results": results }))
}

// ---------- 管理员面 ----------

fn user_pub(u: &UserRow) -> Value {
    json!({ "id": u.id, "username": u.username, "role": u.role, "status": u.status,
            "createdAt": u.created_at, "pushKeyMasked": mask(&u.push_key) })
}

async fn admin_users(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_admin(&u)?;
    let db = s.db.lock().unwrap();
    ok(json!({ "users": db.users_list().iter().map(user_pub).collect::<Vec<_>>() }))
}

async fn admin_users_create(s: S, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    require_admin(&u)?;
    let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    let role = body.get("role").and_then(|v| v.as_str()).unwrap_or("user").to_string();
    if username.len() < 2 || password.len() < 6 || !matches!(role.as_str(), "admin" | "user") {
        return Err(err(StatusCode::BAD_REQUEST, "参数不合法（username≥2、password≥6、role∈admin|user）"));
    }
    let mut db = s.db.lock().unwrap();
    if db.user_by_name(&username).is_some() { return Err(err(StatusCode::CONFLICT, "username taken")); }
    let salt = auth::new_salt();
    let nu = auth::new_user_row(&username, &auth::hash_password(password, &salt), &salt, &role,
        &auth::new_id("u"), &auth::new_token());
    db.user_insert(&nu);
    ok(json!({ "user": user_pub(&nu) }))
}

async fn admin_users_patch(s: S, headers: HeaderMap, Path(id): Path<String>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let me_u = auth_user(&s, &headers)?;
    require_admin(&me_u)?;
    let mut db = s.db.lock().unwrap();
    let mut u = db.user_by_id(&id).ok_or_else(|| err(StatusCode::NOT_FOUND, "user not found"))?;
    if let Some(v) = body.get("status").and_then(|v| v.as_str()) {
        if !matches!(v, "active" | "disabled") { return Err(err(StatusCode::BAD_REQUEST, "status ∈ active|disabled")); }
        u.status = v.to_string();
    }
    if let Some(v) = body.get("role").and_then(|v| v.as_str()) {
        if u.id == me_u.id && v != "admin" { return Err(err(StatusCode::BAD_REQUEST, "不能降级自己")); }
        if !matches!(v, "admin" | "user") { return Err(err(StatusCode::BAD_REQUEST, "role ∈ admin|user")); }
        u.role = v.to_string();
    }
    if let Some(v) = body.get("password").and_then(|v| v.as_str()) {
        if v.len() < 6 { return Err(err(StatusCode::BAD_REQUEST, "password ≥6")); }
        u.salt = auth::new_salt();
        u.pass_hash = auth::hash_password(v, &u.salt);
    }
    if u.role == "admin" && u.status != "active" && db.admins_active_count() <= 1 {
        return Err(err(StatusCode::BAD_REQUEST, "至少保留一个启用中的管理员"));
    }
    db.user_update(&u);
    ok(json!({ "user": user_pub(&u) }))
}

async fn admin_users_delete(s: S, headers: HeaderMap, Path(id): Path<String>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let me_u = auth_user(&s, &headers)?;
    require_admin(&me_u)?;
    if me_u.id == id { return Err(err(StatusCode::BAD_REQUEST, "不能删除自己")); }
    let db = s.db.lock().unwrap();
    let u = db.user_by_id(&id).ok_or_else(|| err(StatusCode::NOT_FOUND, "user not found"))?;
    if u.role == "admin" && db.admins_active_count() <= 1 {
        return Err(err(StatusCode::BAD_REQUEST, "至少保留一个管理员"));
    }
    db.user_delete(&id);
    ok(json!({}))
}

// ---------- 协作空间 ----------

async fn groups_list(s: S, headers: HeaderMap) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    ok(json!({ "groups": db.groups_of(&u.id) }))
}

async fn groups_create(s: S, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if name.is_empty() { return Err(err(StatusCode::BAD_REQUEST, "name required")); }
    let db = s.db.lock().unwrap();
    if db.groups_of(&u.id).iter().any(|g| g["name"].as_str() == Some(name.as_str())) {
        return Err(err(StatusCode::CONFLICT, "group name exists"));
    }
    let g = db.group_create(&name, &u.id);
    ok(json!({ "group": g }))
}

async fn group_delete(s: S, headers: HeaderMap, Path(id): Path<String>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    let g = db.group_by_id(&id).ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
    if g.owner != u.id { return Err(err(StatusCode::FORBIDDEN, "owner only")); }
    db.group_delete(&id);
    ok(json!({}))
}

fn member_of(db: &Db, gid: &str, uid: &str) -> Result<crate::store::MemberRow, (StatusCode, Json<Value>)> {
    db.member(gid, uid).ok_or_else(|| err(StatusCode::FORBIDDEN, "not a member"))
}

async fn group_members_add(s: S, headers: HeaderMap, Path(gid): Path<String>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    let g = db.group_by_id(&gid).ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
    let m = member_of(&db, &gid, &u.id)?;
    if g.owner != u.id && !(m.role == "member" && m.can_manage) {
        return Err(err(StatusCode::FORBIDDEN, "owner or canManage member only"));
    }
    let uname = body.get("username").and_then(|v| v.as_str()).unwrap_or("");
    let target = db.user_by_name(uname).ok_or_else(|| err(StatusCode::NOT_FOUND, "user not found"))?;
    let role = body.get("role").and_then(|v| v.as_str()).unwrap_or("member");
    if !matches!(role, "member" | "viewer") { return Err(err(StatusCode::BAD_REQUEST, "role ∈ member|viewer")); }
    let can_push = body.get("canPush").and_then(|v| v.as_bool()).unwrap_or(role == "member");
    let can_manage = body.get("canManage").and_then(|v| v.as_bool()).unwrap_or(false);
    db.member_upsert(&gid, &target.id, role, can_push, can_manage);
    ok(json!({}))
}

async fn group_members_patch(s: S, headers: HeaderMap, Path((gid, uid)): Path<(String, String)>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    let g = db.group_by_id(&gid).ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
    if g.owner != u.id { return Err(err(StatusCode::FORBIDDEN, "owner only")); }
    let m = member_of(&db, &gid, &uid)?;
    let role = body.get("role").and_then(|v| v.as_str()).unwrap_or(&m.role).to_string();
    let can_push = body.get("canPush").and_then(|v| v.as_bool()).unwrap_or(m.can_push);
    let can_manage = body.get("canManage").and_then(|v| v.as_bool()).unwrap_or(m.can_manage);
    db.member_upsert(&gid, &uid, &role, can_push, can_manage);
    ok(json!({}))
}

async fn group_members_delete(s: S, headers: HeaderMap, Path((gid, uid)): Path<(String, String)>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    let g = db.group_by_id(&gid).ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
    if g.owner != u.id && u.id != uid { return Err(err(StatusCode::FORBIDDEN, "owner only（成员可自行退出）")); }
    db.member_delete(&gid, &uid);
    ok(json!({}))
}

async fn group_targets_list(s: S, headers: HeaderMap, Path(gid): Path<String>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    member_of(&db, &gid, &u.id)?;
    ok(json!({ "targets": db.group_targets_list(&gid) }))
}

async fn group_targets_add(s: S, headers: HeaderMap, Path(gid): Path<String>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let db = s.db.lock().unwrap();
    let g = db.group_by_id(&gid).ok_or_else(|| err(StatusCode::NOT_FOUND, "group not found"))?;
    let m = member_of(&db, &gid, &u.id)?;
    if g.owner != u.id && !(m.role == "member" && m.can_manage) {
        return Err(err(StatusCode::FORBIDDEN, "owner or canManage member only"));
    }
    let t: PushTarget = serde_json::from_value(body)
        .map_err(|e| err(StatusCode::BAD_REQUEST, &format!("target 格式错误: {e}")))?;
    let problems = relay_core::config::validate_targets(std::slice::from_ref(&t));
    if let Some((_, missing)) = problems.first() {
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY, &format!("缺失字段: {}", missing.join(","))));
    }
    db.group_target_insert(&gid, &t);
    ok(json!({ "targets": db.group_targets_list(&gid) }))
}

async fn group_test(s: S, headers: HeaderMap, Path(gid): Path<String>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = auth_user(&s, &headers)?;
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let t: PushTarget = {
        let db = s.db.lock().unwrap();
        let m = member_of(&db, &gid, &u.id)?;
        if !m.can_push { return Err(err(StatusCode::FORBIDDEN, "canPush=false")); }
        db.group_targets_list(&gid).into_iter()
            .find(|t| t["id"].as_str() == Some(id.as_str()))
            .and_then(|v| serde_json::from_value(v).ok())
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "target not found"))?
    };
    let msg = Message { title: "PushHub 群组测试".into(), content: "这是一条群组测试消息".into(), url: None };
    let results = fanout(vec![t.clone()], msg).await;
    ok(json!({ "ok": results[0].get("ok").and_then(|v| v.as_bool()).unwrap_or(false), "results": results }))
}

// ---------- v1 兼容面 ----------

fn compat_user<'a>(s: &'a App, headers: &'a HeaderMap, q_key: Option<&str>) -> Result<UserRow, (StatusCode, Json<Value>)> {
    let key = q_key
        .map(|s| s.to_string())
        .or_else(|| headers.get("X-Admin-Key").and_then(|v| v.to_str().ok()).map(|s| s.to_string()))
        .unwrap_or_default();
    if key.is_empty() { return Err(err(StatusCode::UNAUTHORIZED, "unauthorized")); }
    let db = s.db.lock().unwrap();
    db.user_by_compat_key(&key).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))
}

async fn compat_state(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    let db = s.db.lock().unwrap();
    ok(json!({
        "targets": push_targets_of(&db, &u.id),
        "settings": db.settings_get(&u.id),
        "types": types_registry(),
        "logs": db.logs_list(&u.id, MAX_LOGS),
        "pushPath": format!("/push/{}", mask(&u.push_key)),
    }))
}

async fn compat_targets_save(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    let list: Vec<PushTarget> = serde_json::from_value(body.get("targets").cloned().unwrap_or(Value::Null))
        .map_err(|e| err(StatusCode::BAD_REQUEST, &format!("targets 格式错误: {e}")))?;
    let db = s.db.lock().unwrap();
    db.targets_replace(&u.id, &list);
    ok(json!({ "targets": push_targets_of(&db, &u.id) }))
}

async fn compat_test(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let t = {
        let db = s.db.lock().unwrap();
        push_targets_of(&db, &u.id).into_iter().find(|t| t.id == id)
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "target not found"))?
    };
    let msg = Message { title: "推送通知".into(), content: "这是一条测试消息".into(), url: None };
    let results = fanout(vec![t.clone()], msg).await;
    let okv = results[0].get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let detail = results[0].get("detail").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let db = s.db.lock().unwrap();
    append_log(&db, &u.id, &t, okv, &detail);
    ok(json!({ "ok": okv, "detail": detail }))
}

async fn compat_logs_get(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    let db = s.db.lock().unwrap();
    ok(json!({ "logs": db.logs_list(&u.id, MAX_LOGS) }))
}

async fn compat_logs_delete(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    s.db.lock().unwrap().logs_clear(&u.id);
    ok(json!({}))
}

async fn compat_cleartargets(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    s.db.lock().unwrap().targets_replace(&u.id, &[]);
    ok(json!({}))
}

async fn compat_settings(s: S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, Json(body): Json<Value>)
    -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let u = compat_user(&s, &headers, q.get("key").map(|x| x.as_str()))?;
    let mut db = s.db.lock().unwrap();
    let mut st = db.settings_get(&u.id);
    if let (Some(o), Some(obj)) = (st.as_object_mut(), body.as_object()) {
        for (k, v) in obj { o.insert(k.clone(), v.clone()); }
    }
    db.settings_set(&u.id, &st);
    ok(json!({ "settings": st }))
}

async fn health(s: S) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let db = s.db.lock().unwrap();
    ok(json!({ "service": "pushhub", "users": db.users_count(), "version": env!("CARGO_PKG_VERSION") }))
}

async fn admin_page() -> axum::response::Html<&'static str> {
    axum::response::Html("<!doctype html><meta charset=utf-8><title>PushHub</title><body style='background:#0C111B;color:#E6EAF2;font-family:system-ui;padding:2em'><h1 style='color:#F5A524'>PushHub 自建服务端</h1><p>控制台请使用 Cloudflare Worker 形态或客户端 App。API 契约见 docs/ARCHITECTURE.md §4。</p></body>")
}

pub fn router() -> Router<Arc<App>> {
    Router::new()
        .route("/health", get(health))
        .route("/admin", get(admin_page))
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/api/state", get(api_state))
        .route("/api/targets", post(api_targets_save))
        .route("/api/settings", post(api_settings))
        .route("/api/test", post(api_test))
        .route("/api/logs", get(api_logs).delete(api_logs_clear))
        .route("/api/cleartargets", post(api_cleartargets))
        .route("/api/admin/users", get(admin_users).post(admin_users_create))
        .route("/api/admin/users/{id}", axum::routing::patch(admin_users_patch).delete(admin_users_delete))
        .route("/api/groups", get(groups_list).post(groups_create))
        .route("/api/groups/{id}", delete(group_delete))
        .route("/api/groups/{id}/members", post(group_members_add))
        .route("/api/groups/{id}/members/{uid}", axum::routing::patch(group_members_patch).delete(group_members_delete))
        .route("/api/groups/{id}/targets", get(group_targets_list).post(group_targets_add))
        .route("/api/groups/{id}/test", post(group_test))
        .route("/push/{key}", get(push_key_entry).post(push_key_entry))
        .route("/push", get(push_root_entry).post(push_root_entry))
        .route("/admin/api/state", get(compat_state))
        .route("/admin/api/targets", post(compat_targets_save))
        .route("/admin/api/settings", post(compat_settings))
        .route("/admin/api/test", post(compat_test))
        .route("/admin/api/logs", get(compat_logs_get).delete(compat_logs_delete))
        .route("/admin/api/cleartargets", post(compat_cleartargets))
}

#[allow(unused_imports)]
use serde_json::Value as _SerdeValue;
