//! SMTP 邮件：经服务器中转的文本邮件（非 HTTP 通道，send() 自行实现）。
//! 用 std::net TcpStream 实现最小 SMTP 会话（EHLO/STARTTLS 跳过、AUTH LOGIN、MAIL FROM/RCPT TO/DATA）。
//! 纯 25/587 明文端口可用；465 隐式 TLS 不在本实现范围（文档标注：建议经 587 STARTTLS 或中转服务）。
use super::*;
use base64::Engine;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
pub struct Smtp;
impl ChannelAdapter for Smtp {
    fn type_id(&self) -> &'static str { "smtp" }
    fn label(&self) -> &'static str { "SMTP 邮件" }
    fn validate(&self, cfg: &Cfg) -> Vec<String> {
        let mut m = vec![];
        require(cfg, "host", &mut m); require(cfg, "port", &mut m);
        require(cfg, "from", &mut m); require(cfg, "to", &mut m); m
    }
    fn build(&self, _cfg: &Cfg, _msg: &Message) -> Result<BuiltRequest, String> {
        Err("smtp 非 HTTP 通道，请使用 send()".into())
    }
    fn send(&self, cfg: &Cfg, msg: &Message) -> SendOutcome {
        let mut m = vec![];
        let (host, from, to) = match (require(cfg, "host", &mut m), require(cfg, "from", &mut m), require(cfg, "to", &mut m)) {
            (Some(h), Some(f), Some(t)) => (h.to_string(), f.to_string(), t.to_string()),
            _ => return SendOutcome { ok: false, detail: format!("缺少字段: {:?}", m) },
        };
        let port: u16 = cfg.get("port").and_then(|v| v.as_u64()).unwrap_or(25) as u16;
        let username = s(cfg, "username").map(String::from);
        let password = s(cfg, "password").map(String::from);
        let title = if msg.title.is_empty() { "推送通知".to_string() } else { msg.title.clone() };
        let send = || -> Result<String, String> {
            let stream = TcpStream::connect((host.as_str(), port)).map_err(|e| format!("连接失败: {e}"))?;
            stream.set_read_timeout(Some(std::time::Duration::from_secs(15))).ok();
            let mut w = stream.try_clone().map_err(|e| e.to_string())?;
            let mut r = BufReader::new(stream);
            let mut read_reply = |r: &mut BufReader<TcpStream>, expect: &str| -> Result<String, String> {
                let mut line = String::new();
                loop {
                    line.clear();
                    r.read_line(&mut line).map_err(|e| e.to_string())?;
                    if line.len() >= 4 && line.as_bytes().get(3) == Some(&b'-') { continue; }
                    break;
                }
                if line.starts_with(expect) { Ok(line) } else { Err(format!("SMTP 应答异常: {line}")) }
            };
            read_reply(&mut r, "220")?;
            let domain = username.clone().unwrap_or_else(|| "localhost".into());
            writeln!(w, "EHLO {domain}") .map_err(|e| e.to_string())?;
            read_reply(&mut r, "250")?;
            if let (Some(u), Some(p)) = (&username, &password) {
                use base64::Engine;
                let enc = |s: &str| base64::engine::general_purpose::STANDARD.encode(s);
                writeln!(w, "AUTH LOGIN").map_err(|e| e.to_string())?;
                read_reply(&mut r, "334")?;
                writeln!(w, "{}", enc(u)).map_err(|e| e.to_string())?;
                read_reply(&mut r, "334")?;
                writeln!(w, "{}", enc(p)).map_err(|e| e.to_string())?;
                read_reply(&mut r, "235")?;
            }
            writeln!(w, "MAIL FROM:<{from}>").map_err(|e| e.to_string())?;
            read_reply(&mut r, "250")?;
            for rcpt in to.split(|c| c == ',' || c == ';') {
                let rcpt = rcpt.trim();
                if rcpt.is_empty() { continue; }
                writeln!(w, "RCPT TO:<{rcpt}>").map_err(|e| e.to_string())?;
                read_reply(&mut r, "250")?;
            }
            writeln!(w, "DATA").map_err(|e| e.to_string())?;
            read_reply(&mut r, "354")?;
            let mut content = msg.content.clone();
            if let Some(u) = &msg.url { content.push_str(&format!("\n\n{u}")); }
            let mail = format!(
                "From: {from}\r\nTo: {to}\r\nSubject: =?UTF-8?B:{}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n{content}\r\n.",
                base64::engine::general_purpose::STANDARD.encode(title)
            );
            writeln!(w, "{mail}").map_err(|e| e.to_string())?;
            read_reply(&mut r, "250")?;
            writeln!(w, "QUIT").map_err(|e| e.to_string())?;
            Ok("sent".into())
        };
        match send() {
            Ok(d) => SendOutcome { ok: true, detail: d },
            Err(e) => SendOutcome { ok: false, detail: e },
        }
    }
}
