//! PushHub 核心库：领域模型、渠道适配器、push-relay targets 配置导入导出。
//! 纯同步（ureq 阻塞 HTTP），便于 FFI 与服务端线程池共用同一实现。

pub mod config;
pub mod http;
pub mod models;
pub mod channels;

pub use config::{import_push_relay, export_push_relay, validate_targets};
pub use models::{LogEntry, Message, PushTarget, Settings};
