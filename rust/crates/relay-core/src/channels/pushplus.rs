//! PushPlus：POST https://www.pushplus.plus/send
use super::*;
pub struct PushPlus;
impl ChannelAdapter for PushPlus {
    fn type_id(&self) -> &'static str { "pushplus" }
    fn label(&self) -> &'static str { "PushPlus" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "token", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let token = require(cfg, "token", &mut m).unwrap();
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let mut content = msg.content.clone();
        if let Some(u) = &msg.url { content.push_str(&format!("\n<a href=\"{u}\">查看</a>")); }
        let body = serde_json::json!({ "token": token, "title": title, "content": content, "template": opt(cfg, "template", "markdown") });
        Ok(BuiltRequest { method: "POST".into(), url: "https://www.pushplus.plus/send".into(), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
