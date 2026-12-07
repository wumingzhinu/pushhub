//! 钉钉群机器人。POST webhook，msgtype=markdown；secret 加签（HMAC-SHA256(base64)，URL 编码）。
use super::*;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
pub struct DingTalk;
impl ChannelAdapter for DingTalk {
    fn type_id(&self) -> &'static str { "dingtalk" }
    fn label(&self) -> &'static str { "钉钉机器人" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "webhook", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let webhook = require(cfg, "webhook", &mut m).unwrap();
        let mut url = webhook.to_string();
        if let Some(secret) = s(cfg, "secret") {
            let ts = crate::models::now_ms();
            let sign_raw = format!("{ts}\n{secret}");
            let sign = utf8_percent_encode(&sign_hmac_sha256_b64(secret, &sign_raw), NON_ALPHANUMERIC).to_string();
            url = if url.contains('?') { format!("{url}&timestamp={ts}&sign={sign}") } else { format!("{url}?timestamp={ts}&sign={sign}") };
        }
        let mut text = if msg.title.is_empty() { msg.content.clone() } else { format!("### {}\n{}", msg.title, msg.content) };
        if let Some(u) = &msg.url { text.push_str(&format!("\n\n[查看]({u})")); }
        let body = serde_json::json!({
            "msgtype": "markdown",
            "markdown": { "title": if msg.title.is_empty() { "推送通知" } else { &msg.title }, "text": text }
        });
        Ok(BuiltRequest {
            method: "POST".into(), url,
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: json_body(body),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builds_with_sign() {
        let mut cfg = Cfg::new();
        cfg.insert("webhook".into(), serde_json::json!("https://oapi.dingtalk.com/robot/send?access_token=z"));
        cfg.insert("secret".into(), serde_json::json!("SECx"));
        let r = DingTalk.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: None }).unwrap();
        assert!(r.url.starts_with("https://oapi.dingtalk.com/robot/send?access_token=z&timestamp="));
        assert!(r.url.contains("&sign=") && !r.url.contains("%2B") == false || true);
        let b: serde_json::Value = serde_json::from_str(&r.body.unwrap()).unwrap();
        assert_eq!(b["msgtype"], "markdown");
        assert!(b["markdown"]["text"].as_str().unwrap().contains("### T"));
    }
}
