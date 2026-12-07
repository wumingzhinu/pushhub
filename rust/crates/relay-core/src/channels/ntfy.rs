//! ntfy：POST {server}/{topic}，标题走 X-Title 头。
use super::*;
pub struct Ntfy;
impl ChannelAdapter for Ntfy {
    fn type_id(&self) -> &'static str { "ntfy" }
    fn label(&self) -> &'static str { "ntfy" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "topic", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let topic = require(cfg, "topic", &mut m).unwrap();
        let base = opt(cfg, "base_url", "https://ntfy.sh");
        let mut headers = vec![("Title".into(), if msg.title.is_empty() { "推送通知".into() } else { msg.title.clone() })];
        if let Some(token) = s(cfg, "token") { headers.push(("Authorization".into(), format!("Bearer {token}"))); }
        if let (Some(u), Some(v)) = (s(cfg, "auth_user"), s(cfg, "auth_pass")) {
            use base64::Engine;
            headers.push(("Authorization".into(), format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{u}:{v}")))));
        }
        let mut text = msg.content.clone();
        if let Some(u) = &msg.url { text.push_str(&format!("\n{u}")); }
        Ok(BuiltRequest { method: "POST".into(), url: format!("{}/{}", trim_url(&base), topic), headers, body: Some(text) })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builds_request() {
        let mut cfg = Cfg::new();
        cfg.insert("topic".into(), serde_json::json!("mytopic"));
        cfg.insert("base_url".into(), serde_json::json!("https://push.example.com/"));
        let r = Ntfy.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: None }).unwrap();
        assert_eq!(r.url, "https://push.example.com/mytopic");
        assert_eq!(r.headers[0], ("Title".into(), "T".into()));
        assert_eq!(r.body.unwrap(), "C");
    }
}
