//! Discord Webhook。
use super::*;
pub struct Discord;
impl ChannelAdapter for Discord {
    fn type_id(&self) -> &'static str { "discord" }
    fn label(&self) -> &'static str { "Discord" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "webhook", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let webhook = require(cfg, "webhook", &mut m).unwrap();
        let mut text = if msg.title.is_empty() { msg.content.clone() } else { format!("**{}**\n{}", msg.title, msg.content) };
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        let body = serde_json::json!({ "content": text });
        Ok(BuiltRequest { method: "POST".into(), url: webhook.into(), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
