//! PushHub 自建服务端入口。
//! 用法: pushhub-server [--port 8080] [--db /data/pushhub.db] [--allow-register]
//! 环境变量: PUSHHUB_ADMIN_TOKEN（首次启动时创建 admin 账号并绑定 v1 兼容密钥）、PUSHHUB_ADMIN_PASSWORD
mod api;
mod auth;
mod store;

use crate::api::App;
use std::sync::{Arc, Mutex};

fn main() {
    let mut port: u16 = 8080;
    let mut db_path = std::path::PathBuf::from("pushhub.db");
    let mut allow_register = false;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--port" => port = args.next().and_then(|v| v.parse().ok()).unwrap_or(8080),
            "--db" => db_path = args.next().map(std::path::PathBuf::from).unwrap_or(db_path),
            "--allow-register" => allow_register = true,
            _ => {}
        }
    }
    if std::env::var("PUSHHUB_ALLOW_REGISTER").as_deref() == Ok("1") {
        allow_register = true;
    }

    let db = store::Db::open(&db_path).expect("open sqlite db");
    bootstrap_admin(&db);
    let app = Arc::new(App { db: Mutex::new(db), allow_register });

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    println!("PushHub 自建服务端启动: http://0.0.0.0:{port}  db={db_path:?}  allow_register={allow_register}");
    rt.block_on(async move {
        let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("bind port");
        axum::serve(listener, api::router().with_state(app)).await.unwrap();
    });
}

/// v1 兼容迁移：设置 PUSHHUB_ADMIN_TOKEN 时，若无 admin 账号则创建（compat_key=ADMIN_TOKEN）；
/// PUSHHUB_ADMIN_PASSWORD 缺省时密码为随机值（用 compat key 登录管理面改密）。
fn bootstrap_admin(db: &store::Db) {
    let Ok(token) = std::env::var("PUSHHUB_ADMIN_TOKEN") else { return };
    if token.is_empty() || db.user_by_compat_key(&token).is_some() || db.user_by_name("admin").is_some() {
        return;
    }
    let salt = auth::new_salt();
    let password = std::env::var("PUSHHUB_ADMIN_PASSWORD").unwrap_or_else(|_| auth::new_token());
    let mut u = auth::new_user_row("admin", &auth::hash_password(&password, &salt), &salt, "admin", &auth::new_id("u"), &auth::new_token());
    u.compat_key = Some(token);
    db.user_insert(&u);
    println!("已创建内置 admin 账号（v1 兼容密钥已绑定；密码可通过 PUSHHUB_ADMIN_PASSWORD 指定，或在管理面修改）");
}

#[cfg(test)]
mod tests;
