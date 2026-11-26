//! Strict, versioned factory policy parsing and policy-gated execution.

use serde_json::{Map, Value, json};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq)]
pub struct FactoryPolicy(pub Value);

impl FactoryPolicy {
    pub fn value(&self) -> &Value {
        &self.0
    }
}

/// Validates a policy and migrates the previous v1 representation to v2.
pub fn parse_factory_policy(value: &Value) -> Result<FactoryPolicy, String> {
    let object = value
        .as_object()
        .ok_or_else(|| "Factory policy must be a versioned object".to_owned())?;
    match object.get("version").and_then(Value::as_i64) {
        Some(1) => migrate_v1(object),
        Some(2) => {
            validate_v2(object)?;
            let mut normalized = value.clone();
            normalize_policy_names(&mut normalized);
            Ok(FactoryPolicy(normalized))
        }
        version => Err(format!(
            "Unsupported factory policy version: {}",
            version.map_or_else(|| "undefined".to_owned(), |v| v.to_string())
        )),
    }
}

fn strict_keys(object: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    if let Some(key) = object.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(format!("Unrecognized key: {key}"));
    }
    Ok(())
}
fn normalize_policy_names(value: &mut Value) {
    fn normalize_at(value: &mut Value, path: &[&str]) {
        if let Some((key, rest)) = path.split_first() {
            if let Some(next) = value.get_mut(*key) {
                normalize_at(next, rest);
            }
        } else if let Some(values) = value.as_array_mut() {
            for item in values {
                if let Some(text) = item.as_str() {
                    *item = Value::String(text.trim().to_owned());
                }
            }
        }
    }

    for path in [
        &["approvedTools"][..],
        &["workflowDefaults", "requiredChecks"][..],
        &["networkPolicy", "allowedHosts"][..],
    ] {
        normalize_at(value, path);
    }
}
fn integer(value: Option<&Value>, min: u64, max: u64, name: &str) -> Result<u64, String> {
    let n = value
        .and_then(Value::as_u64)
        .filter(|n| (*n >= min) && (*n <= max))
        .ok_or_else(|| format!("Invalid factory policy {name}"))?;
    Ok(n)
}
fn names(value: Option<&Value>, name: &str, optional: bool) -> Result<Vec<String>, String> {
    let Some(value) = value else {
        if optional {
            return Ok(Vec::new());
        }
        return Err(format!("Invalid factory policy {name}"));
    };
    let list = value
        .as_array()
        .filter(|items| items.len() <= 256)
        .ok_or_else(|| format!("Invalid factory policy {name}"))?;
    let mut result = Vec::with_capacity(list.len());
    for item in list {
        let text = item
            .as_str()
            .ok_or_else(|| format!("Invalid factory policy {name}"))?
            .trim();
        if text.is_empty() || text.chars().count() > 128 {
            return Err(format!("Invalid factory policy {name}"));
        }
        result.push(text.to_owned());
    }
    Ok(result)
}
fn object<'a>(value: Option<&'a Value>, name: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .and_then(Value::as_object)
        .ok_or_else(|| format!("Invalid factory policy {name}"))
}
fn boolean(value: Option<&Value>, name: &str) -> Result<bool, String> {
    value
        .and_then(Value::as_bool)
        .ok_or_else(|| format!("Invalid factory policy {name}"))
}
fn validate_v2(p: &Map<String, Value>) -> Result<(), String> {
    strict_keys(
        p,
        &[
            "version",
            "workflowDefaults",
            "approvedTools",
            "networkPolicy",
            "artifactRetentionDays",
            "reviewGates",
        ],
    )?;
    if p.get("version").and_then(Value::as_i64) != Some(2) {
        return Err("Unsupported factory policy version".into());
    }
    let defaults = object(p.get("workflowDefaults"), "workflowDefaults")?;
    strict_keys(defaults, &["maxAttempts", "timeoutMs", "requiredChecks"])?;
    integer(defaults.get("maxAttempts"), 1, 10, "maxAttempts")?;
    integer(defaults.get("timeoutMs"), 1_000, 3_600_000, "timeoutMs")?;
    let checks = names(defaults.get("requiredChecks"), "requiredChecks", false)?;
    let tools = names(p.get("approvedTools"), "approvedTools", false)?;
    let network = object(p.get("networkPolicy"), "networkPolicy")?;
    strict_keys(network, &["mode", "allowedHosts"])?;
    let mode = network
        .get("mode")
        .and_then(Value::as_str)
        .ok_or("Invalid factory policy network mode")?;
    if mode != "disabled" && mode != "allowlist" {
        return Err("Invalid factory policy network mode".into());
    }
    let hosts = names(network.get("allowedHosts"), "allowedHosts", false)?;
    if mode == "allowlist" && hosts.is_empty() {
        return Err("Network allowlist mode requires at least one approved host".into());
    }
    integer(
        p.get("artifactRetentionDays"),
        1,
        365,
        "artifactRetentionDays",
    )?;
    let gates = object(p.get("reviewGates"), "reviewGates")?;
    strict_keys(
        gates,
        &["requireHumanBeforeRelease", "requireHumanForHighRisk"],
    )?;
    boolean(
        gates.get("requireHumanBeforeRelease"),
        "requireHumanBeforeRelease",
    )?;
    boolean(
        gates.get("requireHumanForHighRisk"),
        "requireHumanForHighRisk",
    )?;
    for (label, values) in [
        ("approvedTools", tools),
        ("requiredChecks", checks),
        ("allowedHosts", hosts),
    ] {
        if values.iter().collect::<HashSet<_>>().len() != values.len() {
            return Err(format!("Factory policy {label} must be unique"));
        }
    }
    Ok(())
}
fn validate_v1(p: &Map<String, Value>) -> Result<(), String> {
    strict_keys(
        p,
        &[
            "version",
            "defaults",
            "allowedTools",
            "network",
            "retentionDays",
            "requireReview",
        ],
    )?;
    if p.get("version").and_then(Value::as_i64) != Some(1) {
        return Err("Unsupported factory policy version".into());
    }
    let defaults = object(p.get("defaults"), "defaults")?;
    strict_keys(defaults, &["maxAttempts", "timeoutMs"])?;
    integer(defaults.get("maxAttempts"), 1, 10, "maxAttempts")?;
    integer(defaults.get("timeoutMs"), 1_000, 3_600_000, "timeoutMs")?;
    names(p.get("allowedTools"), "allowedTools", false)?;
    let network = object(p.get("network"), "network")?;
    strict_keys(network, &["enabled", "hosts"])?;
    let enabled = boolean(network.get("enabled"), "network.enabled")?;
    if let Some(hosts) = network.get("hosts") {
        names(Some(hosts), "network.hosts", false)?;
    }
    integer(p.get("retentionDays"), 1, 365, "retentionDays")?;
    boolean(p.get("requireReview"), "requireReview")?;
    if enabled && names(network.get("hosts"), "network.hosts", true)?.is_empty() {
        return Err("Network allowlist mode requires at least one approved host".into());
    }
    Ok(())
}
fn migrate_v1(p: &Map<String, Value>) -> Result<FactoryPolicy, String> {
    validate_v1(p)?;
    let defaults = p["defaults"].as_object().expect("validated defaults");
    let network = p["network"].as_object().expect("validated network");
    let enabled = network["enabled"].as_bool().expect("validated boolean");
    let review = p["requireReview"].as_bool().expect("validated boolean");
    let out = json!({"version":2,"workflowDefaults":{"maxAttempts":defaults["maxAttempts"],"timeoutMs":defaults["timeoutMs"],"requiredChecks":[]},"approvedTools":p["allowedTools"],"networkPolicy":{"mode":if enabled {"allowlist"} else {"disabled"},"allowedHosts":if enabled {names(network.get("hosts"), "network.hosts", true)?} else {Vec::new()}},"artifactRetentionDays":p["retentionDays"],"reviewGates":{"requireHumanBeforeRelease":review,"requireHumanForHighRisk":review}});
    validate_v2(out.as_object().expect("generated object"))?;
    let mut out = out;
    normalize_policy_names(&mut out);
    Ok(FactoryPolicy(out))
}

