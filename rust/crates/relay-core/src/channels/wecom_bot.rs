//! 企业微信群机器人。POST webhook，msgtype=markdown（企微 markdown 支持 <font color=warning> 等）。
use super::*;
pub struct WecomBot;
impl ChannelAdapter for WecomBot {
    fn type_id(&self) -> &'static str { "wecom_bot" }
    fn label(&self) -> &'static str { "企业微信机器人" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "webhook", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let webhook = require(cfg, "webhook", &mut m).unwrap();
        let mut text = if msg.title.is_empty() { msg.content.clone() } else { format!("**{}**\n{}", msg.title, msg.content) };
        if let Some(u) = &msg.url { text.push_str(&format!("\n[查看]({u})")); }
        let body = serde_json::json!({ "msgtype": "markdown", "markdown": { "content": text } });
        Ok(BuiltRequest { method: "POST".into(), url: webhook.into(), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
