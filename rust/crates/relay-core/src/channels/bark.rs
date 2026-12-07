//! Bark（iOS/自建服务端）。POST {base}/push
use super::*;
pub struct Bark;
impl ChannelAdapter for Bark {
    fn type_id(&self) -> &'static str { "bark" }
    fn label(&self) -> &'static str { "Bark" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "key", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let key = require(cfg, "key", &mut m).unwrap();
        let base = opt(cfg, "base_url", "https://api.day.app");
        let mut body = serde_json::json!({
            "device_key": key,
            "title": if msg.title.is_empty() { "推送通知" } else { &msg.title },
            "body": msg.content,
        });
        if let Some(v) = s(cfg, "group") { body["group"] = serde_json::json!(v); }
        if let Some(v) = s(cfg, "sound") { body["sound"] = serde_json::json!(v); }
        if let Some(v) = s(cfg, "level") { body["level"] = serde_json::json!(v); }
        if let Some(u) = &msg.url { body["url"] = serde_json::json!(u); }
        Ok(BuiltRequest {
            method: "POST".into(),
            url: format!("{}/push", trim_url(&base)),
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: json_body(body),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builds_request() {
        let mut cfg = Cfg::new();
        cfg.insert("key".into(), serde_json::json!("abc"));
        cfg.insert("level".into(), serde_json::json!("timeSensitive"));
        let r = Bark.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: None }).unwrap();
        assert_eq!(r.url, "https://api.day.app/push");
        let b: serde_json::Value = serde_json::from_str(&r.body.unwrap()).unwrap();
        assert_eq!(b["device_key"], "abc");
        assert_eq!(b["level"], "timeSensitive");
        assert_eq!(b["title"], "T");
    }
}
