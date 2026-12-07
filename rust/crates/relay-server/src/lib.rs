//! PushHub 自建服务端库形态：同时供二进制入口（main.rs）与
//! 客户端 FFI 内嵌（relay-ffi 本地服务中心）复用，保证三形态同一 API 契约。
pub mod api;
pub mod auth;
pub mod store;
