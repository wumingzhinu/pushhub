//! Gotify：POST {base}/message?token={appToken}
use super::*;
pub struct Gotify;
impl ChannelAdapter for Gotify {
    fn type_id(&self) -> &'static str { "gotify" }
    fn label(&self) -> &'static str { "Gotify" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> {
        let mut m = vec![]; require(cfg, "base_url", &mut m); require(cfg, "token", &mut m); m
    }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![];
        let (base, token) = (require(cfg, "base_url", &mut m).unwrap(), require(cfg, "token", &mut m).unwrap());
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let mut text = msg.content.clone();
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        let priority: i64 = cfg.get("priority").and_then(|v| v.as_i64()).unwrap_or(5);
        let body = serde_json::json!({ "title": title, "message": text, "priority": priority });
        Ok(BuiltRequest { method: "POST".into(), url: format!("{}/message?token={}", trim_url(base), token), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
