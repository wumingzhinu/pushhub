//! WxPusher：POST https://wxpusher.zjiecode.com/api/send/message
use super::*;
pub struct WxPusher;
impl ChannelAdapter for WxPusher {
    fn type_id(&self) -> &'static str { "wxpusher" }
    fn label(&self) -> &'static str { "WxPusher" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> {
        let mut m = vec![]; require(cfg, "app_token", &mut m); m
    }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let token = require(cfg, "app_token", &mut m).unwrap();
        let summary = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let mut content = msg.content.clone();
        if let Some(u) = &msg.url { content.push_str(&format!("<br/><a href=\"{u}\">查看</a>")); }
        let mut body = serde_json::json!({ "appToken": token, "summary": summary, "content": content, "contentType": 2, "uids": [] });
        if let Some(uids) = cfg.get("uids").and_then(|v| v.as_str()) {
            body["uids"] = serde_json::Value::Array(uids.split(|c| c == ',' || c == '|').map(|s| serde_json::json!(s.trim())).filter(|s| !s.as_str().unwrap().is_empty()).collect());
        } else if let Some(topic) = s(cfg, "topic") {
            if let Some(o) = body.as_object_mut() { o.remove("uids"); }
            body["topicIds"] = serde_json::json!([topic]);
        }
        Ok(BuiltRequest { method: "POST".into(), url: "https://wxpusher.zjiecode.com/api/send/message".into(), headers: vec![("Content-Type".into(), "application/json".into())], body: json_body(body) })
    }
}
