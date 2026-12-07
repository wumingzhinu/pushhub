//! 极薄的 HTTP 执行层：所有适配器经由此处发请求，便于 mock 与统一超时。
use ureq::Agent;

pub const AGENT: fn() -> Agent = || {
    ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(20))
        .build()
};

pub struct Reply {
    pub ok: bool,
    pub status: u16,
    pub detail: String,
}

fn truncate(s: &str) -> String {
    if s.chars().count() <= 200 { s.to_string() } else { s.chars().take(200).collect::<String>() + "…" }
}

pub fn send_request(
    agent: &Agent,
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<String>,
) -> Reply {
    let mut req = agent.request(method, url);
    for (k, v) in headers {
        req = req.set(k, v);
    }
    match body {
        Some(b) => match req.send_string(&b) {
            Ok(r) => Reply { ok: (r.status() as u16) < 300, status: r.status() as u16, detail: truncate(&r.into_string().unwrap_or_default()) },
            Err(ureq::Error::Status(code, r)) => Reply { ok: false, status: code, detail: truncate(&r.into_string().unwrap_or_default()) },
            Err(e) => Reply { ok: false, status: 0, detail: format!("network error: {e}") },
        },
        None => match req.call() {
            Ok(r) => Reply { ok: (r.status() as u16) < 300, status: r.status() as u16, detail: truncate(&r.into_string().unwrap_or_default()) },
            Err(ureq::Error::Status(code, r)) => Reply { ok: false, status: code, detail: truncate(&r.into_string().unwrap_or_default()) },
            Err(e) => Reply { ok: false, status: 0, detail: format!("network error: {e}") },
        },
    }
}
