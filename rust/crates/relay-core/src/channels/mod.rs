//! 渠道适配器：每个渠道一个纯函数 build()（构造 HTTP 请求，可单测）+ 默认 send()。
//! payload 形状对齐 push-relay 各渠道 README 自述的官方 API。
mod telegram; mod bark; mod dingtalk; mod wecom_bot; mod feishu;
mod discord; mod ntfy; mod gotify; mod generic_webhook; mod serverchan;
mod pushplus; mod pushdeer; mod wxpusher; mod qq_bot; mod smtp;

use crate::http::{send_request, Reply};
pub use crate::models::Message;
use serde_json::Value;
use std::collections::BTreeMap;

pub type Cfg = BTreeMap<String, Value>;

/// 构造好的 HTTP 请求（纯数据，便于单测）。
#[derive(Debug, PartialEq)]
pub struct BuiltRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

pub struct SendOutcome {
    pub ok: bool,
    pub detail: String,
}

pub trait ChannelAdapter: Send + Sync {
    fn type_id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// 返回缺失的必填字段名列表。
    fn validate(&self, cfg: &Cfg) -> Vec<String>;
    /// 构造投递请求（SMTP 等非 HTTP 通道返回 None 并自行实现 send）。
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String>;
    fn send(&self, cfg: &Cfg, msg: &Message) -> SendOutcome {
        match self.build(cfg, msg) {
            Err(e) => SendOutcome { ok: false, detail: e },
            Ok(req) => {
                let agent = crate::http::AGENT();
                let r: Reply = send_request(&agent, &req.method, &req.url, &req.headers, req.body);
                SendOutcome { ok: r.ok, detail: format!("[{}] {}", r.status, r.detail) }
            }
        }
    }
}

pub fn registry(kind: &str) -> Option<Box<dyn ChannelAdapter>> {
    let ad: Box<dyn ChannelAdapter> = match kind {
        "telegram" => Box::new(telegram::Telegram),
        "bark" => Box::new(bark::Bark),
        "dingtalk" => Box::new(dingtalk::DingTalk),
        "wecom_bot" => Box::new(wecom_bot::WecomBot),
        "feishu" => Box::new(feishu::Feishu),
        "discord" => Box::new(discord::Discord),
        "ntfy" => Box::new(ntfy::Ntfy),
        "gotify" => Box::new(gotify::Gotify),
        "webhook" => Box::new(generic_webhook::GenericWebhook),
        "serverchan" => Box::new(serverchan::ServerChan),
        "pushplus" => Box::new(pushplus::PushPlus),
        "pushdeer" => Box::new(pushdeer::PushDeer),
        "wxpusher" => Box::new(wxpusher::WxPusher),
        "qq_bot" => Box::new(qq_bot::QqBot),
        "smtp" => Box::new(smtp::Smtp),
        _ => return None,
    };
    Some(ad)
}

pub const ALL_TYPES: &[&str] = &[
    "telegram", "bark", "dingtalk", "wecom_bot", "feishu", "discord", "ntfy",
    "gotify", "webhook", "serverchan", "pushplus", "pushdeer", "wxpusher", "qq_bot", "smtp",
];

// ---------- 共享小工具 ----------
pub fn s<'a>(cfg: &'a Cfg, key: &str) -> Option<&'a str> {
    cfg.get(key).and_then(|v| v.as_str()).filter(|v| !v.is_empty())
}
pub fn require<'a>(cfg: &'a Cfg, key: &str, missing: &mut Vec<String>) -> Option<&'a str> {
    match s(cfg, key) {
        Some(v) => Some(v),
        None => { missing.push(key.to_string()); None }
    }
}
pub fn opt<'a>(cfg: &'a Cfg, key: &str, default: &'a str) -> String {
    s(cfg, key).unwrap_or(default).to_string()
}
pub fn trim_url(u: &str) -> String { u.trim_end_matches('/').to_string() }

pub fn sign_hmac_sha256_b64(secret: &str, payload: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac");
    mac.update(payload.as_bytes());
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

pub fn json_body(v: serde_json::Value) -> Option<String> {
    serde_json::to_string(&v).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cfg(pairs: &[(&str, &str)]) -> Cfg {
        pairs.iter().map(|(k, v)| (k.to_string(), Value::String(v.to_string()))).collect()
    }

    #[test]
    fn registry_covers_all() {
        for t in ALL_TYPES {
            assert!(registry(t).is_some(), "missing adapter {t}");
        }
        assert!(registry("nope").is_none());
    }

    #[test]
    fn validate_missing_fields() {
        let ad = registry("telegram").unwrap();
        let mut missing = Vec::new();
        let mut c = cfg(&[("token", "123:x")]);
        missing.extend(ad.validate(&c));
        assert_eq!(missing, vec!["chat_id"]);
        c.insert("chat_id".into(), json!("42"));
        assert!(ad.validate(&c).is_empty());
    }

    #[test]
    fn hmac_sign_matches_known_vector() {
        // RFC 4231 Test Case 2（期望值经 Python hmac 标准库独立计算）
        assert_eq!(
            sign_hmac_sha256_b64("Jefe", "what do ya want for nothing?"),
            "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM="
        );
    }

    fn hex_to_bytes(hex: &str) -> Vec<u8> {
        (0..hex.len()).step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }
}
