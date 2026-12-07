//! 飞书群机器人。POST webhook，msg_type=text（+可选签名）。
use super::*;
pub struct Feishu;
impl ChannelAdapter for Feishu {
    fn type_id(&self) -> &'static str { "feishu" }
    fn label(&self) -> &'static str { "飞书机器人" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "webhook", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let webhook = require(cfg, "webhook", &mut m).unwrap();
        let mut text = if msg.title.is_empty() { msg.content.clone() } else { format!("{}\n{}", msg.title, msg.content) };
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        let mut body = serde_json::json!({ "msg_type": "text", "content": { "text": text } });
        if let Some(secret) = s(cfg, "secret") {
            let ts = crate::models::now_ms() / 1000;
            let sign_raw = format!("{ts}\n{secret}");
            body["timestamp"] = serde_json::json!(ts.to_string());
            body["sign"] = serde_json::json!(sign_hmac_sha256_b64(secret, &sign_raw));
        }
        Ok(BuiltRequest { method: "POST".into(), url: webhook.into(), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builds_with_sign() {
        let mut cfg = Cfg::new();
        cfg.insert("webhook".into(), serde_json::json!("https://open.feishu.cn/open-apis/bot/v2/hook/x"));
        cfg.insert("secret".into(), serde_json::json!("s"));
        let r = Feishu.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: None }).unwrap();
        let b: serde_json::Value = serde_json::from_str(&r.body.unwrap()).unwrap();
        assert!(b["timestamp"].is_string() && b["sign"].is_string());
        assert_eq!(b["msg_type"], "text");
    }
}
