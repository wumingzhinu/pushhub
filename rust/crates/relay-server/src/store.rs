//! SQLite 存储实现（CF 形态使用 KV 键设计，见 docs/ARCHITECTURE.md §6）。
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;

pub struct Db(pub Connection);

#[derive(Clone)]
pub struct UserRow {
    pub id: String,
    pub username: String,
    pub pass_hash: String,
    pub salt: String,
    pub role: String,
    pub status: String,
    pub push_key: String,
    pub compat_key: Option<String>,
    pub created_at: i64,
}

impl Db {
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn in_memory() -> rusqlite::Result<Db> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> rusqlite::Result<Db> {
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS users(
                id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL,
                pass_hash TEXT NOT NULL, salt TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active',
                push_key TEXT UNIQUE, compat_key TEXT UNIQUE, created_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS sessions(
                token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS targets(
                user_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY(user_id, id));
             CREATE TABLE IF NOT EXISTS settings(user_id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS logs(
                user_id TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY(user_id, id));
             CREATE INDEX IF NOT EXISTS idx_logs_user_ts ON logs(user_id, ts DESC);
             CREATE TABLE IF NOT EXISTS groups(
                id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, created_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS group_members(
                group_id TEXT NOT NULL, user_id TEXT NOT NULL,
                role TEXT NOT NULL, can_push INTEGER NOT NULL DEFAULT 0, can_manage INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(group_id, user_id));
             CREATE TABLE IF NOT EXISTS group_targets(
                group_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY(group_id, id));",
        )?;
        Ok(Db(conn))
    }
}


pub struct SessionRow { pub user_id: String, pub expires_at: i64 }
pub struct MemberRow { pub role: String, pub can_push: bool, pub can_manage: bool }
#[derive(serde::Serialize)]
pub struct GroupRow { pub id: String, pub name: String, pub owner: String, pub created_at: i64 }

impl Db {
    // ----- users -----
    fn row_user(r: &rusqlite::Row) -> rusqlite::Result<UserRow> {
        Ok(UserRow {
            id: r.get("id")?, username: r.get("username")?, pass_hash: r.get("pass_hash")?,
            salt: r.get("salt")?, role: r.get("role")?, status: r.get("status")?,
            push_key: r.get("push_key")?, compat_key: r.get("compat_key")?, created_at: r.get("created_at")?,
        })
    }
    pub fn user_insert(&self, u: &UserRow) {
        self.0.execute("INSERT INTO users(id,username,pass_hash,salt,role,status,push_key,compat_key,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            rusqlite::params![u.id, u.username, u.pass_hash, u.salt, u.role, u.status, u.push_key, u.compat_key, u.created_at]).ok();
    }
    pub fn user_by_id(&self, id: &str) -> Option<UserRow> {
        self.0.query_row("SELECT * FROM users WHERE id=?1", [id], Self::row_user).ok()
    }
    pub fn user_by_name(&self, name: &str) -> Option<UserRow> {
        self.0.query_row("SELECT * FROM users WHERE username=?1", [name], Self::row_user).ok()
    }
    pub fn user_by_push_key(&self, key: &str) -> Option<UserRow> {
        self.0.query_row("SELECT * FROM users WHERE push_key=?1", [key], Self::row_user).ok()
    }
    pub fn user_by_compat_key(&self, key: &str) -> Option<UserRow> {
        self.0.query_row("SELECT * FROM users WHERE compat_key=?1", [key], Self::row_user).ok()
    }
    pub fn user_update(&self, u: &UserRow) {
        self.0.execute("UPDATE users SET username=?2,pass_hash=?3,salt=?4,role=?5,status=?6,push_key=?7,compat_key=?8 WHERE id=?1",
            rusqlite::params![u.id, u.username, u.pass_hash, u.salt, u.role, u.status, u.push_key, u.compat_key]).ok();
    }
    pub fn user_delete(&self, id: &str) {
        self.0.execute("DELETE FROM users WHERE id=?1", [id]).ok();
        self.0.execute("DELETE FROM sessions WHERE user_id=?1", [id]).ok();
        self.0.execute("DELETE FROM targets WHERE user_id=?1", [id]).ok();
        self.0.execute("DELETE FROM settings WHERE user_id=?1", [id]).ok();
        self.0.execute("DELETE FROM logs WHERE user_id=?1", [id]).ok();
        self.0.execute("DELETE FROM group_members WHERE user_id=?1", [id]).ok();
    }
    pub fn users_list(&self) -> Vec<UserRow> {
        let mut st = self.0.prepare("SELECT * FROM users ORDER BY created_at ASC").unwrap();
        let v = st.query_map([], Self::row_user).unwrap().filter_map(|x| x.ok()).collect();
        v
    }
    pub fn users_count(&self) -> i64 {
        self.0.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap_or(0)
    }
    pub fn admins_active_count(&self) -> i64 {
        self.0.query_row("SELECT COUNT(*) FROM users WHERE role='admin' AND status='active'", [], |r| r.get(0)).unwrap_or(0)
    }
    // ----- sessions -----
    pub fn session_insert(&self, th: &str, uid: &str, exp: i64) {
        self.0.execute("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?1,?2,?3)", rusqlite::params![th, uid, exp]).ok();
    }
    pub fn session_get(&self, th: &str) -> Option<SessionRow> {
        self.0.query_row("SELECT user_id,expires_at FROM sessions WHERE token_hash=?1", [th],
            |r| Ok(SessionRow { user_id: r.get(0)?, expires_at: r.get(1)? })).ok()
    }
    pub fn session_delete(&self, th: &str) { self.0.execute("DELETE FROM sessions WHERE token_hash=?1", [th]).ok(); }
    // ----- targets -----
    pub fn targets_list(&self, uid: &str) -> Vec<relay_core::models::PushTarget> {
        let mut st = self.0.prepare("SELECT data FROM targets WHERE user_id=?1 ORDER BY rowid ASC").unwrap();
        st.query_map([uid], |r| r.get::<_, String>(0)).unwrap()
            .filter_map(|x| x.ok()).filter_map(|d| serde_json::from_str(&d).ok()).collect()
    }
    pub fn targets_replace(&self, uid: &str, list: &[relay_core::models::PushTarget]) {
        self.0.execute("DELETE FROM targets WHERE user_id=?1", [uid]).ok();
        for t in list {
            self.0.execute("INSERT INTO targets(user_id,id,data) VALUES(?1,?2,?3)",
                rusqlite::params![uid, t.id, serde_json::to_string(t).unwrap_or_default()]).ok();
        }
    }
    // ----- settings -----
    pub fn settings_get(&self, uid: &str) -> Value {
        self.0.query_row("SELECT data FROM settings WHERE user_id=?1", [uid],
            |r| r.get::<_, String>(0)).ok()
            .and_then(|d| serde_json::from_str(&d).ok())
            .unwrap_or_else(|| json!({ "hostImage": false, "imageTtl": 3600, "maxLogs": 50 }))
    }
    pub fn settings_set(&self, uid: &str, v: &Value) {
        self.0.execute("INSERT INTO settings(user_id,data) VALUES(?1,?2) ON CONFLICT(user_id) DO UPDATE SET data=?2",
            rusqlite::params![uid, v.to_string()]).ok();
    }
    // ----- logs -----
    pub fn log_insert(&self, uid: &str, e: &relay_core::models::LogEntry) {
        self.0.execute("INSERT OR REPLACE INTO logs(user_id,id,ts,data) VALUES(?1,?2,?3,?4)",
            rusqlite::params![uid, e.id, e.ts, serde_json::to_string(e).unwrap_or_default()]).ok();
    }
    pub fn logs_trim(&self, uid: &str, cap: i64) {
        self.0.execute("DELETE FROM logs WHERE user_id=?1 AND ts NOT IN (SELECT ts FROM logs WHERE user_id=?1 ORDER BY ts DESC LIMIT ?2)",
            rusqlite::params![uid, cap]).ok();
    }
    pub fn logs_list(&self, uid: &str, cap: i64) -> Vec<Value> {
        let mut st = self.0.prepare("SELECT data FROM logs WHERE user_id=?1 ORDER BY ts DESC LIMIT ?2").unwrap();
        st.query_map(rusqlite::params![uid, cap], |r| r.get::<_, String>(0)).unwrap()
            .filter_map(|x| x.ok()).filter_map(|d| serde_json::from_str(&d).ok()).collect()
    }
    pub fn logs_clear(&self, uid: &str) { self.0.execute("DELETE FROM logs WHERE user_id=?1", [uid]).ok(); }
    // ----- groups -----
    pub fn group_create(&self, name: &str, owner: &str) -> GroupRow {
        let id = format!("g{}", crate::auth::new_token()[..12].to_string());
        let g = GroupRow { id: id.clone(), name: name.to_string(), owner: owner.to_string(), created_at: crate::auth::api_now() };
        self.0.execute("INSERT INTO groups(id,name,owner,created_at) VALUES(?1,?2,?3,?4)",
            rusqlite::params![g.id, g.name, g.owner, g.created_at]).ok();
        self.0.execute("INSERT INTO group_members(group_id,user_id,role,can_push,can_manage) VALUES(?1,?2,'owner',1,1)",
            rusqlite::params![g.id, owner]).ok();
        g
    }
    pub fn group_by_id(&self, id: &str) -> Option<GroupRow> {
        self.0.query_row("SELECT * FROM groups WHERE id=?1", [id],
            |r| Ok(GroupRow { id: r.get(0)?, name: r.get(1)?, owner: r.get(2)?, created_at: r.get(3)? })).ok()
    }
    pub fn groups_of(&self, uid: &str) -> Vec<Value> {
        let mut st = self.0.prepare(
            "SELECT g.id,g.name,g.owner,g.created_at,m.role,m.can_push,m.can_manage FROM groups g JOIN group_members m ON m.group_id=g.id WHERE m.user_id=?1").unwrap();
        st.query_map([uid], |r| Ok(json!({
            "id": r.get::<_,String>(0)?, "name": r.get::<_,String>(1)?, "owner": r.get::<_,String>(2)?,
            "createdAt": r.get::<_,i64>(3)?, "myRole": r.get::<_,String>(4)?,
            "canPush": r.get::<_,i64>(5)? != 0, "canManage": r.get::<_,i64>(6)? != 0,
        }))).unwrap().filter_map(|x| x.ok()).collect()
    }
    pub fn group_delete(&self, id: &str) {
        self.0.execute("DELETE FROM groups WHERE id=?1", [id]).ok();
        self.0.execute("DELETE FROM group_members WHERE group_id=?1", [id]).ok();
        self.0.execute("DELETE FROM group_targets WHERE group_id=?1", [id]).ok();
    }
    pub fn member(&self, gid: &str, uid: &str) -> Option<MemberRow> {
        self.0.query_row("SELECT role,can_push,can_manage FROM group_members WHERE group_id=?1 AND user_id=?2",
            rusqlite::params![gid, uid],
            |r| Ok(MemberRow { role: r.get(0)?, can_push: r.get::<_,i64>(1)? != 0, can_manage: r.get::<_,i64>(2)? != 0 })).ok()
    }
    pub fn member_upsert(&self, gid: &str, uid: &str, role: &str, can_push: bool, can_manage: bool) {
        self.0.execute("INSERT INTO group_members(group_id,user_id,role,can_push,can_manage) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(group_id,user_id) DO UPDATE SET role=?3,can_push=?4,can_manage=?5",
            rusqlite::params![gid, uid, role, can_push as i64, can_manage as i64]).ok();
    }
    pub fn member_delete(&self, gid: &str, uid: &str) {
        self.0.execute("DELETE FROM group_members WHERE group_id=?1 AND user_id=?2", rusqlite::params![gid, uid]).ok();
    }
    // ----- group targets -----
    pub fn group_targets_list(&self, gid: &str) -> Vec<serde_json::Value> {
        let mut st = self.0.prepare("SELECT data FROM group_targets WHERE group_id=?1 ORDER BY rowid ASC").unwrap();
        st.query_map([gid], |r| r.get::<_, String>(0)).unwrap()
            .filter_map(|x| x.ok()).filter_map(|d| serde_json::from_str(&d).ok()).collect()
    }
    pub fn group_target_insert(&self, gid: &str, t: &relay_core::models::PushTarget) {
        self.0.execute("INSERT OR REPLACE INTO group_targets(group_id,id,data) VALUES(?1,?2,?3)",
            rusqlite::params![gid, t.id, serde_json::to_string(t).unwrap_or_default()]).ok();
    }
}

impl UserRow {
    pub fn to_public_json(&self) -> Value {
        json!({
            "id": self.id, "username": self.username,
            "role": self.role, "status": self.status,
            "pushKeyTail": tail_of(&self.push_key),
            "compatKeyTail": self.compat_key.as_deref().map(tail_of),
            "createdAt": self.created_at,
        })
    }
}

pub fn tail_of(key: &str) -> String {
    let c = key.chars().count();
    if c <= 4 { "****".into() } else { key.chars().skip(c - 4).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opens_and_has_tables() {
        let dir = std::env::temp_dir().join(format!("pushhub-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        db.0.execute("INSERT INTO users(id,username,pass_hash,salt,role,status,created_at) VALUES('u1','a','h','s','admin','active',0)", []).unwrap();
        let n: i64 = db.0.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        std::fs::remove_dir_all(&dir).ok();
    }
}
