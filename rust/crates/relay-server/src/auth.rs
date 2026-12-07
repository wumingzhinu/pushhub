//! 口令哈希（PBKDF2-SHA256, 100k 迭代）与会话令牌。
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use sha2::{Digest, Sha256};

pub const PBKDF2_ITERS: u32 = 100_000;

pub fn new_salt() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    hex(&b)
}

pub fn hash_password(password: &str, salt_hex: &str) -> String {
    let salt = unhex(salt_hex);
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, PBKDF2_ITERS, &mut out);
    hex(&out)
}

pub fn verify_password(password: &str, salt_hex: &str, expected_hex: &str) -> bool {
    hash_password(password, salt_hex) == expected_hex
}

pub fn new_token() -> String {
    let mut b = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut b);
    hex(&b)
}

pub fn new_id(prefix: &str) -> String {
    let mut b = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut b);
    format!("{prefix}{}", hex(&b))
}

pub fn sha256_hex(s: &str) -> String { hex(&Sha256::digest(s.as_bytes())) }

pub fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len() * 2);
    for x in b { s.push_str(&format!("{x:02x}")); }
    s
}
fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).filter_map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn password_roundtrip() {
        let salt = new_salt();
        let h = hash_password("pw123", &salt);
        assert!(verify_password("pw123", &salt, &h));
        assert!(!verify_password("wrong", &salt, &h));
        assert_ne!(h, hash_password("pw123", &new_salt())); // 盐随机
    }
    #[test]
    fn tokens_unique_and_hashed() {
        let t1 = new_token(); let t2 = new_token();
        assert_ne!(t1, t2);
        assert_eq!(sha256_hex(&t1).len(), 64);
    }
}

/// 生成新用户行（created_at 用当前 Unix 秒）。
pub fn new_user_row(username: &str, pass_hash: &str, salt: &str, role: &str, id: &str, push_key: &str) -> crate::store::UserRow {
    crate::store::UserRow {
        id: id.to_string(),
        username: username.to_string(),
        pass_hash: pass_hash.to_string(),
        salt: salt.to_string(),
        role: role.to_string(),
        status: "active".to_string(),
        push_key: push_key.to_string(),
        compat_key: None,
        created_at: api_now(),
    }
}

pub fn api_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
