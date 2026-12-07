//! push-relay targets 配置导入导出与校验。
//!
//! push-relay 的 targets 配置是一个对象数组：[{id, type, config, enabled?}]。
//! 本模块把任意 JSON（整份 state.targets、或裸数组）规整为 Vec<PushTarget>，
//! 导出时输出与 push-relay 完全一致的形状，可互相粘贴。
use crate::models::PushTarget;
use serde_json::Value;

fn extract_array(v: &Value) -> Option<&Vec<Value>> {
    match v {
        Value::Array(a) => Some(a),
        Value::Object(o) => o.get("targets").and_then(|t| t.as_array()),
        _ => None,
    }
}

/// 从 push-relay 格式 JSON 导入目标列表。非法条目跳过并记录在错误字段。
pub fn import_push_relay(json: &str) -> Result<(Vec<PushTarget>, Vec<String>), String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("JSON 解析失败: {e}"))?;
    let arr = extract_array(&v).ok_or("未找到 targets 数组")?;
    let mut out = Vec::new();
    let mut warnings = Vec::new();
    for (i, item) in arr.iter().enumerate() {
        match serde_json::from_value::<PushTarget>(item.clone()) {
            Ok(mut t) => {
                if t.id.is_empty() {
                    t.id = format!("imported-{}", i + 1);
                    warnings.push(format!("第 {} 项缺少 id，已自动编号 {}", i + 1, t.id));
                }
                if t.kind.is_empty() {
                    warnings.push(format!("第 {} 项缺少 type，已跳过", i + 1));
                    continue;
                }
                out.push(t);
            }
            Err(e) => warnings.push(format!("第 {} 项无法解析（{e}），已跳过", i + 1)),
        }
    }
    Ok((out, warnings))
}

/// 导出为 push-relay 兼容 JSON 文本。
pub fn export_push_relay(targets: &[PushTarget]) -> String {
    let v: Vec<Value> = targets
        .iter()
        .map(|t| serde_json::to_value(t).unwrap_or(Value::Null))
        .collect();
    serde_json::to_string_pretty(&v).unwrap_or_else(|_| "[]".into())
}

/// 校验目标：类型已注册 + 必填字段齐全。返回 (目标id, 缺失字段) 列表。
pub fn validate_targets(targets: &[PushTarget]) -> Vec<(String, Vec<String>)> {
    let mut problems = Vec::new();
    for t in targets {
        if let Some(ad) = crate::channels::registry(t.kind.as_str()) {
            let missing = ad.validate(&t.config);
            if !missing.is_empty() {
                problems.push((t.id.clone(), missing));
            }
        } else {
            problems.push((t.id.clone(), vec![format!("未知渠道类型 {}", t.kind)]));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"[
        {"id":"t1","type":"bark","config":{"key":"abc"},"enabled":true},
        {"id":"t2","type":"telegram","config":{"token":"123:x","chat_id":"42"}},
        {"id":"","type":"dingtalk","config":{"webhook":"https://oapi.dingtalk.com/robot/send?access_token=z"}}
    ]"#;

    #[test]
    fn import_roundtrip() {
        let (targets, warnings) = import_push_relay(SAMPLE).unwrap();
        assert_eq!(targets.len(), 3);
        assert_eq!(targets[0].config.get("key").unwrap(), "abc");
        assert_eq!(targets[0].enabled, true);
        assert_eq!(targets[2].id, "imported-3"); // 缺 id 自动编号
        assert_eq!(warnings.len(), 1);
        // 导出 → 再导入，无损
        let exported = export_push_relay(&targets);
        let (again, w2) = import_push_relay(&exported).unwrap();
        assert_eq!(again, targets);
        assert!(w2.is_empty());
    }

    #[test]
    fn import_state_shape() {
        let wrapped = format!(r#"{{"targets":{},"settings":{{}}}}"#, SAMPLE);
        let (targets, _) = import_push_relay(&wrapped).unwrap();
        assert_eq!(targets.len(), 3);
    }

    #[test]
    fn import_garbage() {
        assert!(import_push_relay("not json").is_err());
        assert!(import_push_relay(r#"{"foo":1}"#).is_err());
    }

    #[test]
    fn validate_reports_missing() {
        let (targets, _) = import_push_relay(SAMPLE).unwrap();
        let problems = validate_targets(&targets);
        // bark/telegram/dingtalk 必填齐全 → 无缺失；换一个缺字段的
        let mut bad = targets[1].clone();
        bad.config.remove("chat_id");
        let (targets, _) = import_push_relay(&export_push_relay(&[bad])).unwrap();
        let problems = validate_targets(&targets);
        assert_eq!(problems.len(), 1);
        assert_eq!(problems[0].1, vec!["chat_id"]);
    }
}
