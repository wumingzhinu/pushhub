//! Telegram Bot API sendMessage。
use super::*;
pub struct Telegram;
impl ChannelAdapter for Telegram {
    fn type_id(&self) -> &'static str { "telegram" }
    fn label(&self) -> &'static str { "Telegram" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> {
        let mut m = vec![];
        require(cfg, "token", &mut m); require(cfg, "chat_id", &mut m); m
    }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = self.validate(cfg);
        let (token, chat_id) = (require(cfg, "token", &mut m).unwrap(), require(cfg, "chat_id", &mut m).unwrap());
        let mut text = if msg.title.is_empty() { msg.content.clone() } else { format!("{}\n\n{}", msg.title, msg.content) };
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        let body = json_body(serde_json::json!({
            "chat_id": chat_id, "text": text, "disable_web_page_preview": true
        })).ok_or("serialize")?;
        Ok(BuiltRequest {
            method: "POST".into(),
            url: format!("https://api.telegram.org/bot{token}/sendMessage"),
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: Some(body),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builds_request() {
        let mut cfg = Cfg::new();
        cfg.insert("token".into(), serde_json::json!("123:ABC"));
        cfg.insert("chat_id".into(), serde_json::json!("@mychan"));
        let r = Telegram.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: Some("https://x".into()) }).unwrap();
        assert_eq!(r.url, "https://api.telegram.org/bot123:ABC/sendMessage");
        let b: serde_json::Value = serde_json::from_str(&r.body.unwrap()).unwrap();
        assert_eq!(b["chat_id"], "@mychan");
        assert!(b["text"].as_str().unwrap().starts_with("T\n\nC\n"));
    }
}
