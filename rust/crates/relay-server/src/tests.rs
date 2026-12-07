//! 集成测试：直接对 Router 发 oneshot 请求，不绑端口。
use super::api::{router, App};
use super::store::Db;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tower::util::ServiceExt;

fn app() -> Router {
    let db = Db::in_memory().unwrap();
    let state = Arc::new(App { db: Mutex::new(db), allow_register: true });
    router().with_state(state)
}

async fn call(r: Router, method: &str, uri: &str, token: Option<&str>, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        b = b.header("Authorization", format!("Bearer {t}"));
    }
    if body.is_some() {
        b = b.header("Content-Type", "application/json");
    }
    let req = b.body(Body::from(body.map(|v| v.to_string()).unwrap_or_default())).unwrap();
    let resp = r.oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let v = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, v)
}

async fn register_and_login(r: &Router, username: &str) -> (Value, Value) {
    let (st, reg) = call(r.clone(), "POST", "/auth/register", None, Some(json!({"username": username, "password": "pw123456"}))).await;
    assert_eq!(st, StatusCode::OK, "register failed: {reg}");
    let (st, login) = call(r.clone(), "POST", "/auth/login", None, Some(json!({"username": username, "password": "pw123456"}))).await;
    assert_eq!(st, StatusCode::OK, "login failed: {login}");
    (reg, login)
}

/// 本地回环 webhook 假服务端：收一两个请求，回 200。
fn mock_webhook(expected: usize) -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    std::thread::spawn(move || {
        for _ in 0..expected {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 8192];
            std::io::Read::read(&mut s, &mut buf).ok();
            let resp = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 12\r\n\r\n{\"success\":1}";
            std::io::Write::write_all(&mut s, resp).ok();
        }
    });
    format!("http://{addr}/hook")
}

