//! 万能通用转发：body_template 支持 {title}/{content}/{text}/{url} 占位符（与 push-relay 一致）。
//! 默认 body：{"title":..,"content":..}
use super::*;
pub struct GenericWebhook;
impl ChannelAdapter for GenericWebhook {
    fn type_id(&self) -> &'static str { "webhook" }
    fn label(&self) -> &'static str { "通用转发" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> { let mut m = vec![]; require(cfg, "url", &mut m); m }
    fn build(&self, cfg: &Cfg, msg: &Message) -> Result<BuiltRequest, String> {
        let mut m = vec![]; let url = require(cfg, "url", &mut m).unwrap();
        let method = opt(cfg, "method", "POST").to_uppercase();
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let body = match s(cfg, "body_template") {
            Some(tpl) => tpl
                .replace("{title}", &title)
                .replace("{content}", &msg.content)
                .replace("{text}", &format!("{}\n{}", title, msg.content))
                .replace("{url}", msg.url.as_deref().unwrap_or("")),
            None => {
                serde_json::json!({ "title": title, "content": msg.content }).to_string()
            }
        };
        let mut headers = vec![("Content-Type".into(), opt(cfg, "content_type", "application/json"))];
        if let Some(secret) = s(cfg, "secret") {
            headers.push(("X-Webhook-Secret".into(), secret.into()));
        }
        Ok(BuiltRequest { method, url: url.into(), headers, body: Some(body) })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn template_replacement() {
        let mut cfg = Cfg::new();
        cfg.insert("url".into(), serde_json::json!("https://example.com/hook"));
        cfg.insert("body_template".into(), serde_json::json!(r#"{"t":"{title}","c":"{content}"}"#));
        let r = GenericWebhook.build(&cfg, &Message { title: "T".into(), content: "C".into(), url: None }).unwrap();
        assert_eq!(r.body.unwrap(), r#"{"t":"T","c":"C"}"#);
    }
}
