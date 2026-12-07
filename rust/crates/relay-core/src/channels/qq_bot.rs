//! QQ 机器人（官方 API）：先取 access_token（POST /app/getAppAccessToken），再发私信。
use super::*;
use percent_encoding::utf8_percent_encode;
pub struct QqBot;
fn form_encode(v: &str) -> String {
    use percent_encoding::NON_ALPHANUMERIC;
    utf8_percent_encode(v, NON_ALPHANUMERIC).to_string()
}
impl ChannelAdapter for QqBot {
    fn type_id(&self) -> &'static str { "qq_bot" }
    fn label(&self) -> &'static str { "QQ 机器人（官方 API）" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> {
        let mut m = vec![];
        require(cfg, "appid", &mut m); require(cfg, "client_secret", &mut m); require(cfg, "openid", &mut m); m
    }
    fn build(&self, _cfg: &Cfg, _msg: &Message) -> Result<BuiltRequest, String> {
        Err("qq_bot 需要两步调用（取 token 后发送），请使用 send()".into())
    }
    fn send(&self, cfg: &Cfg, msg: &Message) -> SendOutcome {
        let mut m = vec![];
        let (appid, secret, openid) = match (require(cfg, "appid", &mut m), require(cfg, "client_secret", &mut m), require(cfg, "openid", &mut m)) {
            (Some(a), Some(c), Some(o)) => (a, c, o),
            _ => return SendOutcome { ok: false, detail: format!("缺少字段: {:?}", m) },
        };
        let agent = crate::http::AGENT();
        let now = crate::models::now_ms() / 1000;
        let token_body = format!("grantType=client_credentials&appId={}&clientSecret={}", form_encode(appid), form_encode(secret));
        let tr = send_request(&agent, "POST", "https://bots.qq.com/app/getAppAccessToken",
            &[("Content-Type".into(), "application/x-www-form-urlencoded".into())], Some(token_body));
        if !tr.ok {
            return SendOutcome { ok: false, detail: format!("获取 access_token 失败: {}", tr.detail) };
        }
        let token = serde_json::from_str::<serde_json::Value>(&tr.detail)
            .ok().and_then(|v| v.get("access_token").and_then(|t| t.as_str()).map(String::from));
        let token = match token { Some(t) => t, None => return SendOutcome { ok: false, detail: format!("access_token 响应异常: {}", tr.detail) } };
        let text = if msg.title.is_empty() { msg.content.clone() } else { format!("{}\n{}", msg.title, msg.content) };
        let body = serde_json::json!({ "content": text, "msg_type": 0, "msg_id": "", "msg_seq": now % 100000 });
        let r = send_request(&agent, "POST", &format!("https://api.sgroup.qq.com/v2/users/{openid}/messages"),
            &[("Content-Type".into(), "application/json".into()), ("Authorization".into(), format!("QQBot {token}"))], json_body(body));
        SendOutcome { ok: r.ok, detail: format!("[{}] {}", r.status, r.detail) }
    }
}