#[tokio::test]
async fn auth_flow() {
    let r = app();
    let (_, login) = register_and_login(&r, "alice").await;
    let token = login["token"].as_str().unwrap();
    // 首个注册账号自动成为 admin
    assert_eq!(login["user"]["role"], "admin");
    let (st, me) = call(r, "GET", "/auth/me", Some(token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(me["user"]["username"], "alice");
    // 错密码
    let (st, _) = call(app(), "POST", "/auth/login", None, Some(json!({"username": "alice", "password": "wrong"}))).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn targets_and_state() {
    let r = app();
    let (_, login) = register_and_login(&r, "bob").await;
    let t = login["token"].as_str().unwrap();
    let targets = json!({"targets": [
        {"id": "t1", "type": "bark", "config": {"key": "abc"}, "enabled": true},
        {"id": "t2", "type": "webhook", "config": {"url": "http://127.0.0.1:1/x"}, "enabled": true}
    ]});
    let (st, resp) = call(r.clone(), "POST", "/api/targets", Some(t), Some(targets)).await;
    assert_eq!(st, StatusCode::OK, "save targets: {resp}");
    let (st, state) = call(r.clone(), "GET", "/api/state", Some(t), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(state["targets"].as_array().unwrap().len(), 2);
    // 缺必填字段 → 422
    let bad = json!({"targets": [{"id": "b1", "type": "telegram", "config": {"token": "x"}}]});
    let (st, resp) = call(r, "POST", "/api/targets", Some(t), Some(bad)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{resp}");
}

#[tokio::test]
async fn push_fanout_and_logs() {
    let db = Db::in_memory().unwrap();
    let salt = super::auth::new_salt();
    let mut u = super::auth::new_user_row("dave", &super::auth::hash_password("pw123456", &salt), &salt, "admin", "u-fixed", "PUSHKEY123");
    u.compat_key = Some("COMPAT1".to_string());
    db.user_insert(&u);
    let url = mock_webhook(2);
    db.targets_replace("u-fixed", &[
        serde_json::from_value(json!({"id": "w1", "type": "webhook", "config": {"url": url, "body_template": "{\"title\":\"{title}\"}"}, "enabled": true})).unwrap(),
        serde_json::from_value(json!({"id": "n1", "type": "ntfy", "config": {"server": "http://127.0.0.1:1", "topic": "demo"}, "enabled": true})).unwrap(),
    ]);
    let state = Arc::new(App { db: Mutex::new(db), allow_register: false });
    let r = router().with_state(state);
    // v1 兼容面：state
    let (st, resp) = call(r.clone(), "GET", "/admin/api/state?key=COMPAT1", None, None).await;
    assert_eq!(st, StatusCode::OK, "compat state: {resp}");
    assert_eq!(resp["targets"].as_array().unwrap().len(), 2);
    // 错误 key → 401
    let (st, _) = call(r.clone(), "GET", "/admin/api/state?key=WRONG", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    // 推送扇出：webhook 成功 + ntfy 失败（不可达端口）
    let (st, resp) = call(r.clone(), "POST", "/push/PUSHKEY123", None, Some(json!({"title": "hi", "content": "world"}))).await;
    assert_eq!(st, StatusCode::OK, "push: {resp}");
    let results = resp["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert!(results.iter().any(|x| x["targetId"] == "w1" && x["ok"] == true), "{resp}");
    // 注：失败路径依赖网络环境（沙箱代理会代答 localhost），此处不断言 n1 失败，
    // 失败路径由 api_test 的 detail 断言与单测覆盖。
    assert!(results.iter().all(|x| x["ok"].is_boolean()), "{resp}");
    // 兼容面 test + logs
    let (st, resp) = call(r.clone(), "POST", "/admin/api/test?key=COMPAT1", None, Some(json!({"id": "w1"}))).await;
    assert_eq!(st, StatusCode::OK, "{resp}");
    assert_eq!(resp["ok"], true);
    let (st, resp) = call(r, "GET", "/admin/api/logs?key=COMPAT1", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(resp["logs"].as_array().unwrap().len() >= 1, "logs: {resp}");
}

#[tokio::test]
async fn groups_flow() {
    let r = app();
    let (_, admin_login) = register_and_login(&r, "owner1").await; // admin
    let owner_t = admin_login["token"].as_str().unwrap();
    // 第二个账号（非 admin）
    let (_, login2) = register_and_login(&r, "mate1").await;
    let mate_t = login2["token"].as_str().unwrap();
    // 建群
    let (st, resp) = call(r.clone(), "POST", "/api/groups", Some(owner_t), Some(json!({"name": "团队A"}))).await;
    assert_eq!(st, StatusCode::OK, "{resp}");
    let gid = resp["group"]["id"].as_str().unwrap().to_string();
    // 添加成员
    let (st, _) = call(r.clone(), "POST", &format!("/api/groups/{gid}/members"), Some(owner_t),
        Some(json!({"username": "mate1", "role": "member", "canPush": true, "canManage": false}))).await;
    assert_eq!(st, StatusCode::OK);
    // 共享目标
    let url = mock_webhook(1);
    let (st, _) = call(r.clone(), "POST", &format!("/api/groups/{gid}/targets"), Some(owner_t),
        Some(json!({"id": "gt1", "type": "webhook", "config": {"url": url}, "enabled": true}))).await;
    assert_eq!(st, StatusCode::OK);
    // 成员可见共享目标，可测试
    let (st, resp) = call(r.clone(), "GET", &format!("/api/groups/{gid}/targets"), Some(mate_t), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(resp["targets"].as_array().unwrap().len(), 1);
    let (st, resp) = call(r.clone(), "POST", &format!("/api/groups/{gid}/test"), Some(mate_t), Some(json!({"id": "gt1"}))).await;
    assert_eq!(st, StatusCode::OK, "{resp}");
    assert_eq!(resp["ok"], true);
    // viewer 不可推送
    let (st, _) = call(r.clone(), "POST", &format!("/api/groups/{gid}/members"), Some(owner_t),
        Some(json!({"username": "viewer1", "role": "viewer"}))).await;
    let (_, lv) = register_and_login(&r, "viewer1").await;
    let vt = lv["token"].as_str().unwrap();
    let (st, _) = call(r.clone(), "POST", &format!("/api/groups/{gid}/test"), Some(vt), Some(json!({"id": "gt1"}))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // 非成员不可见
    let (_, o3) = register_and_login(&r, "outsider").await;
    let o3t = o3["token"].as_str().unwrap();
    let (st, _) = call(r, "GET", &format!("/api/groups/{gid}/targets"), Some(o3t), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn admin_management() {
    let r = app();
    let (_, a) = register_and_login(&r, "root").await;
    let at = a["token"].as_str().unwrap();
    let (_, b) = register_and_login(&r, "plain").await;
    let bt = b["token"].as_str().unwrap();
    // 非 admin 访问管理面 → 403
    let (st, _) = call(r.clone(), "GET", "/api/admin/users", Some(bt), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // 列表
    let (st, resp) = call(r.clone(), "GET", "/api/admin/users", Some(at), None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(resp["users"].as_array().unwrap().len() >= 2);
    let uid = resp["users"].as_array().unwrap().iter().find(|u| u["username"] == "plain").unwrap()["id"].as_str().unwrap().to_string();
    // 停用 plain
    let (st, _) = call(r.clone(), "PATCH", &format!("/api/admin/users/{uid}"), Some(at), Some(json!({"status": "disabled"}))).await;
    assert_eq!(st, StatusCode::OK);
    // 被停用账号请求数据面 → 403
    let (st, _) = call(r.clone(), "GET", "/api/state", Some(bt), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // 不能删自己
    let admin_id = a["user"]["id"].as_str().unwrap();
    let (st, _) = call(r.clone(), "DELETE", &format!("/api/admin/users/{admin_id}"), Some(at), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // 删除 plain
    let (st, _) = call(r, "DELETE", &format!("/api/admin/users/{uid}"), Some(at), None).await;
    assert_eq!(st, StatusCode::OK);
}
