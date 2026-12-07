//! PushDeer：POST {server}/message/push
use super::*;
pub struct PushDeer;
impl ChannelAdapter for PushDeer {
    fn type_id(&self) -> &'static str { "pushdeer" }
    fn label(&self) -> &'static str { "PushDeer" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "pushkey", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let key = require(cfg, "pushkey", &mut m).unwrap();
        let base = opt(cfg, "base_url", "https://api2.pushdeer.com");
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let mut text = msg.content.clone();
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        let body = serde_json::json!({ "pushkey": key, "title": title, "text": text, "type": "markdown" });
        Ok(BuiltRequest { method: "POST".into(), url: format!("{}/message/push", trim_url(&base)), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
