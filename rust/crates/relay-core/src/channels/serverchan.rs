//! Server酱·Turbo：POST https://sctapi.ftqq.com/{sendkey}.send （表单）
use super::*;
pub struct ServerChan;
impl ChannelAdapter for ServerChan {
    fn type_id(&self) -> &'static str { "serverchan" }
    fn label(&self) -> &'static str { "Server酱·Turbo" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "sendkey", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let key = require(cfg, "sendkey", &mut m).unwrap();
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let mut desp = msg.content.clone();
        if let Some(u) = &msg.url { desp.push_str(&format!("\n[{u}]({u})")); }
        use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
        let body = format!("title={}&desp={}", utf8_percent_encode(&title, NON_ALPHANUMERIC), utf8_percent_encode(&desp, NON_ALPHANUMERIC));
        Ok(BuiltRequest { method: "POST".into(), url: format!("https://sctapi.ftqq.com/{key}.send"), headers: vec![("Content-Type".into(), "application/x-www-form-urlencoded".into())], body: Some(body) })
    }
}
