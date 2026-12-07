use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 渠道目标。与 push-relay targets 对象兼容：{id,type,config,enabled}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PushTarget {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub config: BTreeMap<String, serde_json::Value>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Settings {
    #[serde(default = "default_true")]
    pub host_image: bool,
    #[serde(default = "default_image_ttl")]
    pub image_ttl: u64,
    #[serde(default = "default_max_logs")]
    pub max_logs: u32,
}

fn default_image_ttl() -> u64 { 3600 }
fn default_max_logs() -> u32 { 50 }
impl Default for Settings {
    fn default() -> Self { Settings { host_image: true, image_ttl: 3600, max_logs: 50 } }
}

/// 一条待投递的消息（与 push-relay 推送参数对应）。
#[derive(Debug, Clone, Default)]
pub struct Message {
    pub title: String,
    pub content: String,
    pub url: Option<String>,
}

/// 投递日志（与 /admin/api/logs 元素形状一致）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LogEntry {
    pub id: String,
    pub ts: i64,
    pub target_id: String,
    pub target_type: String,
    pub ok: bool,
    pub detail: String,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