/// Validates the policy before invoking the callback.
pub fn run_with_factory_policy<T>(
    value: &Value,
    run: impl FnOnce(&FactoryPolicy) -> T,
) -> Result<T, String> {
    let policy = parse_factory_policy(value)?;
    Ok(run(&policy))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn v2() -> Value {
        json!({"version":2,"workflowDefaults":{"maxAttempts":3,"timeoutMs":60000,"requiredChecks":["tests"]},"approvedTools":["runUnitTests"],"networkPolicy":{"mode":"allowlist","allowedHosts":["registry.npmjs.org"]},"artifactRetentionDays":30,"reviewGates":{"requireHumanBeforeRelease":true,"requireHumanForHighRisk":true}})
    }
    #[test]
    fn versions_migrate_and_unknown_keys_fail_closed() {
        let v1 = json!({"version":1,"defaults":{"maxAttempts":2,"timeoutMs":30000},"allowedTools":["runUnitTests"],"network":{"enabled":true,"hosts":["registry.npmjs.org"]},"retentionDays":14,"requireReview":true});
        let migrated = parse_factory_policy(&v1).unwrap();
        assert_eq!(migrated.0["version"], 2);
        assert_eq!(migrated.0["workflowDefaults"]["requiredChecks"], json!([]));
        assert_eq!(parse_factory_policy(&v2()).unwrap().0, v2());
        assert!(
            parse_factory_policy(&json!({"version":3}))
                .unwrap_err()
                .contains("Unsupported")
        );
        let mut unknown = v2();
        unknown["unexpected"] = json!(true);
        assert!(
            parse_factory_policy(&unknown)
                .unwrap_err()
                .contains("Unrecognized key")
        );
    }
    #[test]
    fn callback_runs_only_after_valid_policy() {
        let mut calls = 0;
        assert_eq!(
            run_with_factory_policy(&v2(), |_| {
                calls += 1;
                7
            })
            .unwrap(),
            7
        );
        assert_eq!(calls, 1);
        assert!(
            run_with_factory_policy(&json!({"version":3}), |_| {
                calls += 1;
                0
            })
            .is_err()
        );
        assert_eq!(calls, 1);
    }
}
